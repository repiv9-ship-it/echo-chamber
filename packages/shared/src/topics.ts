/**
 * MQTT topic contract.
 *
 *   echo/<org-slug>/<room-slug>/<device-slug>/<channel>
 *
 * channel = a sensor metric (temp, humidity, gas, ...) | status | events | telemetry, and from the server: config | cmd
 *
 * There is no leading slash. A leading "/" creates an empty first topic level, which is legal MQTT
 * but error-prone. Slugs are human-readable aliases. Device identity always comes from the
 * authenticated MQTT credentials, never from the topic.
 */
export const TOPIC_ROOT = 'echo';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set(['admin', 'api', 'system', 'sys', 'echo', 'all', 'null', 'undefined']);

export function isValidSlug(s: string): boolean {
  return SLUG_RE.test(s) && !RESERVED_SLUGS.has(s);
}

export function slugify(input: string, fallback = 'item'): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  return s && isValidSlug(s) ? s : fallback;
}

export function topicBase(orgSlug: string, roomSlug: string | null, deviceSlug: string): string {
  for (const s of [orgSlug, deviceSlug]) if (!isValidSlug(s)) throw new Error(`Invalid slug: ${s}`);
  const room = roomSlug && isValidSlug(roomSlug) ? roomSlug : 'unassigned';
  return `${TOPIC_ROOT}/${orgSlug}/${room}/${deviceSlug}`;
}

export interface ParsedTopic { base: string; channel: string }

/** Split a concrete topic into its device base and channel, or null if it doesn't follow the contract. */
export function parseTopic(topic: string): ParsedTopic | null {
  const parts = topic.split('/');
  if (parts.length !== 5 || parts[0] !== TOPIC_ROOT) return null;
  if (parts.some(p => p === '' || p.includes('+') || p.includes('#'))) return null;
  const channel = parts[4];
  if (!/^[a-z0-9_]{1,32}$/.test(channel)) return null;
  return { base: parts.slice(0, 4).join('/'), channel };
}

/** Validate an MQTT topic filter (subscribe) per MQTT 3.1.1 rules. */
export function isValidTopicFilter(filter: string): boolean {
  if (!filter || filter.length > 256) return false;
  const levels = filter.split('/');
  return levels.every((l, i) => {
    if (l.includes('#')) return l === '#' && i === levels.length - 1;
    if (l.includes('+')) return l === '+';
    return true;
  });
}

/** MQTT username for a device: stable, derived from the device UUID, never from the account email. */
export function deviceUsername(deviceId: string): string {
  return `dev_${deviceId.replace(/-/g, '').slice(0, 20)}`;
}
