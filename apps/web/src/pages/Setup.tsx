/**
 * Device setup assistant: hardware, wiring, settings, upload over USB, check.
 * The key of the device and the Wi-Fi password stay in this page's memory; they are written to the board and nowhere else.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { assignPins, BOARDS, boardById, buildMetrics, checkBuild, PARTS, partById, pinChoices, pinLabel, settingsBlob, settingsHeader, UNSUPPORTED_BOARDS, wiresOf, type BuildPart, type DeviceSettings } from '@echo/shared';
import { api, ApiError } from '../lib/api';
import { sb } from '../lib/supabase';
import { useAsync, useWorkspace } from '../lib/workspace';
import { canFlash, explain, flash, hint, isUsb, monitor, portName, type FlashStep, type Program } from '../lib/flash';
import { zip } from '../lib/zip';
import { formatValue, metricLabel } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Outputs } from '../components/Outputs';
import { Wiring, wireColor } from '../components/Wiring';
import { Confirm, ErrorBox, Loading, Panel, toastError } from '../components/ui';

type Settings = Omit<DeviceSettings, 'ssid' | 'wifi'>;
interface Job { state: 'waiting' | 'compiling' | 'done' | 'failed'; place: number; seconds: number; error: string | null; program?: Program }
interface Verify { ok: boolean; online: boolean; server: boolean; metrics: string[]; received: { metric: string; last_value: number | null }[]; missing: string[]; faults: string[]; rejected: string | null }

/** Lives as long as the page is open. Never stored. */
const memory = { keys: new Map<string, Settings>(), ssid: '', wifi: '', port: null as SerialPort | null };

const STEPS = [['hardware', 'Hardware'], ['wiring', 'Wiring'], ['settings', 'Settings'], ['upload', 'Upload'], ['check', 'Check']] as const;
const LIBRARIES = 'PubSubClient, DHT sensor library, OneWire, DallasTemperature, MFRC522';

export default function Setup() {
  const { id } = useParams();
  const ws = useWorkspace();
  const device = ws.devices.find(d => d.id === id);
  const saved = useAsync(async () => {
    const q = sb().from('device_configs').select('board, parts, telemetry_ms, uploaded_at');
    const r = await (id ? q.eq('device_id', id).maybeSingle() : q.limit(1).maybeSingle());
    if (r.error) throw new Error(/device_configs/.test(r.error.message) ? 'The database needs an update before devices can be set up here: run the file 20261223120000_device_setup_and_security.sql in the Supabase SQL editor, then reload this page.' : r.error.message);
    return id ? (r.data as { board: string; parts: BuildPart[]; telemetry_ms: number; uploaded_at: string | null } | null) : null;
  }, [id]);
  const crumbs = [<Link key="d" to="/devices">Devices</Link>, ...(device ? [<Link key="n" to={`/devices/${device.id}`}>{device.name}</Link>] : []), 'Setup assistant'];
  const body = !ws.canEdit ? <div className="notice"><Icon name="shield" />Only owners and admins can set up devices.</div>
    : id && !device ? <ErrorBox error="This device does not exist, or you have no access to it." />
      : saved.error ? <ErrorBox error={saved.error} retry={saved.reload} />
        : saved.loading ? <Loading /> : <Assistant key={id ?? 'new'} saved={saved.data ?? null} deviceId={id ?? null} reload={saved.reload} />;
  return <><TopBar crumbs={crumbs} /><div className="page setup">{body}</div></>;
}

