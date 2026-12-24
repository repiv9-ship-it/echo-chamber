import { describe, expect, it } from 'vitest';
import { accentFor, contrast, PALETTES } from './theme';

describe('themes', () => {
  it('every accent, also a badly chosen one, stays readable in both modes', () => {
    for (const base of [...PALETTES.map(p => p.accent), '#ffff00', '#000000', '#ffffff', '#0000ff', '#808080', '#ff0000', '#101010']) for (const light of [true, false]) {
      const a = accentFor(base, light), name = `${base} ${light ? 'light' : 'dark'}`;
      expect(contrast(a.accent, light ? '#f1f1f3' : '#1b1d23'), name).toBeGreaterThanOrEqual(4.5);
      expect(contrast(a.accent, a.ink), `text on ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
