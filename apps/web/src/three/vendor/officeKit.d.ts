import type * as THREE from 'three';
export type KitClass = 'matte' | 'satin' | 'gloss' | 'wood' | 'fabric' | 'leather' | 'metal' | 'glass' | 'glow' | 'leaf';
export interface KitPart { key: string; cls: KitClass; accent: boolean; geometry: THREE.BufferGeometry }
export interface KitDef { id: string; name: string; cat: string; sub?: string; tags?: string[]; w: number; d: number; h: number; accent?: string; mount?: string; elev?: number }
export interface KitItem { def: KitDef; parts: KitPart[]; box: THREE.Box3; tris: number }
export interface CatalogEntry { id: string; name: string; cat: string; sub: string; tags: string[]; w: number; d: number; h: number; mount: string; elev: number; accent: string; surface: number | null }
export function buildItem(id: string): KitItem | null;
export function catalogList(): CatalogEntry[];
export const CATEGORIES: { id: string; name: string }[];
export function kitMaterials(): Record<KitClass, THREE.Material>;
export const PALETTE: Record<string, string>;
export const CATALOGUE_ERRORS: string[];
