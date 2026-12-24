import { useEffect, useMemo, useRef, useState } from 'react';
import { loadKit, type CatalogEntry } from '../three/catalog';
import { requestThumb } from '../three/thumbs';
import { OBJECT_DEFAULTS } from '../three/RoomScene';
import type { ObjectKind } from '../lib/types';
import { CATEGORY_ICONS, GROUPS, materialIcon, subIcon } from '../lib/materials';
import { AssetIcon } from './AssetIcon';
import { MaterialIcon } from './MaterialIcon';

/**
 * The material library: Echo's monitored equipment plus the furniture catalogue.
 * Front page: categories as icon tiles, in groups. Inside a category: its sub-groups, each material with its picture and icon.
 * Items are dragged onto the 2D plan or the 3D view, or clicked to add them at the first free spot.
 */
const ECHO_KINDS = (Object.keys(OBJECT_DEFAULTS) as ObjectKind[]).filter(k => k !== 'item');
const PAGE = 90;

export function Library({ onAddKind, onAddItem }: { onAddKind: (k: ObjectKind) => void; onAddItem: (e: CatalogEntry) => void }) {
  const [kit, setKit] = useState<{ list: CatalogEntry[]; cats: { id: string; name: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cat, setCat] = useState<string | null>(null);
  const [sub, setSub] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    let alive = true;
    loadKit().then(m => { if (alive) setKit({ list: m.catalogList(), cats: m.CATEGORIES }); }, e => alive && setError(String(e?.message ?? e)));
    return () => { alive = false; };
  }, []);
  useEffect(() => setLimit(PAGE), [cat, sub, q]);
  const open = (c: string | null) => { setCat(c); setSub(null); };

  const query = q.trim().toLowerCase();
  const catName = (id: string) => kit?.cats.find(c => c.id === id)?.name ?? id;
  const counts = useMemo(() => { const m = new Map<string, number>(); kit?.list.forEach(e => m.set(e.cat, (m.get(e.cat) ?? 0) + 1)); return m; }, [kit]);
  const inCat = useMemo(() => (kit && cat ? kit.list.filter(e => e.cat === cat) : []), [kit, cat]);
  const subs = useMemo(() => [...new Set(inCat.map(e => e.sub))], [inCat]);
  const items = useMemo(() => {
    if (!kit) return [];
    if (!query) return sub ? inCat.filter(e => e.sub === sub) : inCat;
    const words = query.split(/\s+/);
    return kit.list.filter(e => words.every(w => e.name.toLowerCase().includes(w) || e.id.includes(w) || e.tags.some(t => t.includes(w)) || e.sub.toLowerCase().includes(w)));
  }, [kit, inCat, sub, query]);
  // sections: by sub-group inside a category, by category in search results
  const sections = useMemo(() => {
    const m = new Map<string, CatalogEntry[]>();
    for (const e of items) { const k = query ? e.cat : e.sub; m.set(k, [...(m.get(k) ?? []), e]); }
    let left = limit;
    return [...m].map(([key, all]) => { const shown = all.slice(0, Math.max(0, left)); left -= shown.length; return { key, total: all.length, shown }; }).filter(s => s.shown.length);
  }, [items, limit, query]);
  const echo = query ? ECHO_KINDS.filter(k => OBJECT_DEFAULTS[k].label.toLowerCase().includes(query)) : cat ? [] : ECHO_KINDS;

  return (
    <div className="library stack">
      <input className="input" type="search" placeholder={kit ? `Search ${kit.list.length + ECHO_KINDS.length} materials…` : 'Search…'} value={q} onChange={e => setQ(e.target.value)} aria-label="Search the library" />

      {!query && cat && (
        <div className="lib-crumb">
          <button className="btn sm" onClick={() => open(null)}>← All materials</button>
          <MaterialIcon name={CATEGORY_ICONS[cat] ?? 'box'} size={18} /><strong className="ellipsis">{catName(cat)}</strong><span className="faint small">{inCat.length}</span>
        </div>
      )}
      {!query && cat && subs.length > 1 && (
        <div className="lib-cats" role="group" aria-label="Sub-groups">
          <button aria-pressed={!sub} className={!sub ? 'on' : ''} onClick={() => setSub(null)}>All</button>
          {subs.map(s => <button key={s} aria-pressed={sub === s} className={sub === s ? 'on' : ''} onClick={() => setSub(s)}><MaterialIcon name={subIcon(s, cat)} size={14} />{s}</button>)}
        </div>
      )}

      <div className="lib-scroll">
        {echo.length > 0 && <section>
          <h3 className="lib-h"><MaterialIcon name="equipment" />Echo equipment<span>{echo.length}</span></h3>
          <div className="palette">
            {echo.map(k => (
              <button key={k} draggable onDragStart={e => { e.dataTransfer.setData('application/x-echo-object', k); e.dataTransfer.effectAllowed = 'copy'; }} onClick={() => onAddKind(k)} title={`${OBJECT_DEFAULTS[k].w} × ${OBJECT_DEFAULTS[k].d} m`}>
                <AssetIcon kind={k} />{OBJECT_DEFAULTS[k].label}
              </button>
            ))}
          </div>
        </section>}

        {error && <div className="notice crit small">The furniture catalogue could not be loaded: {error}</div>}
        {!kit && !error && <div className="faint small row"><span className="spinner" />Loading the catalogue…</div>}

        {kit && !query && !cat && GROUPS.map(g => (
          <section key={g.name}>
            <h3 className="lib-h">{g.name}<span>{g.cats.reduce((n, c) => n + (counts.get(c) ?? 0), 0)}</span></h3>
            <div className="lib-tiles">
              {g.cats.map(c => <button key={c} className="lib-tile" onClick={() => open(c)}>
                <MaterialIcon name={CATEGORY_ICONS[c] ?? 'box'} size={22} /><span className="lib-tile-name">{catName(c)}</span><span className="faint">{counts.get(c) ?? 0}</span></button>)}
            </div>
          </section>
        ))}

        {kit && (query || cat) && sections.map(s => (
          <section key={s.key}>
            <h3 className="lib-h"><MaterialIcon name={query ? CATEGORY_ICONS[s.key] ?? 'box' : subIcon(s.key, cat!)} />{query ? catName(s.key) : s.key}<span>{s.total}</span></h3>
            <div className="lib-grid">{s.shown.map(e => <LibItem key={e.id} e={e} onAdd={onAddItem} />)}</div>
          </section>
        ))}
        {kit && query && !items.length && !echo.length && <div className="faint small">Nothing matches “{q}”.</div>}
        {items.length > limit && <button className="btn sm" onClick={() => setLimit(l => l + PAGE)}>Show more ({items.length - limit})</button>}
      </div>
    </div>
  );
}

