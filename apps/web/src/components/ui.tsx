import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

// ------------------------------------------------------------------ toasts
type ToastKind = 'info' | 'success' | 'error';
type ToastItem = { id: number; text: string; kind: ToastKind };
let push: ((t: ToastItem) => void) | null = null;
let seq = 0;
export function toast(text: string, kind: ToastKind = 'info') {
  push?.({ id: ++seq, text, kind });
}
export const toastError = (e: unknown) => toast(e instanceof Error ? e.message : String(e), 'error');

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    push = t => {
      setItems(prev => [...prev.slice(-3), t]);
      setTimeout(() => setItems(prev => prev.filter(x => x.id !== t.id)), t.kind === 'error' ? 7000 : 4000);
    };
    return () => { push = null; };
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map(t => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span style={{ flex: 1 }}>{t.text}</span>
          <button className="btn ghost sm icon" aria-label="Dismiss" onClick={() => setItems(p => p.filter(x => x.id !== t.id))}><Icon name="close" size={14} /></button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ modal / drawer
export function Modal({ title, onClose, children, footer, wide, drawer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; drawer?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x)')?.focus();
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  const body = (
    <div ref={ref} className={drawer ? 'drawer' : `modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" onMouseDown={e => e.stopPropagation()}>
      <div className="modal-head"><h2>{title}</h2><button className="btn ghost icon modal-x" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </div>
  );
  return createPortal(
    drawer ? <><div className="overlay" onMouseDown={onClose} />{body}</> : <div className="overlay" onMouseDown={onClose}>{body}</div>,
    document.body
  );
}

export function Confirm({ title, message, confirmLabel = 'Confirm', danger, requireText, onConfirm, onClose }: {
  title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string; onConfirm: () => Promise<void> | void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const blocked = Boolean(requireText && typed !== requireText);
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className={`btn ${danger ? 'danger solid' : 'primary'}`} disabled={busy || blocked} onClick={async () => {
        setBusy(true);
        try { await onConfirm(); onClose(); } catch (e) { toastError(e); } finally { setBusy(false); }
      }}>{busy && <span className="spinner" />} {confirmLabel}</button>
    </>}>
      <div className="stack">
        <div className="muted">{message}</div>
        {requireText && <label className="field"><span>Type <code>{requireText}</code> to confirm</span><input className="input" value={typed} onChange={e => setTyped(e.target.value)} /></label>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ small pieces
export const Loading = ({ label = 'Loading…' }: { label?: string }) => <div className="loading"><span className="spinner" /> {label}</div>;
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}
export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  return <div className="notice crit"><Icon name="alert" /><div style={{ flex: 1 }}>{error}</div>{retry && <button className="btn sm" onClick={retry}>Retry</button>}</div>;
}
export function Status({ value, label }: { value: string; label?: string }) {
  const text = label ?? ({ normal: 'Normal', warning: 'Warning', critical: 'Critical', offline: 'Offline', online: 'Online', never_connected: 'Never connected' } as Record<string, string>)[value] ?? value;
  return <span className={`badge ${value}`}><span className={`dot ${value}`} />{text}</span>;
}
export function Panel({ title, sub, actions, children, flush, className }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`panel ${className ?? ''}`}>
      {title && <div className="panel-head"><h2>{title}{sub && <span className="sub">{sub}</span>}</h2>{actions && <div className="btn-row">{actions}</div>}</div>}
      <div className={`panel-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { toast('Clipboard unavailable', 'error'); } }}>
    <Icon name={done ? 'check' : 'copy'} size={14} />{done ? 'Copied' : label}
  </button>;
}
export function download(filename: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Minimal, safe markdown renderer (no HTML injection): paragraphs, headings, lists, bold, inline code. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const inline = (s: string, k: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={`${k}${i}`}>{part.slice(2, -2)}</strong>
      : part.startsWith('`') && part.endsWith('`') ? <code key={`${k}${i}`}>{part.slice(1, -1)}</code> : part);
  const flushPara = () => { if (para.length) { blocks.push(<p key={blocks.length}>{inline(para.join(' '), `p${blocks.length}`)}</p>); para = []; } };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it, `l${blocks.length}-${i}`)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };
  let table: string[][] | null = null;
  const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const flushTable = () => {
    if (!table) return;
    const [head, ...body] = table;
    const k = blocks.length;
    blocks.push(
      <div className="md-table" key={k}><table>
        <thead><tr>{head.map((c, i) => <th key={i}>{inline(c, `th${k}-${i}`)}</th>)}</tr></thead>
        <tbody>{body.map((r, ri) => <tr key={ri}>{head.map((_, ci) => <td key={ci}>{inline(r[ci] ?? '', `td${k}-${ri}-${ci}`)}</td>)}</tr>)}</tbody>
      </table></div>);
    table = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushPara(); flushList();
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; // header separator row
      (table ??= []).push(cells(line));
      continue;
    }
    flushTable();
    const h = line.match(/^#{1,4}\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) { flushPara(); flushList(); blocks.push(<h3 key={blocks.length}>{inline(h[1], `h${blocks.length}`)}</h3>); }
    else if (ul || ol) {
      flushPara();
      const ordered = Boolean(ol);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((ul ?? ol)![1]);
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  flushPara(); flushList(); flushTable();
  return <div className="md">{blocks}</div>;
}
