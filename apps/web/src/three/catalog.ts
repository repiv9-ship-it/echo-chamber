/**
 * The furniture catalogue ported from the "Office Designer & Seating Planner" artifact (about 1,000 items, 1.7 MB of
 * generated geometry code). It is loaded on demand: rooms render with the built-in models until it arrives.
 */
import type { CatalogEntry, KitItem } from './vendor/officeKit.js';

type KitModule = typeof import('./vendor/officeKit.js');
let mod: KitModule | null = null;
let pending: Promise<KitModule> | null = null;

/** The loaded module, or null while it is still loading. */
export const kitNow = (): KitModule | null => mod;
export function loadKit(): Promise<KitModule> {
  pending ??= import('./vendor/officeKit.js').then(m => (mod = m)).catch(e => { pending = null; throw e; });
  return pending;
}

/** Built once per page and shared by every scene (geometry is never disposed with a room). */
const cache = new Map<string, KitItem | null>();
export function kitItem(id: string): KitItem | null {
  if (!mod) return null;
  if (!cache.has(id)) {
    let it: KitItem | null = null;
    try { it = mod.buildItem(id); } catch (e) { console.warn('catalogue item failed to build', id, e); }
    cache.set(id, it);
  }
  return cache.get(id)!;
}

let entries: Map<string, CatalogEntry> | null = null;
export function catalogEntry(id: string): CatalogEntry | null {
  if (!mod) return null;
  entries ??= new Map(mod.catalogList().map(e => [e.id, e]));
  return entries.get(id) ?? null;
}
export type { CatalogEntry };
