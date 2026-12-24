/**
 * Sensor registry: the single list of measurement types the platform understands.
 * Add a sensor type here, and the parser, ingest pipeline, UI and firmware generator all pick it up.
 *
 * `calibrated: false` means the value is a raw reading (e.g. ADC counts or % of ADC range) and must never
 * be presented as a physical unit like ppm.
 */
export type ValueKind = 'number' | 'boolean';

export interface SensorType {
  /** Metric key: last MQTT topic level and `sensors.metric` column. [a-z0-9_]+ */
  metric: string;
  label: string;
  unit: string;
  kind: ValueKind;
  calibrated: boolean;
  decimals: number;
  /** Physically plausible range; readings outside are rejected as invalid. */
  range?: [number, number];
  /** Hardware commonly providing this metric (for display / firmware analysis). */
  hardware: string[];
  /** Labels for boolean values [false, true]. */
  boolLabels?: [string, string];
  /** Alternative payload keys seen in firmware JSON bundles. */
  aliases: string[];
  description: string;
}

export const SENSOR_TYPES: readonly SensorType[] = [
  {
    metric: 'temp', label: 'Temperature', unit: '°C', kind: 'number', calibrated: true, decimals: 1,
    range: [-55, 125], hardware: ['DHT22', 'DS18B20'], aliases: ['temperature', 't', 'ambT', 'equipT'],
    description: 'Air or surface temperature.'
  },
  {
    metric: 'humidity', label: 'Relative humidity', unit: '%', kind: 'number', calibrated: true, decimals: 1,
    range: [0, 100], hardware: ['DHT22'], aliases: ['hum', 'rh', 'h'],
    description: 'Relative humidity.'
  },
  {
    metric: 'gas', label: 'Gas / smoke (raw)', unit: '% ADC', kind: 'number', calibrated: false, decimals: 0,
    range: [0, 100], hardware: ['MQ-2', 'MQ-135'], aliases: ['gasRaw', 'smoke', 'smokeRaw', 'mq2'],
    description: 'Uncalibrated MQ-series reading as a percentage of ADC range. This is not a ppm value.'
  },
  {
    metric: 'leak', label: 'Water leak', unit: '', kind: 'boolean', calibrated: true, decimals: 0,
    hardware: ['Leak probe'], aliases: ['leakRaw', 'water'], boolLabels: ['Dry', 'Leak'],
    description: 'Water presence detected by a leak probe.'
  },
  {
    metric: 'current', label: 'Current', unit: 'A', kind: 'number', calibrated: true, decimals: 2,
    range: [0, 200], hardware: ['SCT-013', 'ACS712'], aliases: ['currentA', 'amps'],
    description: 'Current draw. Only meaningful when the device applies a calibrated conversion.'
  },
  {
    metric: 'vibration', label: 'Vibration', unit: 'g', kind: 'number', calibrated: true, decimals: 3,
    range: [0, 16], hardware: ['MPU6050'], aliases: ['vibG', 'vib'],
    description: 'Deviation of acceleration magnitude from 1 g.'
  },
  {
    metric: 'motion', label: 'Motion', unit: '', kind: 'boolean', calibrated: true, decimals: 0,
    hardware: ['PIR'], aliases: ['pir'], boolLabels: ['Clear', 'Motion'],
    description: 'Presence detected by a PIR sensor (no identity).'
  },
  {
    metric: 'door', label: 'Door', unit: '', kind: 'boolean', calibrated: true, decimals: 0,
    hardware: ['Reed switch'], aliases: ['doorOpen'], boolLabels: ['Closed', 'Open'],
    description: 'Door contact state; true means open.'
  }
] as const;

const BY_METRIC = new Map(SENSOR_TYPES.map(s => [s.metric, s]));
const BY_ALIAS = new Map<string, SensorType>();
for (const s of SENSOR_TYPES) {
  BY_ALIAS.set(s.metric.toLowerCase(), s);
  for (const a of s.aliases) BY_ALIAS.set(a.toLowerCase(), s);
}

export function sensorType(metric: string): SensorType | undefined {
  return BY_METRIC.get(metric);
}

/** Resolve a metric from a key used by firmware (`hum`, `temperature`, ...). */
export function resolveMetric(key: string): SensorType | undefined {
  return BY_ALIAS.get(key.toLowerCase());
}

/** Device-level topics that are not sensor metrics. */
export const RESERVED_CHANNELS = ['status', 'events', 'config', 'cmd', 'telemetry'] as const;

export function formatValue(metric: string, value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const t = sensorType(metric);
  if (!t) return String(value);
  if (t.kind === 'boolean') return (t.boolLabels ?? ['Off', 'On'])[value ? 1 : 0];
  return `${value.toFixed(t.decimals)}${t.unit ? ` ${t.unit}` : ''}`;
}
