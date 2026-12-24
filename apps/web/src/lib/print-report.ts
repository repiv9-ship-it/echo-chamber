import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../components/ui';
import type { Report } from './types';

interface Stat { device?: string; room?: string | null; metric: string; unit: string; calibrated: boolean; samples: number; min: number | null; max: number | null; avg: number | null; stddev: number | null }

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const num = (v: number | null | undefined, unit: string) => (v == null ? '—' : `${Math.round(v * 100) / 100}${unit ? ' ' + esc(unit) : ''}`);

/** Prints a report as a clean, light, paper-friendly document (separate from the app's dark UI). */
export function printReport(r: Report, sensors: Stat[], orgName: string) {
  const d = r.data ?? {};
  const inc = d.incidents ?? {};
  const kpi = (label: string, value: unknown, hint: string) => `<div class="kpi"><div class="v">${esc(value)}</div><div class="l">${esc(label)}</div><div class="h">${esc(hint)}</div></div>`;
  const events = Object.entries((d.events ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]);
  const narrative = r.narrative ? renderToStaticMarkup(createElement(Markdown, { text: r.narrative })) : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
    @page { size: A4; margin: 16mm 14mm 18mm; }
    * { box-sizing: border-box; }
    body { font: 10.5pt/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1b2230; margin: 0; }
    header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #1b2230; padding-bottom: 8px; margin-bottom: 18px; }
    .brand { font-size: 9pt; letter-spacing: .12em; text-transform: uppercase; color: #5a6478; }
    h1 { font-size: 19pt; margin: 2px 0 0; }
    .period { text-align: right; font-size: 9pt; color: #5a6478; }
    h2 { font-size: 12.5pt; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #d6dbe4; break-after: avoid; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
    .kpi { border: 1px solid #d6dbe4; border-radius: 6px; padding: 10px 12px; }
    .kpi .v { font-size: 18pt; font-weight: 700; } .kpi .l { font-weight: 600; } .kpi .h { font-size: 8.5pt; color: #6b7487; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
    th { text-align: left; font-weight: 600; color: #3c4559; border-bottom: 1.5px solid #1b2230; padding: 5px 6px; }
    td { border-bottom: 1px solid #e4e8ee; padding: 5px 6px; vertical-align: top; }
    tr { break-inside: avoid; } td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .sev { font-size: 8pt; font-weight: 700; text-transform: uppercase; padding: 1px 6px; border-radius: 3px; }
    .sev.critical { background: #fde2e2; color: #a61b1b; } .sev.warning { background: #fdf0d5; color: #8a5a00; }
    .muted { color: #6b7487; font-size: 8.5pt; }
    .note { border-left: 3px solid #c9951c; background: #fdf8ea; padding: 8px 12px; font-size: 9.5pt; }
    .note p:first-child { margin-top: 0 } .note p:last-child { margin-bottom: 0 }
    .events { columns: 2; } .events div { display: flex; justify-content: space-between; border-bottom: 1px dotted #d6dbe4; padding: 2px 0; break-inside: avoid; }
    footer { margin-top: 26px; font-size: 8pt; color: #8a93a5; border-top: 1px solid #d6dbe4; padding-top: 6px; }
  </style></head><body>
  <header><div><div class="brand">Echo Chamber · ${esc(orgName)}</div><h1>${esc(r.title)}</h1></div>
    <div class="period">${esc(when(r.period_start))}<br>→ ${esc(when(r.period_end))}</div></header>
  <div class="kpis">
    ${kpi('Devices', d.overview?.totals?.devices ?? '—', `${d.overview?.totals?.online ?? 0} online at generation`)}
    ${kpi('Incidents', inc.total ?? 0, `${inc.critical ?? 0} critical · ${inc.warning ?? 0} warning`)}
    ${kpi('Unresolved', inc.unresolved ?? 0, 'at generation time')}
    ${kpi('Disconnections', (d.events?.disconnected ?? 0) + (d.events?.offline_timeout ?? 0), `${d.events?.invalid_payload ?? 0} invalid payloads`)}
  </div>
  ${narrative ? `<h2>Summary</h2><div class="note">${narrative}</div><div class="muted">AI-generated (${esc(r.model)}) from the data below. Verify before acting.</div>` : ''}
  <h2>Incidents</h2>
  ${(inc.items ?? []).length ? `<table><thead><tr><th>Incident</th><th>Peak</th><th>Status</th><th>Opened</th><th>Resolved</th></tr></thead><tbody>
    ${(inc.items as any[]).map(i => `<tr><td>${esc(i.title)}</td><td><span class="sev ${esc(i.peak_severity)}">${esc(i.peak_severity)}</span></td><td>${esc(i.status)}</td><td>${esc(when(i.opened_at))}</td><td>${esc(when(i.resolved_at))}</td></tr>`).join('')}
  </tbody></table>` : '<p class="muted">No incidents in this period.</p>'}
  <h2>Sensor statistics</h2>
  ${sensors.length ? `<table><thead><tr><th>Device</th><th>Sensor</th><th class="n">Samples</th><th class="n">Min</th><th class="n">Average</th><th class="n">Max</th><th class="n">Std dev</th></tr></thead><tbody>
    ${sensors.map(s => `<tr><td>${esc(s.device ?? '—')}${s.room ? `<div class="muted">${esc(s.room)}</div>` : ''}</td><td>${esc(s.metric)}${s.calibrated ? '' : '<div class="muted">raw, uncalibrated</div>'}</td><td class="n">${s.samples}</td><td class="n">${num(s.min, s.unit)}</td><td class="n">${num(s.avg, s.unit)}</td><td class="n">${num(s.max, s.unit)}</td><td class="n">${num(s.stddev, '')}</td></tr>`).join('')}
  </tbody></table>` : '<p class="muted">No telemetry in this period.</p>'}
  ${events.length ? `<h2>Device events</h2><div class="events">${events.map(([k, v]) => `<div><span>${esc(k.replace(/_/g, ' '))}</span><strong>${v}</strong></div>`).join('')}</div>` : ''}
  <footer>Generated ${esc(when(r.created_at))} by Echo Chamber from recorded telemetry and incidents.</footer>
  </body></html>`;

  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(html); doc.close();
  setTimeout(() => { frame.contentWindow!.focus(); frame.contentWindow!.print(); setTimeout(() => frame.remove(), 1000); }, 250);
}
