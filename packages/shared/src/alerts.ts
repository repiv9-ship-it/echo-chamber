/**
 * Deterministic threshold evaluation. This is the only thing that decides an alert's severity.
 * The AI never triggers or clears alerts.
 */
export type Severity = 'normal' | 'warning' | 'critical';

export interface ThresholdRule {
  warn_high: number | null;
  crit_high: number | null;
  warn_low: number | null;
  crit_low: number | null;
  /** Value band a reading must clear before a level is lowered (prevents flapping). */
  hysteresis: number;
  /** For boolean metrics: severity raised while the value is 1 (e.g. leak). */
  bool_severity: Severity | null;
}

const RANK: Record<Severity, number> = { normal: 0, warning: 1, critical: 2 };
export const maxSeverity = (a: Severity, b: Severity): Severity => (RANK[a] >= RANK[b] ? a : b);
export const severityRank = (s: Severity) => RANK[s];

function highLevel(v: number, warn: number | null, crit: number | null, h: number, prev: Severity): Severity {
  if (crit !== null && v >= crit) return 'critical';
  if (crit !== null && prev === 'critical' && v >= crit - h) return 'critical';
  if (warn !== null && v >= warn) return 'warning';
  if (warn !== null && RANK[prev] >= 1 && v >= warn - h) return 'warning';
  // A critical-only rule held by hysteresis but now below the band.
  return 'normal';
}

function lowLevel(v: number, warn: number | null, crit: number | null, h: number, prev: Severity): Severity {
  if (crit !== null && v <= crit) return 'critical';
  if (crit !== null && prev === 'critical' && v <= crit + h) return 'critical';
  if (warn !== null && v <= warn) return 'warning';
  if (warn !== null && RANK[prev] >= 1 && v <= warn + h) return 'warning';
  return 'normal';
}

/** Evaluate one reading. `prev` is the sensor's current severity (for hysteresis). */
export function evaluateReading(rule: ThresholdRule, value: number, prev: Severity = 'normal', isBoolean = false): Severity {
  if (isBoolean) return value >= 1 && rule.bool_severity ? rule.bool_severity : 'normal';
  const h = Math.max(0, rule.hysteresis || 0);
  return maxSeverity(
    highLevel(value, rule.warn_high, rule.crit_high, h, prev),
    lowLevel(value, rule.warn_low, rule.crit_low, h, prev)
  );
}

export function describeBreach(rule: ThresholdRule, value: number, sev: Severity, unit: string): string {
  const u = unit ? ` ${unit}` : '';
  if (sev === 'normal') return `Value ${value}${u} is within limits`;
  const checks: [number | null, string][] = sev === 'critical'
    ? [[rule.crit_high, '≥ critical high'], [rule.crit_low, '≤ critical low']]
    : [[rule.warn_high, '≥ warning high'], [rule.warn_low, '≤ warning low']];
  for (const [limit, label] of checks) {
    if (limit === null) continue;
    if (label.includes('high') && value >= limit - rule.hysteresis) return `Value ${value}${u} ${label} (${limit}${u})`;
    if (label.includes('low') && value <= limit + rule.hysteresis) return `Value ${value}${u} ${label} (${limit}${u})`;
  }
  return `Value ${value}${u} reached ${sev}`;
}

/** Validate that thresholds are ordered sensibly. Returns an error message or null. */
export function validateRule(r: ThresholdRule): string | null {
  if (r.warn_high !== null && r.crit_high !== null && r.crit_high < r.warn_high) return 'Critical high must be ≥ warning high';
  if (r.warn_low !== null && r.crit_low !== null && r.crit_low > r.warn_low) return 'Critical low must be ≤ warning low';
  if (r.warn_low !== null && r.warn_high !== null && r.warn_low >= r.warn_high) return 'Warning low must be below warning high';
  if (r.hysteresis < 0) return 'Hysteresis cannot be negative';
  return null;
}
