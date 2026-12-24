/**
 * Colour themes. One accent and one tint decide everything else: theme.css derives every colour of the app from them.
 * The choice is saved with the account (profiles.preferences) and mirrored in this browser, so the page opens in the right colours.
 */
import { useSyncExternalStore } from 'react';
import type { Prefs } from './types';

export const PALETTES = [
  { id: 'gold', name: 'Echo Gold', accent: '#f5c542', tone: '#b08a2e' },
  { id: 'ocean', name: 'Ocean', accent: '#38a3f5', tone: '#2f6fb0' },
  { id: 'emerald', name: 'Emerald', accent: '#2fcf8f', tone: '#23896a' },
  { id: 'violet', name: 'Violet', accent: '#9b7bff', tone: '#6a55b8' },
  { id: 'rose', name: 'Rose', accent: '#ff6f91', tone: '#b04a68' },
  { id: 'graphite', name: 'Graphite', accent: '#c3cad6', tone: '#7b8494' }
] as const;
export type Look = Pick<Prefs, 'theme' | 'palette' | 'accent'>;

type Rgb = [number, number, number];
export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const rgb = (h: string): Rgb => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb) => `#${c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => v + (b[i] - v) * t) as Rgb;
const lum = (c: Rgb) => { const [r, g, b] = c.map(v => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** The accent, moved towards black or white until text in it is readable (4.5:1) on this mode's surfaces, and what to write on it. */
export function accentFor(base: string, light: boolean): { accent: string; accent2: string; ink: string } {
  const ground = light ? '#f1f1f3' : '#1b1d23', to: Rgb = light ? [0, 0, 0] : [255, 255, 255];
  let accent = base.toLowerCase();
  for (let t = 0; contrast(accent, ground) < 4.6 && t < 1; t += 0.04) accent = hex(mix(rgb(base), to, t));
  const ink = contrast(accent, '#ffffff') > contrast(accent, '#14120c') ? '#ffffff' : '#14120c';
  return { accent, accent2: hex(mix(rgb(accent), ink === '#ffffff' ? [0, 0, 0] : [255, 255, 255], 0.16)), ink };
}

const KEY = 'echo.look', system = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
let now: Look = {};

/** Colours the page at once. Charts and 3D views redraw on the `echo:theme` event. */
export function applyLook(look: Look, remember = true) {
  now = { theme: look.theme, palette: look.palette, accent: look.accent };
  const light = look.theme === 'light' || (look.theme === 'system' && system());
  const p = PALETTES.find(x => x.id === look.palette) ?? PALETTES[0], base = isHex(look.accent) ? look.accent : p.accent;
  const a = accentFor(base, light), root = document.documentElement;
  root.dataset.theme = light ? 'light' : 'dark';
  root.style.setProperty('--accent', a.accent); root.style.setProperty('--accent-2', a.accent2); root.style.setProperty('--accent-ink', a.ink);
  root.style.setProperty('--tone', isHex(look.accent) ? base : p.tone);
  if (remember) try { localStorage.setItem(KEY, JSON.stringify(now)); } catch { /* private window */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f4f4f6' : '#0a0b0e');
  window.dispatchEvent(new Event('echo:theme'));
}
export function restoreLook() {
  let saved: Look = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* nothing saved */ }
  applyLook(saved, false);
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (now.theme === 'system') applyLook(now); });
}

/** A colour of the current theme for canvases, which cannot use CSS variables. */
export function token(name: string): string {
  const probe = document.createElement('i');
  probe.style.color = `var(${name})`; document.body.append(probe);
  const c = getComputedStyle(probe).color; probe.remove();
  return c;
}

let version = 0;
if (typeof window !== 'undefined') window.addEventListener('echo:theme', () => { version++; });
/** Changes when the colours change, for things drawn on a canvas. */
export const useThemeVersion = () => useSyncExternalStore(cb => { addEventListener('echo:theme', cb); return () => removeEventListener('echo:theme', cb); }, () => version);
