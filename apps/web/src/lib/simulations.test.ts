import { describe, expect, it } from 'vitest';
import type { Org } from './types';
import { simulationOf } from './simulations';

const org = (simulations: unknown) => ({ id: 'o', name: 'O', slug: 'o', created_at: '', settings: { simulations } }) as Org;
describe('simulation links', () => {
  it('gives the Wokwi project of a device', () => expect(simulationOf(org({ d: 'https://wokwi.com/projects/484307935386131457' }), 'd')).toBe('https://wokwi.com/projects/484307935386131457'));
  it('ignores everything that is not a Wokwi project', () => {
    for (const bad of ['javascript:alert(1)', 'https://wokwi.com.evil.test/projects/484307935386131457', 'http://wokwi.com/projects/484307935386131457', 'https://wokwi.com/projects/484307935386131457?x=1', 7, null])
      expect(simulationOf(org({ d: bad }), 'd')).toBeNull();
    expect(simulationOf(org('x'), 'd')).toBeNull();
    expect(simulationOf(null, 'd')).toBeNull();
  });
});
