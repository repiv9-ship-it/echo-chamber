import { MATERIAL_ICONS, type MaterialIconKey } from '../lib/materials';

export function MaterialIcon({ name, size = 16 }: { name: MaterialIconKey; size?: number }) {
  return <svg className="mat-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={MATERIAL_ICONS[name]} /></svg>;
}
