export type Severity = 'normal' | 'warning' | 'critical';
export type Connection = 'never_connected' | 'online' | 'offline';
export type Role = 'owner' | 'admin' | 'viewer';

export interface Org { id: string; name: string; slug: string; settings: Record<string, unknown>; created_at: string }
export interface Membership { org_id: string; user_id: string; role: Role; organizations: Org }
export interface Profile { id: string; full_name: string | null; preferences: Prefs; default_org_id: string | null }
export interface TourState { state: 'active' | 'skipped' | 'done'; done: string[]; at: string }
export interface Prefs { theme?: 'dark' | 'light' | 'system'; palette?: string; /** own accent colour; null: the one of the palette */ accent?: string | null; tour?: TourState; /** pages whose help was opened */ seen?: string[]; lowPower3d?: boolean; notifyCritical?: boolean; notifyWarning?: boolean; notifySound?: boolean }
export interface Site { id: string; org_id: string; name: string; address: string | null; description: string | null; created_at: string }
export interface Room {
  id: string; org_id: string; site_id: string | null; name: string; slug: string; description: string | null;
  width_m: number; depth_m: number; height_m: number; created_at: string;
  /** restricted: only people with permission; missing until the security update is applied */
  access_mode?: 'open' | 'restricted';
  /** Drawn plan (outline, areas, floor); missing until the room_plans migration is applied. */
  plan?: import('./plan').RoomPlan | null;
}
export type ObjectKind = 'rack' | 'server' | 'network' | 'workstation' | 'desk' | 'door' | 'window' | 'cooling' | 'ups' | 'cabinet' | 'pillar' | 'item';
export interface RoomObject {
  id: string; org_id: string; room_id: string; kind: ObjectKind; label: string | null; x: number; y: number; z: number; rotation_y: number;
  width_m: number | null; depth_m: number | null; height_m: number | null; props: Record<string, unknown>;
}
export interface Device {
  id: string; org_id: string; room_id: string | null; name: string; slug: string; description: string | null; hardware: string | null;
  mqtt_username: string; topic_base: string; connection: Connection; health: Severity; last_seen_at: string | null; last_connected_at: string | null;
  firmware_version_id: string | null; offline_after_s: number; placed: boolean; pos_x: number; pos_y: number; pos_z: number; rotation_y: number; created_at: string;
}
export interface Sensor { id: string; org_id: string; device_id: string; metric: string; label: string | null; hardware: string | null; enabled: boolean; last_value: number | null; last_at: string | null; severity: Severity }
export interface AlertRule {
  id?: string; org_id: string; sensor_id: string; enabled: boolean; warn_high: number | null; crit_high: number | null; warn_low: number | null; crit_low: number | null;
  hysteresis: number; bool_severity: Severity | null; max_delta_per_min: number | null; cooldown_s: number; notify: Record<string, unknown>;
}
export interface Incident {
  id: string; org_id: string; device_id: string | null; sensor_id: string | null; room_id: string | null; kind: string; severity: Severity; peak_severity: Severity;
  status: 'open' | 'acknowledged' | 'resolved'; title: string; detail: string | null; first_value: number | null; last_value: number | null; peak_value: number | null;
  occurrences: number; opened_at: string; last_seen_at: string; condition_cleared_at: string | null; acknowledged_at: string | null; acknowledged_by: string | null;
  resolved_at: string | null; resolved_by: string | null; resolution_note: string | null; ai_summary: string | null;
}
export interface DeviceEvent { id: number; org_id: string; device_id: string | null; type: string; severity: 'info' | 'warning' | 'critical'; message: string | null; data: Record<string, unknown>; occurred_at: string }
export interface Telemetry { id: number; org_id: string; device_id: string; sensor_id: string; value: number; recorded_at: string }
export interface FirmwareVersion { id: string; filename: string; size_bytes: number; sha256: string; analysis: import('@echo/shared').FirmwareAnalysis; created_at: string; device_id?: string | null }
export interface MqttTopic { id: string; topic_base: string; active: boolean; created_at: string; retired_at: string | null }
export interface Suggestion { id: string; sensor_id: string; proposed: Partial<AlertRule>; rationale: string | null; status: string; created_at: string }
export interface Analysis { id: string; scope: string; subject_id: string | null; conversation_id: string | null; question: string | null; answer: string; model: string | null; context: any; created_at: string }
export interface Report { id: string; title: string; kind: string; period_start: string; period_end: string; data: any; narrative: string | null; model: string | null; created_at: string; narrativeError?: string | null }
export interface Activity { id: number; action: string; entity_type: string | null; entity_id: string | null; details: any; created_at: string; actor_id: string | null }
