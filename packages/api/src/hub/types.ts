/**
 * Raw shapes returned by the TML Mobilidade hub (go.tmlmobilidade.pt/hub/api/v1).
 * Only the fields we use are typed. See docs/tml-hub-api.md.
 */

export interface HubEnvelope<T> {
  data: T;
  error: unknown;
  status_code: string;
  generated_at: number | null;
  timestamp: number;
}

export interface HubAgency {
  _id: string;
  code: string; // "UT1"
  name: string;
  timezone: string;
  fare_url?: string;
  website_url?: string;
  services?: { eta_enabled?: boolean; positions_enabled?: boolean; service_alerts_enabled?: boolean };
}

export interface HubStopFlag {
  agency_id: string;
  stop_id: string; // legacy "prg:mat:229"
}

export interface HubStop {
  _id: string; // "281263"
  name: string;
  short_name?: string;
  tts_name?: string;
  latitude: number;
  longitude: number;
  agency_ids: string[];
  flags: HubStopFlag[];
  legacy_ids: string[];
  line_ids: string[];
  route_ids: string[];
  pattern_ids: string[];
  lifecycle_status: string; // "active" | "draft" | …
  locality_name?: string | null;
  parish_name?: string | null;
  municipality_name?: string | null;
  district_name?: string | null;
}

export interface HubLine {
  _id: string; // "[KJTOU]5001"
  agency_id: string;
  short_name: string; // "5001"
  long_name: string;
  color?: string;
  text_color?: string;
  facilities?: string[];
  municipality_names: string[];
  locality_names: string[];
  pattern_ids: string[];
  route_ids: string[];
}

export interface HubPatternPathStop {
  stop_id: string; // hub stop id
  stop_sequence: number;
  distance: number; // metres from the first stop
  allow_pickup: boolean;
  allow_drop_off: boolean;
}

export interface HubScheduleStop {
  stop_id: string;
  stop_sequence: number;
  arrival_time: string; // "HH:MM:SS", may exceed 24:00 (belongs to the service date)
  arrival_time_24h: string;
}

export interface HubPatternTrip {
  trip_ids: string[];
  service_ids: string[];
  valid_on: number[]; // YYYYMMDD, unsorted
  schedule: HubScheduleStop[];
  version_id?: string;
}

export interface HubPattern {
  _id: string; // "[KJTOU]rt:5001:0:1"
  agency_id: string;
  line_id: string;
  route_id: string;
  short_name: string;
  direction_id: string; // "0" | "1"
  headsign: string;
  color?: string;
  text_color?: string;
  path: HubPatternPathStop[];
  shape_id?: string;
  shape_polyline?: string;
  valid_on: number[];
  trips: HubPatternTrip[];
  version_id: string;
}

export interface HubPlan {
  _id: string; // plan id, e.g. "G1TJK"
  agency_id: string;
  agency_code: string; // "UT3"
  active_from: number; // YYYYMMDD
  active_until: number;
  is_active: boolean;
  hash: string;
  /** Pre-signed; expires. */
  operation_gtfs_normalized_url: string;
}

export interface HubEta {
  trip_id: string;
  vehicle_id: string; // fleet number without the agency prefix, e.g. "1-135"
  stop_id: string; // hub stop id
  stop_name: string;
  stop_sequence: number;
  eta_seconds: number; // relative to when the hub computed it; negative = just passed
  eta_at: number; // epoch ms
}

export interface HubGeocodeResult {
  id?: string;
  name: string;
  lat: number;
  lon: number;
  type?: string;
  category?: string;
  areas?: { name: string; adminLevel: number; default?: boolean }[];
}
