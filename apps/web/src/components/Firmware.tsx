import { useRef, useState } from 'react';
import { FIRMWARE_EXTENSIONS, FIRMWARE_MAX_BYTES, type FirmwareAnalysis } from '@echo/shared';
import { api } from '../lib/api';
import type { FirmwareVersion } from '../lib/types';
import { metricLabel } from '../lib/format';
import { Icon } from './icons';

export function FirmwareUpload({ orgId, deviceId, onAnalyzed }: { orgId: string; deviceId?: string; onAnalyzed: (f: FirmwareVersion) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  async function upload(file: File) {
    setError(null);
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!(FIRMWARE_EXTENSIONS as readonly string[]).includes(ext)) return setError(`Unsupported file type. Use ${FIRMWARE_EXTENSIONS.join(', ')}.`);
    if (file.size > FIRMWARE_MAX_BYTES) return setError(`File is larger than ${FIRMWARE_MAX_BYTES / 1024} KB.`);
    const form = new FormData();
    if (deviceId) form.append('deviceId', deviceId); // fields must precede the file for the server parser
    form.append('file', file);
    setBusy(true);
    try { onAnalyzed(await api<FirmwareVersion>(`/api/orgs/${orgId}/firmware`, { form })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }

  return (
    <div>
      <div onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) void upload(f); }}
        style={{ border: `1px dashed ${drag ? 'var(--accent)' : 'var(--border-strong)'}`, borderRadius: 'var(--radius-lg)', padding: 20, textAlign: 'center', background: drag ? 'var(--accent-soft)' : 'transparent' }}>
        <Icon name="upload" size={20} className="faint" />
        <div style={{ margin: '6px 0 10px' }}>Drop a sketch (.ino, .cpp, .h) or an Echo JSON config</div>
        <button type="button" className="btn sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? <><span className="spinner" />Analyzing…</> : 'Choose file'}</button>
        <input ref={input} type="file" accept={FIRMWARE_EXTENSIONS.join(',')} hidden onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
        <div className="faint small" style={{ marginTop: 8 }}>The file is read as text and never executed. Hard-coded passwords are redacted before storage.</div>
      </div>
      {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
    </div>
  );
}

export function AnalysisView({ a, selectable, selected, onToggle }: { a: FirmwareAnalysis; selectable?: boolean; selected?: Set<string>; onToggle?: (m: string) => void }) {
  return (
    <div className="stack">
      <div>
        <h3 style={{ marginBottom: 6 }}>Detected sensors</h3>
        {a.sensors.length === 0 ? <p className="muted small" style={{ margin: 0 }}>None identified from the code.</p> : (
          <table className="table" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}><tbody>
            {a.sensors.map(s => (
              <tr key={s.metric}>
                {selectable && <td style={{ width: 32 }}><input type="checkbox" checked={selected?.has(s.metric)} onChange={() => onToggle?.(s.metric)} aria-label={`Use ${s.metric}`} /></td>}
                <td><strong style={{ fontWeight: 500 }}>{metricLabel(s.metric)}</strong> <span className="faint small">{s.hardware}{s.pin && ` · pin ${s.pin}`}</span></td>
                <td><span className={`badge ${s.confidence === 'high' ? 'normal' : s.confidence === 'medium' ? 'outline' : 'warning'}`}>{s.confidence}</span></td>
                <td className="faint small hide-mobile">{s.evidence[0] && <>line {s.evidence[0].line}: <code>{s.evidence[0].text.slice(0, 50)}</code></>}</td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
      {a.kind === 'source' && (
        <dl className="kv">
          <dt>Board</dt><dd>{a.board ?? 'Unknown'}</dd>
          <dt>MQTT library</dt><dd>{a.mqtt.library ?? 'None found'}</dd>
          <dt>Broker</dt><dd>{a.mqtt.host ? <code>{a.mqtt.host}:{a.mqtt.port ?? '?'}</code> : 'Not hard-coded'} · {a.mqtt.tls ? 'TLS' : 'no TLS'} · {a.mqtt.authenticated ? 'authenticated' : 'anonymous'}{a.mqtt.lastWill && ' · last will'}</dd>
          <dt>Topics in code</dt><dd>{a.mqtt.topics.length ? a.mqtt.topics.slice(0, 6).map(t => <div key={t.line + t.text}><code>{t.text}</code> <span className="faint small">line {t.line}</span></div>) : '—'}</dd>
          <dt>Payload keys</dt><dd>{a.payloadKeys.length ? a.payloadKeys.map(k => <code key={k} style={{ marginRight: 6 }}>{k}</code>) : '—'}</dd>
          <dt>Publish calls</dt><dd>{a.mqtt.publishCalls.length}</dd>
          {a.deviceIdDefine && <><dt>Device ID in code</dt><dd><code>{a.deviceIdDefine}</code></dd></>}
          <dt>Echo contract</dt><dd>{a.usesEchoConfig ? <span className="badge normal">uses echo_config.h</span> : <span className="badge outline">not yet</span>}</dd>
        </dl>
      )}
      {a.warnings.length > 0 && <div className="stack" style={{ gap: 6 }}>{a.warnings.map(w => <div key={w} className="notice warn small"><Icon name="alert" size={14} />{w}</div>)}</div>}
      {a.integration.length > 0 && <div><h3 style={{ marginBottom: 6 }}>Integration steps</h3><ol className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{a.integration.map(s => <li key={s}>{s}</li>)}</ol></div>}
    </div>
  );
}
