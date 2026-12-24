import { useMemo } from 'react';
import { boardById, partById, type BuildPart, type Wire } from '@echo/shared';

const STEP = 24, BW = 168, PW = 148, GAP = 118, HEAD = 34;
/** Wire colours as in real life: black for ground, red for power. Signals take the colour of their part. */
export const wireColor = (w: Wire, i: number) => (w.kind === 'ground' ? 'var(--wire-gnd)' : w.kind === 'power' ? 'var(--wire-power)' : `var(--wire-${(i % 6) + 1})`);

/** The board with its real pin order, the chosen parts around it and every wire. `on`: the wire being connected now. */
export function Wiring({ board: id, parts, wires, on, onPick }: { board: string; parts: BuildPart[]; wires: Wire[]; on: number | null; onPick: (i: number) => void }) {
  const board = boardById(id)!;
  const layout = useMemo(() => {
    const rows = Math.max(board.left.length, board.right.length), boardH = rows * STEP + 58;
    const boxes = parts.map((p, i) => {
      const mine = wires.map((w, k) => ({ w, k })).filter(x => x.w.part === p.part), sig = mine.filter(x => x.w.kind === 'signal');
      const left = sig.filter(x => x.w.side === 'left').length * 2 >= sig.length && sig.some(x => x.w.side === 'left');
      return { p, i, mine, side: left ? 'left' as const : 'right' as const, at: sig.reduce((n, x) => n + x.w.row, 0) / (sig.length || 1), h: HEAD + mine.length * 22 + 8, y: 0 };
    });
    // one column per side, in the order of their pins so wires cross as little as possible
    const height = (side: string) => boxes.filter(b => b.side === side).reduce((n, b) => n + b.h + 16, 0);
    for (const b of [...boxes].sort((a, c) => a.h - c.h)) { const other = b.side === 'left' ? 'right' : 'left'; if (height(b.side) - height(other) > b.h * 2) b.side = other; }
    let H = boardH;
    for (const side of ['left', 'right']) {
      let y = 10;
      for (const b of boxes.filter(x => x.side === side).sort((a, c) => a.at - c.at)) { b.y = Math.max(y, 30 + b.at * STEP - b.h / 2); y = b.y + b.h + 16; }
      const over = y - Math.max(boardH, height(side) + 10);
      if (over > 0) { let cap = Infinity; for (const b of boxes.filter(x => x.side === side).sort((a, c) => c.y - a.y)) { b.y = Math.min(b.y, Math.max(cap - b.h - 16, 0), Math.max(boardH, height(side) + 10) - b.h - 6); cap = b.y; } }
      H = Math.max(H, height(side) + 20);
    }
    return { boxes, boardH, H: H + 20 };
  }, [board, parts, wires]);
  const has = { left: layout.boxes.some(b => b.side === 'left'), right: layout.boxes.some(b => b.side === 'right') };
  const bx = has.left ? PW + GAP : 24, W = bx + BW + (has.right ? GAP + PW : 24);
  const pin = (side: 'left' | 'right', row: number) => ({ x: side === 'left' ? bx + 8 : bx + BW - 8, y: 30 + row * STEP });
  const used = new Map(wires.map((w, i) => [`${w.side}${w.row}`, wireColor(w, i)] as const));
  const path = (w: Wire, k: number, b: typeof layout.boxes[number]) => {
    const a = pin(w.side, w.row), row = b.mine.findIndex(x => x.k === k), y = b.y + HEAD + row * 22 + 6, x = b.side === 'left' ? PW : bx + BW + GAP, s = b.side === 'left' ? -1 : 1;
    if (w.side === b.side) { const mid = (a.x + x) / 2 + ((k % 5) - 2) * 7; return `M${a.x} ${a.y} C${mid} ${a.y} ${mid} ${y} ${x} ${y}`; }
    // the pin is on the other side: around the end of the board, not across its pins
    const low = w.row * STEP > layout.boardH / 2, edge = low ? layout.boardH + 4 + (k % 4) * 3 : 6 + (k % 3) * 3, out = w.side === 'left' ? bx - 14 - (k % 4) * 6 : bx + BW + 14 + (k % 4) * 6, back = s > 0 ? bx + BW + 16 + (k % 4) * 6 : bx - 16 - (k % 4) * 6;
    return `M${a.x} ${a.y} L${out} ${a.y} L${out} ${edge} L${back} ${edge} C${back + s * 30} ${edge} ${back} ${y} ${x} ${y}`;
  };
  return (
    <svg className={`wiring ${on !== null ? 'focus' : ''}`} viewBox={`0 0 ${W} ${layout.H}`} role="img" aria-label={`Wiring of ${board.name} with ${parts.map(p => partById(p.part)?.name).join(', ')}`}>
      <rect className="pcb" x={bx} y={6} width={BW} height={layout.boardH - 8} rx={10} />
      <rect className="chip" x={bx + 50} y={26} width={BW - 100} height={74} rx={4} /><path className="antenna" d={`M${bx + 58} 34h8v8h8v-8h8v8h8v-8h8v8h8`} />
      <text className="chip-name" x={bx + BW / 2} y={72}>{board.chip.toUpperCase().replace('ESP32S', 'ESP32-S').replace('ESP32C', 'ESP32-C')}</text>
      <rect className="usb" x={bx + BW / 2 - 17} y={layout.boardH - 20} width={34} height={22} rx={4} /><text className="usb-name" x={bx + BW / 2} y={layout.boardH - 26}>USB</text>
      {(['left', 'right'] as const).map(side => board[side].map((p, row) => {
        const q = pin(side, row), c = used.get(`${side}${row}`), off = p.io !== undefined ? board.avoid[p.io] : undefined, care = p.io !== undefined ? board.care[p.io] : undefined;
        return <g key={side + row} className={`pin ${c ? 'used' : ''} ${off || (p.io === undefined && !p.power) ? 'off' : ''}`}>
          <circle cx={q.x} cy={q.y} r={5} style={c ? { fill: c } : undefined} /><text x={side === 'left' ? q.x + 10 : q.x - 10} y={q.y + 4} textAnchor={side === 'left' ? 'start' : 'end'}>{p.label}</text>
          <title>{off ? `Do not use: ${off}` : care ?? (p.power ? `Power: ${p.power}` : 'Free pin')}</title></g>;
      }))}
      {layout.boxes.map(b => { const x = b.side === 'left' ? 4 : bx + BW + GAP, def = partById(b.p.part)!; return (
        <g key={b.p.part} className="part-box">
          <rect x={x} y={b.y} width={PW - 4} height={b.h} rx={10} /><rect x={x + 10} y={b.y + 10} width={12} height={12} rx={3} className="swatch" style={{ fill: def.color }} />
          <text className="part-name" x={x + 28} y={b.y + 20}>{def.name.replace(/ (temperature|motion|gas|vibration|badge|water).*| \(.*/, '')}</text>
          {b.mine.map(({ w, k }, r) => <text key={k} className="part-pin" x={b.side === 'left' ? x + PW - 18 : x + 14} y={b.y + HEAD + r * 22 + 10} textAnchor={b.side === 'left' ? 'end' : 'start'}>{w.from.replace(/ \(through.*/, '')}</text>)}
        </g>); })}
      {layout.boxes.flatMap(b => b.mine.map(({ w, k }) => <g key={k} className={`wire ${on === k ? 'on' : ''}`} onClick={() => onPick(k)}>
        <path className="hit" d={path(w, k, b)} /><path d={path(w, k, b)} style={{ stroke: wireColor(w, k) }} /><circle cx={b.side === 'left' ? PW : bx + BW + GAP} cy={b.y + HEAD + b.mine.findIndex(x => x.k === k) * 22 + 6} r={4} style={{ fill: wireColor(w, k) }} />
        <title>{`${partById(w.part)!.name}: ${w.from} → ${w.to}`}</title></g>))}
    </svg>
  );
}