function LibItem({ e, onAdd }: { e: CatalogEntry; onAdd: (e: CatalogEntry) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancel = () => {};
    const io = new IntersectionObserver(([en]) => {
      if (en.isIntersecting) { cancel = requestThumb(e.id, setUrl); io.disconnect(); }
    }, { rootMargin: '120px' });
    io.observe(el);
    return () => { io.disconnect(); cancel(); };
  }, [e.id]);
  const where = e.mount === 'wall' ? ' · on a wall' : e.mount === 'ceiling' ? ' · ceiling' : e.mount === 'surface' ? ' · on a table' : '';
  return (
    <button ref={ref} className="lib-item" draggable title={`${e.name}\n${e.w} × ${e.d} × ${e.h} m${where}`}
      onDragStart={ev => { ev.dataTransfer.setData('application/x-echo-item', e.id); ev.dataTransfer.effectAllowed = 'copy'; }} onClick={() => onAdd(e)}>
      <span className="lib-thumb">{url ? <img src={url} alt="" draggable={false} /> : <span className="lib-ph" />}<span className="lib-badge"><MaterialIcon name={materialIcon(e)} size={15} /></span></span>
      <span className="lib-name">{e.name}</span>
      <span className="lib-size">{e.w} × {e.d} m{where}</span>
    </button>
  );
}
