import { describe, expect, it } from 'vitest';
import { CATEGORIES, catalogList } from './vendor/officeKit.js';
import { GROUPS, materialIcon } from '../lib/materials';

describe('material library', () => {
  const list = catalogList();
  it('puts every category in exactly one group', () => {
    expect(GROUPS.flatMap(g => g.cats).sort()).toEqual(CATEGORIES.map(c => c.id).sort());
  });
  it('gives familiar materials the icon people expect', () => {
    const icon = (name: string) => materialIcon(list.find(e => e.name === name)!);
    expect(Object.fromEntries(['Sofa, 3 seat', 'Task chair', 'Coffee table, round', 'Espresso machine', 'Server rack, 42U glass door', 'Monstera', 'Filing cabinet, 2 drawer', 'Wall display, 65 in',
      'Laptop', 'Bookshelf divider, open cubes', 'Ceiling fan', 'Meeting table for 6', 'Whiteboard on wheels', 'Fridge', 'Toilet', 'Bar stool', 'Desk, 1.4 m', 'Dog bed', 'Paper towel holder', 'Woven wall hanging', 'Bar cart', 'Kettlebell set'].map(n => [n, icon(n)])))
      .toEqual({ 'Sofa, 3 seat': 'sofa', 'Task chair': 'chair', 'Coffee table, round': 'table', 'Espresso machine': 'coffee', 'Server rack, 42U glass door': 'server', Monstera: 'plant', 'Filing cabinet, 2 drawer': 'drawers',
        'Wall display, 65 in': 'screen', Laptop: 'laptop', 'Bookshelf divider, open cubes': 'divider', 'Ceiling fan': 'fan', 'Meeting table for 6': 'table', 'Whiteboard on wheels': 'board', Fridge: 'fridge', Toilet: 'toilet',
        'Bar stool': 'stool', 'Desk, 1.4 m': 'desk', 'Dog bed': 'pet', 'Paper towel holder': 'clean', 'Woven wall hanging': 'art', 'Bar cart': 'food', 'Kettlebell set': 'fitness' });
  });
});
