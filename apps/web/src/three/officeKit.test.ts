import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { buildItem, catalogList, CATEGORIES, CATALOGUE_ERRORS } from './vendor/officeKit.js';

const all = catalogList();

describe('office catalogue (ported from the artifact)', () => {
  it('loads every catalogue file without problems', () => {
    expect(CATALOGUE_ERRORS).toEqual([]);
    expect(all.length).toBeGreaterThan(900);
    expect(CATEGORIES.length).toBeGreaterThan(15);
  });
  it('builds every item with geometry that fits its catalogue size', () => {
    const bad: string[] = [];
    for (const e of all) {
      const it = buildItem(e.id);
      if (!it || !it.parts.length) { bad.push(`${e.id}: empty`); continue; }
      if (it.parts.some(p => !p.geometry.attributes.color)) bad.push(`${e.id}: no colours`);
      const s = it.box.getSize(new THREE.Vector3());
      if (s.x > e.w * 1.6 + 0.1 || s.z > e.d * 1.6 + 0.1) bad.push(`${e.id}: ${s.x.toFixed(2)}x${s.z.toFixed(2)} vs ${e.w}x${e.d}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);
});