function Assistant({ saved, deviceId, reload }: { saved: { board: string; parts: BuildPart[]; telemetry_ms: number } | null; deviceId: string | null; reload: () => void }) {
  const ws = useWorkspace(), nav = useNavigate(), [params, setParams] = useSearchParams();
  const device = ws.devices.find(d => d.id === deviceId);
  const [boardId, setBoardId] = useState(saved?.board ?? 'esp32-devkit');
  const [parts, setParts] = useState<BuildPart[]>(() => saved?.parts ?? guessParts(ws.sensors.filter(s => s.device_id === deviceId).map(s => s.metric)));
  const [every, setEvery] = useState(saved?.telemetry_ms ?? 5000);
  const [name, setName] = useState(device?.name ?? ''), [roomId, setRoomId] = useState(device?.room_id ?? params.get('room') ?? '');
  const [ssid, setSsid] = useState(memory.ssid), [wifi, setWifi] = useState(memory.wifi);
  const [busy, setBusy] = useState(false), [rekey, setRekey] = useState(false), [, redraw] = useState(0);
  memory.ssid = ssid; memory.wifi = wifi;

  const board = boardById(boardId)!;
  const { parts: wired, missing } = useMemo(() => assignPins(board, parts), [board, parts]);
  const build = { board: boardId, parts: wired, telemetryMs: every }, checks = missing.length ? [] : checkBuild(build);
  const hardwareOk = wired.length > 0 && !missing.length, wiringOk = hardwareOk && !checks.some(c => c.level === 'error');
  const key = deviceId ? memory.keys.get(deviceId) : undefined;
  const changed = !saved || saved.board !== boardId || saved.telemetry_ms !== every || JSON.stringify(saved.parts.map(flat)) !== JSON.stringify(wired.map(flat));

  const wanted = Math.max(0, STEPS.findIndex(s => s[0] === params.get('step')));
  const reach = !hardwareOk ? 0 : !wiringOk ? 1 : !deviceId || !saved || changed ? 2 : 4;
  const step = Math.min(wanted, reach), go = (n: number) => { setParams(p => { p.set('step', STEPS[n][0]); return p; }, { replace: true }); window.scrollTo(0, 0); };

  async function saveAndContinue() {
    setBusy(true);
    try {
      let target = deviceId;
      if (!target) {
        const made = await api<{ device: { id: string }; settings: Settings }>(`/api/orgs/${ws.org!.id}/devices`, { body: { name: name.trim(), roomId: roomId || null, hardware: board.name, metrics: buildMetrics(build) } });
        target = made.device.id; memory.keys.set(target, made.settings);
      }
      await api(`/api/devices/${target}/build`, { method: 'PUT', body: build });
      await ws.reload(['devices', 'sensors']);
      nav(`/devices/${target}/setup?step=upload`, { replace: true });
      if (target === deviceId) reload();
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }
  async function newKey() {
    const r = await api<{ settings: Settings }>(`/api/devices/${deviceId}/credentials`, { method: 'POST' });
    memory.keys.set(deviceId!, r.settings); redraw(n => n + 1);
  }

  return (
    <>
      <ol className="steps" data-tour="setup-steps" aria-label="Steps">{STEPS.map(([sid, label], i) => (
        <li key={sid} className={i === step ? 'now' : i < step ? 'done' : ''}><button disabled={i > reach || busy} aria-current={i === step ? 'step' : undefined} onClick={() => go(i)}><span className="n">{i < step ? <Icon name="check" size={13} /> : i + 1}</span><span>{label}</span></button></li>
      ))}</ol>

      {step === 0 && <Hardware boardId={boardId} setBoard={setBoardId} parts={parts} setParts={setParts} missing={missing} />}
      {step === 1 && <WiringStep boardId={boardId} parts={wired} setParts={setParts} checks={checks} />}
      {step === 2 && <Panel title="Settings" sub="what the program on the board needs to know">
        <div className="form-grid">
          <label className="field"><span>Device name</span><input className="input" maxLength={80} disabled={Boolean(device)} value={name} placeholder="Rack sensor 1" onChange={e => setName(e.target.value)} />{device && <small className="faint">Rename it on the device page.</small>}</label>
          <label className="field"><span>Room</span><select className="input" disabled={Boolean(device)} value={roomId} onChange={e => setRoomId(e.target.value)}><option value="">No room yet</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label className="field"><span>Send readings every</span><select className="input" value={every} onChange={e => setEvery(Number(e.target.value))}>{[...new Set([2000, 5000, 10_000, 30_000, 60_000, every])].sort((a, b) => a - b).map(ms => <option key={ms} value={ms}>{ms / 1000} seconds</option>)}</select></label>
        </div>
        <h3 className="sub-h">Wi-Fi of the place where the device will be</h3>
        <div className="form-grid">
          <label className="field"><span>Network name (2.4 GHz)</span><input className="input" maxLength={32} autoComplete="off" value={ssid} onChange={e => setSsid(e.target.value)} /></label>
          <label className="field"><span>Wi-Fi password</span><input className="input" type="password" maxLength={63} autoComplete="off" value={wifi} onChange={e => setWifi(e.target.value)} /><small className="faint">Leave empty for an open network.</small></label>
        </div>
        <div className="notice small"><Icon name="shield" /><span>The Wi-Fi password is written to the board over the USB cable. It is not sent to Echo Chamber and not saved, so you type it again next time.</span></div>
        <dl className="kv" style={{ marginTop: 14 }}><dt>Identity and key</dt><dd>{deviceId ? 'Already created for this device' : 'Created for this device when you continue'}</dd><dt>Broker</dt><dd>Filled in automatically</dd><dt>Sends</dt><dd>{buildMetrics(build).map(metricLabel).join(', ') || 'Status only'}</dd><dt>Can be switched</dt><dd>{wired.filter(p => partById(p.part)?.kind === 'actuator').map(p => partById(p.part)!.name).join(', ') || 'Nothing'}</dd></dl>
      </Panel>}
      {step === 3 && device && <Upload deviceId={device.id} boardId={boardId} settings={key ?? null} ssid={ssid} wifi={wifi} needKey={() => setRekey(true)} toSettings={() => go(2)} done={() => go(4)} />}
      {step === 4 && device && <Check deviceId={device.id} name={device.name} back={() => go(3)} />}

      <div className="setup-foot">
        {step > 0 ? <button className="btn" onClick={() => go(step - 1)}><Icon name="back" size={14} />Back</button> : <span />}
        {step === 0 && <button className="btn primary" disabled={!hardwareOk} onClick={() => go(1)}>Show the wiring<Icon name="chevron" size={14} /></button>}
        {step === 1 && <button className="btn primary" disabled={!wiringOk} onClick={() => go(2)}>It is wired<Icon name="chevron" size={14} /></button>}
        {step === 2 && <button className="btn primary" disabled={busy || !name.trim() || !ssid.trim() || (wifi.length > 0 && wifi.length < 8)} onClick={saveAndContinue}>{busy && <span className="spinner" />}{device ? 'Save and continue' : 'Create the device'}<Icon name="chevron" size={14} /></button>}
        {step === 3 && <button className="btn" onClick={() => go(4)}>The program is already on the board<Icon name="chevron" size={14} /></button>}
        {step === 4 && device && <Link className="btn" to={`/devices/${device.id}`}>Open the device</Link>}
      </div>
      {step === 2 && wifi.length > 0 && wifi.length < 8 && <p className="faint small" style={{ textAlign: 'right' }}>A Wi-Fi password has at least 8 characters.</p>}
      {rekey && <Confirm title="Create a new key for this device?" confirmLabel="Create a new key" onClose={() => setRekey(false)} onConfirm={newKey}
        message="The key of a device is shown only once and is not kept, so uploading again needs a new one. The program that is on the board now stops being accepted until you upload the new one." />}
    </>
  );
}
const flat = (p: BuildPart) => [p.part, Boolean(p.invert), ...Object.entries(p.pins).sort(([a], [b]) => a.localeCompare(b))];
/** Parts for a device that was registered before: from the readings it is expected to send. */
function guessParts(metrics: string[]): BuildPart[] {
  const left = new Set(metrics), out: BuildPart[] = [];
  for (const p of PARTS) if (p.metrics.length && p.metrics.every(m => left.has(m))) { p.metrics.forEach(m => left.delete(m)); out.push({ part: p.id, pins: {} }); }
  return out;
}

// ------------------------------------------------------------------ 1 hardware
function Hardware({ boardId, setBoard, parts, setParts, missing }: { boardId: string; setBoard: (id: string) => void; parts: BuildPart[]; setParts: (p: BuildPart[]) => void; missing: string[] }) {
  const board = boardById(boardId)!, has = (id: string) => parts.some(p => p.part === id);
  const toggle = (id: string) => setParts(has(id) ? parts.filter(p => p.part !== id) : [...parts, { part: id, pins: {} }]);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Panel title="Which board do you have?" sub="the name is printed on it or on its bag">
        <div className="pick-grid" role="radiogroup" aria-label="Board">{BOARDS.map(b => (
          <button key={b.id} role="radio" aria-checked={b.id === boardId} className={`pick ${b.id === boardId ? 'on' : ''}`} onClick={() => setBoard(b.id)}><MiniBoard left={b.left.length} /><span><strong>{b.name}</strong><small>{b.about}</small></span></button>
        ))}</div>
        <BoardFacts boardId={board.id} />
        <details className="more"><summary>My board is not in the list</summary><ul className="plain">{UNSUPPORTED_BOARDS.map(b => <li key={b.name}><strong>{b.name}</strong>: {b.why}</li>)}</ul></details>
      </Panel>
      {(['sensor', 'actuator'] as const).map(kind => <Panel key={kind} title={kind === 'sensor' ? 'What should it measure?' : 'What should it switch?'} sub={kind === 'sensor' ? 'choose one or more' : 'optional'}>
        <div className="pick-grid">{PARTS.filter(p => p.kind === kind).map(p => (
          <button key={p.id} role="checkbox" aria-checked={has(p.id)} className={`pick ${has(p.id) ? 'on' : ''}`} onClick={() => toggle(p.id)}><span className="sw" style={{ background: p.color }} /><span><strong>{p.name}</strong><small>{p.about}</small></span></button>
        ))}</div>
      </Panel>)}
      {missing.length > 0 && <div className="notice warn"><Icon name="alert" /><span>The {board.name} has no free pin left for: {missing.map(m => partById(m)!.name).join(', ')}. Remove a part, or choose a board with more pins.</span></div>}
      {!parts.length && <p className="faint small">Choose at least one part to continue.</p>}
    </div>
  );
}
const MiniBoard = ({ left }: { left: number }) => <svg className="mini-board" viewBox="0 0 30 44" aria-hidden><rect x="3" y="1" width="24" height="42" rx="3" /><rect className="c" x="9" y="4" width="12" height="13" rx="1.5" /><rect className="u" x="11" y="38" width="8" height="6" rx="1" />{Array.from({ length: Math.min(left, 15) }, (_, i) => <g key={i}><circle cx="5.5" cy={5 + i * (34 / Math.min(left, 15))} r=".9" /><circle cx="24.5" cy={5 + i * (34 / Math.min(left, 15))} r=".9" /></g>)}</svg>;

