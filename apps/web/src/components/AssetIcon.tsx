import type { ObjectKind } from '../lib/types';

const ASSET_PATHS: Record<ObjectKind, string> = {
  rack: 'M6 2h12v20H6zM8 5h8M8 8h8M8 11h8M8 14h8M8 17h8', server: 'M3 8h18v8H3zM6 12h.01M9 12h.01M14 11h4v2h-4z',
  network: 'M3 9h18v6H3zM6 12h1M9 12h1M12 12h1M15 12h1M18 12h1', workstation: 'M3 14h18M5 14v6M19 14v6M8 4h8v6H8zM12 10v4',
  desk: 'M3 10h18M5 10v9M19 10v9M5 14h14', door: 'M5 21V3h11v18M16 21h3M13 12h.01M3 21h2', window: 'M4 4h16v16H4zM12 4v16M4 12h16',
  cooling: 'M5 2h14v20H5zM12 9a3 3 0 1 0 0 .01M12 17a3 3 0 1 0 0 .01', ups: 'M6 3h12v18H6zM9 6h6v3H9zM12 13l-2 3h4l-2 3',
  cabinet: 'M5 3h14v18H5zM5 9h14M5 15h14M10 6h4M10 12h4M10 18h4', pillar: 'M8 3h8v18H8zM6 21h12M6 3h12',
  item: 'M4 8l8-4 8 4-8 4zM4 8v8l8 4 8-4V8M12 12v8'
};
export function AssetIcon({ kind }: { kind: ObjectKind }) {
  return <svg className="asset-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ASSET_PATHS[kind]} /></svg>;
}
