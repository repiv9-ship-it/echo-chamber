import type { Device, Org } from './types';

/** Address of the Wokwi project for each device id, kept in the workspace settings. Only Wokwi project links are used. */
export function simulationOf(org: Org | null, deviceId: string): string | null {
  const all = org?.settings?.simulations;
  const url = all && typeof all === 'object' ? (all as Record<string, unknown>)[deviceId] : null;
  return typeof url === 'string' && /^https:\/\/wokwi\.com\/projects\/\d{6,24}$/.test(url) ? url : null;
}
export const simulated = (org: Org | null, devices: Device[]) => devices.filter(d => simulationOf(org, d.id));
