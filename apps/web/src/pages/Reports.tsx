import { Fragment, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { ok, sb, publicConfig } from '../lib/supabase';
import { useAsync, useWorkspace } from '../lib/workspace';
import type { Report } from '../lib/types';
import { printReport } from '../lib/print-report';
import { dateTime, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Empty, ErrorBox, Loading, Markdown, Modal, Panel, download, toast, toastError } from '../components/ui';

interface SensorStat { device?: string; room?: string | null; metric: string; unit: string; calibrated: boolean; samples: number; min: number | null; max: number | null; avg: number | null; stddev: number | null; coefficient_of_variation: number | null }

export default function Reports() {
  const ws = useWorkspace();
  const [params, setParams] = useSearchParams();
  const openId = params.get('id');
  const [creating, setCreating] = useState(false);
  const list = useAsync(async () => ok(await sb().from('reports').select('id, title, kind, period_start, period_end, model, created_at')
    .eq('org_id', ws.org!.id).order('created_at', { ascending: false }).limit(100)) as Report[], [ws.org?.id]);

  return (
    <>
      <TopBar crumbs={['Reports']}>{ws.canEdit && <button className="btn sm primary" onClick={() => setCreating(true)}><Icon name="plus" size={14} />Generate report</button>}</TopBar>
      <div className="page">
        <div className="page-head"><div><h1>Reports</h1><p>Statistics computed from stored telemetry, incidents and events. The AI narrative is optional and labelled.</p></div></div>
        <section className="panel">
          {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} retry={list.reload} /> : !list.data?.length ? (
            <Empty title="No reports yet" action={ws.canEdit && <button className="btn primary" onClick={() => setCreating(true)}>Generate the first report</button>}>Daily and weekly summaries of incidents, connectivity and sensor behaviour.</Empty>
          ) : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Report</th><th className="hide-mobile">Period</th><th className="hide-mobile">Narrative</th><th>Created</th></tr></thead>
              <tbody>{list.data.map(r => (
                <tr key={r.id} className="clickable" onClick={() => setParams({ id: r.id })}>
                  <td style={{ fontWeight: 500 }}>{r.kind[0].toUpperCase() + r.kind.slice(1)} report</td>
                  <td className="hide-mobile">{dateTime(r.period_start)} → {dateTime(r.period_end)}</td>
                  <td className="hide-mobile">{r.model ? 'AI' : '—'}</td>
                  <td>{timeAgo(r.created_at)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
      </div>
      {creating && <CreateReport onClose={() => setCreating(false)} onCreated={r => { setCreating(false); list.reload(); setParams({ id: r.id }); if (r.narrativeError) toast(`Report saved without AI narrative: ${r.narrativeError}`, 'info'); }} />}
      {openId && <ReportView id={openId} onClose={() => setParams({})} />}
    </>
  );
}

function CreateReport({ onClose, onCreated }: { onClose: () => void; onCreated: (r: Report) => void }) {
  const ws = useWorkspace();
  const [kind, setKind] = useState<'daily' | 'weekly' | 'custom'>('daily');
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [from, setFrom] = useState(local(new Date(Date.now() - 86400_000)));
  const [to, setTo] = useState(local(new Date()));
  const [narrative, setNarrative] = useState(publicConfig?.ai.configured ?? false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = { kind, narrative };
      if (kind === 'custom') {
        const f = new Date(from), t = new Date(to);
        if (!(t.getTime() - f.getTime() >= 3600_000)) throw new Error('The period must be at least one hour.');
        if (t.getTime() - f.getTime() > 30 * 86400_000) throw new Error('The period cannot exceed 30 days.');
        body.from = f.toISOString(); body.to = new Date(Math.min(t.getTime(), Date.now())).toISOString();
      }
      onCreated(await api<Report>(`/api/orgs/${ws.org!.id}/reports`, { body }));
    } catch (e) { toastError(e); setBusy(false); }
  };

  return (
    <Modal title="Generate report" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={submit}>{busy ? 'Generating…' : 'Generate'}</button></>}>
      <div className="stack">
        <div className="seg" role="group" aria-label="Report period">
          {(['daily', 'weekly', 'custom'] as const).map(k => <button key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>{k === 'daily' ? 'Last 24 hours' : k === 'weekly' ? 'Last 7 days' : 'Custom'}</button>)}
        </div>
        {kind === 'custom' && <div className="form-grid">
          <label className="field"><span>From</span><input className="input" type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label className="field"><span>To</span><input className="input" type="datetime-local" value={to} onChange={e => setTo(e.target.value)} /></label>
        </div>}
        <label className="check"><input type="checkbox" checked={narrative} disabled={!publicConfig?.ai.configured} onChange={e => setNarrative(e.target.checked)} />
          Add an AI-written narrative {publicConfig?.ai.configured ? '(uses only the report data)' : '(AI not configured on the server)'}</label>
      </div>
    </Modal>
  );
}

function ReportView({ id, onClose }: { id: string; onClose: () => void }) {
  const ws = useWorkspace();
  const res = useAsync(async () => ok(await sb().from('reports').select('*').eq('id', id).eq('org_id', ws.org!.id).maybeSingle()) as Report | null, [id]);
  const r = res.data;
  const d = r?.data;
  const sensors: SensorStat[] = d?.sensors?.sensors ?? [];
  const fmt = (v: number | null | undefined, unit: string) => (v == null ? '—' : `${v}${unit ? ` ${unit}` : ''}`);

  const exportMd = () => r && download(`echo-report-${r.period_end.slice(0, 10)}.md`, toMarkdown(r, sensors), 'text/markdown');
  const exportJson = () => r && download(`echo-report-${r.period_end.slice(0, 10)}.json`, JSON.stringify(r, null, 2), 'application/json');

  return (
    <Modal wide title={r?.title ?? 'Report'} onClose={onClose} footer={r ? <><button className="btn" onClick={exportJson}><Icon name="download" size={14} />JSON</button><button className="btn" onClick={exportMd}><Icon name="download" size={14} />Markdown</button><button className="btn primary" onClick={() => printReport(r, sensors, ws.org?.name ?? '')}><Icon name="report" size={14} />Print / PDF</button></> : undefined}>
      {res.loading ? <Loading /> : res.error ? <ErrorBox error={res.error} retry={res.reload} /> : !r || !d ? <Empty title="Report not found" /> : (
        <div className="stack">
          <div className="kpis" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", marginBottom: 0 }}>
            <div className="kpi"><div className="label">Devices</div><div className="value">{d.overview?.totals?.devices ?? '—'}</div><div className="hint">{d.overview?.totals?.online ?? 0} online at generation</div></div>
            <div className="kpi"><div className="label">Incidents</div><div className="value">{d.incidents?.total ?? 0}</div><div className="hint">{d.incidents?.critical ?? 0} critical · {d.incidents?.warning ?? 0} warning</div></div>
            <div className="kpi"><div className="label">Unresolved</div><div className="value">{d.incidents?.unresolved ?? 0}</div><div className="hint">at generation time</div></div>
            <div className="kpi"><div className="label">Disconnections</div><div className="value">{(d.events?.disconnected ?? 0) + (d.events?.offline_timeout ?? 0)}</div><div className="hint">{d.events?.invalid_payload ?? 0} invalid payloads</div></div>
          </div>

          {r.narrative && <Panel title="Narrative" sub={`AI-generated (${r.model}) from the data below — verify before acting`}><div className="md"><Markdown text={r.narrative} /></div></Panel>}

          <Panel title="Incidents" sub={`${d.incidents?.items?.length ?? 0} listed`} flush>
            {!d.incidents?.items?.length ? <Empty title="No incidents in this period" /> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Title</th><th>Peak</th><th>Status</th><th className="hide-mobile">Opened</th><th className="hide-mobile">Resolved</th></tr></thead>
                <tbody>{d.incidents.items.map((i: any, n: number) => (
                  <tr key={n}><td>{i.title}</td><td><span className={`badge ${i.peak_severity}`}>{i.peak_severity}</span></td><td>{i.status}</td><td className="hide-mobile">{dateTime(i.opened_at)}</td><td className="hide-mobile">{dateTime(i.resolved_at)}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>

          <Panel title="Sensor statistics" sub="sorted by variability (coefficient of variation)" flush>
            {!sensors.length ? <Empty title="No telemetry in this period" /> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Device</th><th>Sensor</th><th>Samples</th><th>Min</th><th>Avg</th><th>Max</th><th className="hide-mobile">Std dev</th></tr></thead>
                <tbody>{sensors.map((s, n) => (
                  <tr key={n}><td>{s.device ?? '—'}<div className="muted">{s.room ?? ''}</div></td>
                    <td>{s.metric}{!s.calibrated && <div className="muted">raw, uncalibrated</div>}</td><td>{s.samples}</td>
                    <td>{fmt(s.min, s.unit)}</td><td>{fmt(s.avg, s.unit)}</td><td>{fmt(s.max, s.unit)}</td><td className="hide-mobile">{s.stddev ?? '—'}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>

          {d.events && Object.keys(d.events).length > 0 && <Panel title="Device events">
            <dl className="kv">{Object.entries(d.events as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([k, v]) => <Fragment key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{v}</dd></Fragment>)}</dl>
          </Panel>}
        </div>
      )}
    </Modal>
  );
}

function toMarkdown(r: Report, sensors: SensorStat[]): string {
  const d = r.data;
  const lines = [`# ${r.title}`, '', `Period: ${r.period_start} → ${r.period_end}`, '',
    `- Incidents: ${d.incidents?.total ?? 0} (${d.incidents?.critical ?? 0} critical, ${d.incidents?.warning ?? 0} warning, ${d.incidents?.unresolved ?? 0} unresolved)`,
    `- Devices: ${d.overview?.totals?.devices ?? 0} (${d.overview?.totals?.online ?? 0} online at generation)`, ''];
  if (r.narrative) lines.push(`## Narrative (AI-generated, ${r.model})`, '', r.narrative, '');
  lines.push('## Incidents', '', '| Title | Peak | Status | Opened | Resolved |', '|---|---|---|---|---|');
  for (const i of d.incidents?.items ?? []) lines.push(`| ${String(i.title).replace(/\|/g, '/')} | ${i.peak_severity} | ${i.status} | ${i.opened_at} | ${i.resolved_at ?? ''} |`);
  lines.push('', '## Sensor statistics', '', '| Device | Sensor | Samples | Min | Avg | Max | Std dev |', '|---|---|---|---|---|---|---|');
  for (const s of sensors) lines.push(`| ${s.device ?? ''} | ${s.metric}${s.calibrated ? '' : ' (raw)'} | ${s.samples} | ${s.min ?? ''} | ${s.avg ?? ''} | ${s.max ?? ''} | ${s.stddev ?? ''} |`);
  return lines.join('\n');
}