function BoardFacts({ boardId }: { boardId: string }) {
  const b = boardById(boardId)!;
  return (
    <details className="more"><summary>About the {b.name}</summary>
      <dl className="kv"><dt>Connects by</dt><dd>Wi-Fi 2.4 GHz to the platform, USB to your computer for the upload</dd><dt>USB</dt><dd>{b.usb}</dd><dt>Power</dt><dd>{b.power}</dd><dt>Upload mode</dt><dd>{b.boot}</dd>
        <dt>Pins to leave alone</dt><dd>{Object.entries(b.avoid).map(([n, why]) => `${pinLabel(b, Number(n))} (${why})`).join(', ')}</dd>
        {Object.keys(b.care).length > 0 && <><dt>Pins with a catch</dt><dd>{Object.entries(b.care).map(([n, why]) => `${pinLabel(b, Number(n))}: ${why}`).join(' ')}</dd></>}</dl>
    </details>
  );
}

// ------------------------------------------------------------------ 2 wiring
function WiringStep({ boardId, parts, setParts, checks }: { boardId: string; parts: BuildPart[]; setParts: (p: BuildPart[]) => void; checks: ReturnType<typeof checkBuild> }) {
  const board = boardById(boardId)!, wires = useMemo(() => wiresOf({ board: boardId, parts }), [boardId, parts]);
  const [on, setOn] = useState<number | null>(0), [done, setDone] = useState<Set<number>>(new Set());
  const list = useRef<HTMLOListElement>(null);
  const move = (n: number) => { const i = Math.max(0, Math.min(wires.length - 1, n)); setOn(i); list.current?.children[i]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  const tick = (i: number) => { setDone(d => { const n = new Set(d); if (n.has(i)) n.delete(i); else n.add(i); return n; }); if (!done.has(i) && i === on && i < wires.length - 1) move(i + 1); };
  const setPin = (part: string, role: string, n: number) => setParts(parts.map(p => (p.part === part ? { ...p, pins: { ...p.pins, [role]: n } } : p)));
  const usedBy = (n: number, part: string, role: string) => parts.find(p => Object.entries(p.pins).some(([r, v]) => v === n && !(p.part === part && r === role)));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="notice warn"><Icon name="usb" /><span><strong>Unplug the USB cable first.</strong> Connect the wires one by one, look at both ends, then plug it in again. {board.power}</span></div>
      {checks.filter(c => c.level === 'error').map((c, i) => <div key={i} className="notice crit"><Icon name="alert" /><span>{c.text}</span></div>)}
      <div className="wiring-cols">
        <Panel title="Wiring" sub={board.name}>
          <div className="wiring-scroll"><Wiring board={boardId} parts={parts} wires={wires} on={on} onPick={move} /></div>
          <p className="faint small">Seen from above, USB plug at the bottom. Grey pins should stay free. Some boards print the pins in another order: go by the names.</p>
        </Panel>
        <Panel title={`${done.size} of ${wires.length} wires done`} actions={<><button className="btn sm icon" aria-label="Previous wire" disabled={!on} onClick={() => move((on ?? 0) - 1)}><Icon name="back" size={14} /></button><button className="btn sm icon" aria-label="Next wire" disabled={on === wires.length - 1} onClick={() => move((on ?? -1) + 1)}><Icon name="chevron" size={14} /></button></>} flush>
          <ol className="wires" ref={list}>{wires.map((w, i) => (
            <li key={i} className={`${on === i ? 'on' : ''} ${done.has(i) ? 'ok' : ''}`}>
              <input type="checkbox" checked={done.has(i)} onChange={() => tick(i)} aria-label={`Wire ${i + 1} done`} />
              <button onClick={() => move(i)}><span className="wire-dot" style={{ background: wireColor(w, i) }} /><span><strong>{w.from}</strong> → <strong>{w.to}</strong><small>{partById(w.part)!.name}. {w.purpose}.</small></span></button>
            </li>))}</ol>
        </Panel>
      </div>
      <Panel title="Good to know for your parts"><div className="tips">{parts.map(p => { const d = partById(p.part)!; return (
        <section key={p.part}><h3><span className="wire-dot" style={{ background: d.color }} />{d.name}</h3>
          <ul className="plain">{d.tips.map(t => <li key={t}>{t}</li>)}{d.mistakes.map(t => <li key={t} className="bad"><Icon name="alert" size={13} />{t}</li>)}</ul>
          {p.part === 'relay' && <label className="check"><input type="checkbox" checked={Boolean(p.invert)} onChange={e => setParts(parts.map(x => (x.part === 'relay' ? { ...x, invert: e.target.checked } : x)))} />Works inverted</label>}
        </section>); })}</div></Panel>
      <details className="panel more-panel"><summary>Use other pins</summary>
        <div className="form-grid">{parts.flatMap(p => partById(p.part)!.pins.map(q => (
          <label key={p.part + q.role} className="field"><span>{partById(p.part)!.name}: {q.label}</span>
            <select className="input" value={p.pins[q.role]} onChange={e => setPin(p.part, q.role, Number(e.target.value))}>{pinChoices(board, q.need).map(n => { const u = usedBy(n, p.part, q.role); return <option key={n} value={n} disabled={Boolean(u)}>{pinLabel(board, n)}{u ? ` (used by ${partById(u.part)!.name})` : board.care[n] ? ' (see board notes)' : ''}</option>; })}</select></label>
        )))}</div>
        <button className="btn sm" onClick={() => setParts(parts.map(p => ({ ...p, pins: {} })))}>Back to the suggested pins</button>
      </details>
    </div>
  );
}

