import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface Series { label: string; color: string; values: (number | null)[]; band?: { min: (number | null)[]; max: (number | null)[] } }
export interface Threshold { value: number; color: string; label: string }

import { token, useThemeVersion } from '../lib/theme';

/** Time-series chart (uPlot). `x` is unix seconds. Gaps (null) are kept, never interpolated. */
export function TimeChart({ x, series, height = 240, thresholds = [], unit = '', step = false, yRange }: {
  x: number[]; series: Series[]; height?: number; thresholds?: Threshold[]; unit?: string; step?: boolean; yRange?: [number, number];
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const tip = useRef<HTMLDivElement>(null), look = useThemeVersion();

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const text = token('--text-3'), grid = token('--border');
    const thresholdPlugin: uPlot.Plugin = {
      hooks: {
        draw: [u => {
          const ctx = u.ctx;
          for (const t of thresholds) {
            const y = u.valToPos(t.value, 'y', true);
            if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) continue;
            ctx.save();
            ctx.strokeStyle = t.color; ctx.setLineDash([5, 4]); ctx.lineWidth = 1 * devicePixelRatio;
            ctx.beginPath(); ctx.moveTo(u.bbox.left, y); ctx.lineTo(u.bbox.left + u.bbox.width, y); ctx.stroke();
            ctx.fillStyle = t.color; ctx.font = `${11 * devicePixelRatio}px ui-monospace, monospace`;
            ctx.fillText(`${t.label} ${t.value}`, u.bbox.left + 6 * devicePixelRatio, y - 4 * devicePixelRatio);
            ctx.restore();
          }
        }],
        setCursor: [u => {
          const t = tip.current; const i = u.cursor.idx;
          if (!t) return;
          if (i === null || i === undefined || u.cursor.left === undefined || u.cursor.left < 0) { t.style.display = 'none'; return; }
          const time = new Date(u.data[0][i] * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
          t.replaceChildren(Object.assign(document.createElement('div'), { textContent: time, style: 'color: var(--text-3)' }));
          series.forEach((s, k) => {
            const v = u.data[k + 1]?.[i];
            const row = document.createElement('div');
            row.textContent = `${s.label}: ${v === null || v === undefined ? '—' : `${Number(v).toFixed(2)} ${unit}`}`;
            row.style.color = s.color;
            t.appendChild(row);
          });
          t.style.display = 'block';
          const left = u.cursor.left + u.bbox.left / devicePixelRatio;
          t.style.left = `${Math.min(left + 12, el.clientWidth - t.offsetWidth - 4)}px`;
          t.style.top = `${(u.cursor.top ?? 0) + 8}px`;
        }]
      }
    };
    const data: uPlot.AlignedData = [x, ...series.map(s => s.values)];
    const opts: uPlot.Options = {
      width: el.clientWidth, height,
      padding: [12, 8, 0, 0],
      cursor: { points: { size: 6 }, drag: { x: true, y: false } },
      legend: { show: false },
      // A single timestamp would otherwise make uPlot stretch the axis over years.
      scales: { x: { time: true, range: () => {
        const xs = x.filter(Number.isFinite);
        if (!xs.length) { const now = Date.now() / 1000; return [now - 3600, now]; }
        const lo = Math.min(...xs), hi = Math.max(...xs);
        return lo === hi ? [lo - 1800, hi + 1800] : [lo, hi];
      } }, y: yRange ? { range: yRange } : { range: (_u, min, max) => {
        const vals = [min, max, ...thresholds.map(t => t.value)].filter(v => v !== null && Number.isFinite(v)) as number[];
        if (!vals.length) return [0, 1];
        let lo = Math.min(...vals), hi = Math.max(...vals);
        if (lo === hi) { lo -= 1; hi += 1; }
        const pad = (hi - lo) * 0.08;
        return [lo - pad, hi + pad];
      } } },
      axes: [
        { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, font: '11px ui-sans-serif, system-ui' },
        { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 52, font: '11px ui-monospace, monospace', values: (_u, v) => v.map(n => `${+n.toFixed(2)}`) }
      ],
      series: [{}, ...series.map(s => ({
        label: s.label, stroke: s.color, width: 1.6, spanGaps: false,
        ...(step ? { paths: uPlot.paths.stepped!({ align: 1 }) } : {}),
        points: { show: x.length < 60, size: 4 }
      }))],
      plugins: [thresholdPlugin]
    };
    plot.current?.destroy();
    plot.current = new uPlot(opts, data, el);
    const ro = new ResizeObserver(() => plot.current?.setSize({ width: el.clientWidth, height }));
    ro.observe(el);
    return () => { ro.disconnect(); plot.current?.destroy(); plot.current = null; };
  }, [x, series, height, thresholds, unit, step, yRange, look]);

  return <div className="chart" ref={wrap} style={{ minHeight: height }}><div ref={tip} className="chart-tip" style={{ display: 'none' }} /></div>;
}

/** Inline sparkline as SVG (cheap enough for lists). */
export function Sparkline({ values, color = 'var(--accent)', width = 120, height = 28 }: { values: number[]; color?: string; width?: number; height?: number }) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / span) * (height - 4)}`).join(' ');
  return <svg width={width} height={height} aria-hidden="true"><polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" /></svg>;
}