// ------------------------------------------------------------------ 4 upload
function Upload({ deviceId, boardId, settings, ssid, wifi, needKey, toSettings, done }: { deviceId: string; boardId: string; settings: Settings | null; ssid: string; wifi: string; needKey: () => void; toSettings: () => void; done: () => void }) {
  const board = boardById(boardId)!, usb = canFlash();
  const [job, setJob] = useState<Job | null>(null), [problem, setProblem] = useState<{ text: string; code?: string } | null>(null), [again, setAgain] = useState(0);
  const [ports, setPorts] = useState<SerialPort[]>([]), [port, setPort] = useState<SerialPort | null>(memory.port);
  const [at, setAt] = useState<FlashStep | null>(null), [failed, setFailed] = useState<string | null>(null), [log, setLog] = useState<string[]>([]);

  useEffect(() => {                                                       // compile on the server
    if (!usb) return;
    let alive = true, timer = 0;
    setProblem(null); setJob(null);
    const poll = (id: string) => api<Job>(`/api/devices/${deviceId}/program/${id}`).then(j => { if (!alive) return; setJob(j); if (j.state === 'waiting' || j.state === 'compiling') timer = window.setTimeout(() => poll(id), 2000); }).catch(fail);
    const fail = (e: ApiError) => { if (alive) setProblem({ text: e.message, code: e.code }); };
    api<{ job: string }>(`/api/devices/${deviceId}/program`, { method: 'POST' }).then(r => { if (alive) void poll(r.job); }).catch(fail);
    return () => { alive = false; clearTimeout(timer); };
  }, [deviceId, usb, again]);

  useEffect(() => {                                                       // boards this page may already use
    if (!usb) return;
    const look = async () => {
      const all = (await navigator.serial.getPorts()).filter(isUsb);
      setPorts(all); setPort(p => (p && all.includes(p) ? p : all.length === 1 ? all[0] : null));
    };
    void look();
    navigator.serial.addEventListener('connect', look); navigator.serial.addEventListener('disconnect', look);
    return () => { navigator.serial.removeEventListener('connect', look); navigator.serial.removeEventListener('disconnect', look); };
  }, [usb]);

  async function choose() {
    try { const p = await navigator.serial.requestPort(); if (!isUsb(p)) { setFailed('That port is not a USB board (probably Bluetooth). Plug the board in and choose again.'); return; } setFailed(null); setPorts(l => (l.includes(p) ? l : [...l, p])); setPort(p); }
    catch (e) { if ((e as Error).name !== 'NotFoundError') setFailed(explain(e)); }
  }
  const busy = at !== null;
  async function upload() {
    if (!port || !job?.program || !settings) return;
    setFailed(null); setLog([]);
    try {
      await flash(port, job.program, settingsBlob({ ...settings, ssid, wifi }), { onStep: setAt, onLog: l => setLog(x => [...x.slice(-300), l]) });
      memory.port = port;
      await api(`/api/devices/${deviceId}/build/uploaded`, { body: { sha: job.program.sha } });
      done();
    } catch (e) { setFailed(explain(e)); } finally { setAt(null); }
  }
  useEffect(() => { if (!busy) return; const stay = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', stay); return () => removeEventListener('beforeunload', stay); }, [busy]);

  const ready = job?.state === 'done' && Boolean(job.program);
  if (!settings || !ssid) return (
    <Panel title="Before the upload"><div className="stack">
      {!settings && <div className="notice"><Icon name="key" /><span style={{ flex: 1 }}>The key of this device was shown once, when it was created. To put a program on the board, the device needs a new key.</span><button className="btn sm primary" onClick={needKey}>Create a new key</button></div>}
      {!ssid && <div className="notice"><Icon name="wifi" /><span style={{ flex: 1 }}>The Wi-Fi name and password are not saved. Type them again.</span><button className="btn sm" onClick={toSettings}>Open settings</button></div>}
    </div></Panel>);
  return (
    <div className="stack" style={{ gap: 16 }}>
      {usb && problem?.code !== 'no_compiler' ? <Panel title="Put the program on the board">
        <ol className="todo">
          <Todo ok={ready} busy={!ready && !problem && job?.state !== 'failed'} title="The program for your board">
            {problem ? <ErrorBox error={problem.text} retry={() => setAgain(n => n + 1)} /> : job?.state === 'failed' ? <><ErrorBox error="The program could not be made. This is a fault of the platform, not of your wiring." retry={() => setAgain(n => n + 1)} /><details className="more"><summary>Compiler message</summary><pre className="code">{job.error}</pre></details></>
              : ready ? `Ready, ${Math.round(job!.program!.size / 1024)} KB` : job?.state === 'waiting' ? `Waiting for ${job.place} other program${job.place === 1 ? '' : 's'}` : `Compiling${job ? `, ${Math.floor(job.seconds / 60)}:${String(job.seconds % 60).padStart(2, '0')}` : ''}. The first time for a board takes several minutes; after that it is quick. You can connect the board meanwhile.`}
          </Todo>
          <Todo ok={Boolean(port)} title="The board on USB">
            {ports.length > 1 && <div className="stack" style={{ gap: 6 }}>{ports.map((p, i) => <label key={i} className="check"><input type="radio" name="port" checked={port === p} disabled={busy} onChange={() => setPort(p)} />{portName(p)}{ports.filter(q => portName(q) === portName(p)).length > 1 ? ` (${i + 1})` : ''}</label>)}</div>}
            {ports.length === 1 && port && portName(port)}
            {!ports.length && <p>Plug the board into this computer, then choose it in the browser's window. The names there contain CP210x, CH340 or USB Serial.</p>}
            <button className={`btn sm ${port ? '' : 'primary'}`} disabled={busy} onClick={choose}><Icon name="usb" size={14} />{port ? 'Choose another board' : 'Choose the board'}</button>
          </Todo>
          <Todo ok={false} busy={busy} title="Upload">
            {at ? <><div className="bar" role="progressbar" aria-valuenow={at.at === 'write' ? at.percent : undefined}><i style={{ width: `${at.at === 'connect' ? 2 : at.at === 'write' ? at.percent : 100}%` }} /></div>{at.at === 'connect' ? `Connecting. ${board.boot}` : at.at === 'write' ? `Writing, ${at.percent} %. Do not unplug the board.` : 'Restarting the board'}</>
              : <><button className="btn primary" disabled={!ready || !port} onClick={upload}><Icon name="upload" size={14} />Upload</button><small className="faint">This replaces the program that is on the board now.</small></>}
            {failed && <div className="notice crit"><Icon name="alert" /><div>{failed}<div className="small" style={{ marginTop: 6 }}><strong>Upload mode:</strong> {board.boot}</div></div></div>}
            {log.length > 0 && <details className="more"><summary>Details</summary><pre className="code">{log.join('\n')}</pre></details>}
          </Todo>
        </ol>
      </Panel> : <div className="notice"><Icon name="usb" /><span>{problem ? problem.text : /Android|iPhone|iPad/.test(navigator.userAgent) ? 'A phone cannot upload to a board. Open this page on a computer with Chrome or Edge; everything you entered except the Wi-Fi password and the key is saved.' : !window.isSecureContext ? 'Uploading over USB only works on a secure address (https) or on localhost.' : 'This browser cannot talk to USB boards. Open this page in Chrome or Edge on a computer, or use the Arduino IDE as described below.'}</span></div>}
      <ArduinoWay deviceId={deviceId} boardId={boardId} settings={{ ...settings, ssid, wifi }} open={!usb || problem?.code === 'no_compiler'} />
    </div>
  );
}
function Todo({ ok, busy, title, children }: { ok: boolean; busy?: boolean; title: string; children: ReactNode }) {
  return <li className={ok ? 'ok' : ''}><span className="n">{ok ? <Icon name="check" size={14} /> : busy ? <span className="spinner" /> : null}</span><div><h3>{title}</h3><div className="todo-body">{children}</div></div></li>;
}

function ArduinoWay({ deviceId, boardId, settings, open }: { deviceId: string; boardId: string; settings: DeviceSettings; open: boolean }) {
  const board = boardById(boardId)!, [busy, setBusy] = useState(false);
  async function get() {
    setBusy(true);
    try {
      const { files } = await api<{ files: { name: string; content: string }[] }>(`/api/devices/${deviceId}/source`);
      const url = URL.createObjectURL(zip([...files, { name: 'echo_config.h', content: settingsHeader(settings) }].map(f => ({ ...f, name: `echo-universal/${f.name}` }))));
      Object.assign(document.createElement('a'), { href: url, download: 'echo-universal.zip' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      await api(`/api/devices/${deviceId}/build/uploaded`, { body: { sha: null } });
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }
  const esp32 = board.chip !== 'esp8266';
  return (
    <details className="panel more-panel" open={open}><summary>Upload with the Arduino IDE instead</summary>
      <ol className="plain num">
        <li><button className="btn sm" disabled={busy} onClick={get}>{busy ? <span className="spinner" /> : <Icon name="download" size={14} />}Download the program</button> It contains your Wi-Fi password and the key of this device: do not share it.</li>
        <li>Unpack it and open <code>echo-universal.ino</code> in the Arduino IDE.</li>
        <li>Boards Manager: install <strong>{esp32 ? 'esp32 by Espressif Systems' : 'esp8266 by ESP8266 Community'}</strong>. {!esp32 && <>First add <code>https://arduino.esp8266.com/stable/package_esp8266com_index.json</code> under Preferences, Additional boards manager URLs.</>}</li>
        <li>Library Manager: install {LIBRARIES}.</li>
        <li>Choose your board and its port in the Tools menu, then click Upload. {board.boot}</li>
        <li>Close the serial monitor and come back here for the check.</li>
      </ol>
    </details>
  );
}

// ------------------------------------------------------------------ 5 check
function Check({ deviceId, name, back }: { deviceId: string; name: string; back: () => void }) {
  const ws = useWorkspace(), device = ws.devices.find(d => d.id === deviceId)!;
  const [v, setV] = useState<Verify | null>(null), [error, setError] = useState<string | null>(null), [started] = useState(Date.now()), [late, setLate] = useState(false);
  const [lines, setLines] = useState<string[]>([]), [reading, setReading] = useState(false), stop = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    let alive = true, timer = 0;
    const look = () => api<Verify>(`/api/devices/${deviceId}/build/verify`, { method: 'POST' }).then(r => { if (alive) { setV(r); setError(null); } return r.ok; }).catch(e => { if (alive) setError(e.message); return false; })
      .then(ok => { if (!alive) return; setLate(Date.now() - started > 90_000); timer = window.setTimeout(look, ok ? 15_000 : 3000); });
    void look();
    return () => { alive = false; clearTimeout(timer); };
  }, [deviceId, started]);
  async function listen() {
    try {
      if (!memory.port) { const p = await navigator.serial.requestPort(); memory.port = p; }
      setLines([]); setReading(true);
      stop.current = await monitor(memory.port, l => setLines(x => [...x.slice(-300), l]));
    } catch (e) { setReading(false); if ((e as Error).name !== 'NotFoundError') setLines([explain(e)]); }
  }
  useEffect(() => { if (memory.port) void listen(); return () => { void stop.current?.(); stop.current = null; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight); }, [lines]);
  const wifiUp = lines.some(l => /\[WIFI\] connected/.test(l)), tip = [...lines].reverse().map(hint).find(Boolean), got = (m: string) => v?.received.find(r => r.metric === m);
  return (
    <div className="stack" style={{ gap: 16 }}>
      {v?.ok && <div className="notice good big"><Icon name="check" size={20} /><div style={{ flex: 1 }}><strong>{name} works.</strong> The platform receives {v.metrics.length ? v.metrics.map(metricLabel).join(', ').toLowerCase() : 'its status'}.</div>
        <div className="btn-row">{device.room_id && <Link className="btn sm" to={`/rooms/${device.room_id}?place=${deviceId}`}>Place it in the 3D room</Link>}<Link className="btn sm primary" to={`/devices/${deviceId}`}>See its readings</Link></div></div>}
      <Panel title={v?.ok ? 'Everything arrived' : 'Waiting for the device'} sub={v?.ok ? undefined : 'this page checks every 3 seconds'}>
        {error && <ErrorBox error={error} />}
        <ol className="todo">
          <Todo ok={Boolean(v?.server)} title="The platform listens to the message broker">{v ? (v.server ? 'Connected' : 'The platform itself has no connection to the broker. Nothing is wrong with your board: ask the person who runs the server.') : 'Checking'}</Todo>
          {reading && <Todo ok={wifiUp || Boolean(v?.online)} busy={!wifiUp && !v?.online} title="The board joins your Wi-Fi">{wifiUp || v?.online ? 'Connected' : 'Waiting'}</Todo>}
          <Todo ok={Boolean(v?.online)} busy={!v?.online} title="The device reports to the platform">{v?.online ? 'Online' : 'No sign of life since the upload'}</Todo>
          {(v?.metrics ?? []).map(m => { const r = got(m); return <Todo key={m} ok={Boolean(r)} busy={!r} title={metricLabel(m)}>{r ? `First reading: ${formatValue(m, r.last_value)}` : m === 'gas' ? 'The gas sensor warms up for 30 seconds first' : 'No reading yet'}</Todo>; })}
        </ol>
        {v?.rejected && <div className="notice crit"><Icon name="alert" /><span>The device sends messages, but they are refused: {v.rejected}. Usually the key is old: create a new one and upload again.</span></div>}
        {[...new Set(v?.faults ?? [])].map(f => <div key={f} className="notice warn"><Icon name="alert" /><span>The board says: {f}. Check the wires of this part.</span></div>)}
      </Panel>
      {!v?.ok && tip && <div className="notice warn"><Icon name="alert" /><span>{tip}</span></div>}
      {v?.ok && <Outputs device={device} />}
      {canFlash() && <Panel title="Messages of the board" sub="over the USB cable" actions={reading ? <button className="btn sm" onClick={async () => { await stop.current?.(); stop.current = null; setReading(false); }}>Stop</button> : <button className="btn sm" onClick={listen}>Read messages</button>}>
        {lines.length ? <pre className="code serial" ref={box}>{lines.join('\n')}</pre> : <p className="faint small" style={{ margin: 0 }}>{reading ? 'Waiting for the first message. If nothing appears, press the reset button on the board.' : 'Shows what the board does while it starts. This restarts it.'}</p>}
      </Panel>}
      {!v?.ok && (late || (v && !v.server)) && <Panel title="It does not work yet?"><ul className="plain">
        <li><strong>No light on the board:</strong> another cable. Many USB cables only charge.</li>
        <li><strong>It never comes online:</strong> the Wi-Fi must be 2.4 GHz, with the exact name and password. Networks that open a login page do not work.</li>
        <li><strong>Online, but a reading is missing:</strong> look at the wires of that part again, first GND and power, then the signal.</li>
        <li><strong>It restarts all the time:</strong> not enough power. Disconnect the relay and the gas sensor, and try again.</li>
      </ul><button className="btn sm" onClick={back}><Icon name="upload" size={14} />Upload again</button></Panel>}
    </div>
  );
}
