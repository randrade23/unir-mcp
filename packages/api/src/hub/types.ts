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

export interface HubVehiclePosition {
  vehicle_id: string; // agency-prefixed, e.g. "[KJTOU]1-205"
  agency_id: string;
  trip_id: string | null; // qualified, e.g. "[6SZUY][KJTOU]A-U:5001:0:1:0755"
  pattern_id: string | null;
  route_id: string | null;
  route_short_name: string | null;
  direction_id: string | null;
  /**
   * Legacy pole code ("prg:mat:229"). current_status is always null, but this is NOT the stop the bus is heading to:
   * live, it was 1 stop behind the next stop with an ETA in 35/68 samples and 2 behind in 27 (2026-12-07).
   */
  stop_id: string | null;
  latitude: number;
  longitude: number;
  bearing: number | null;
  /** km/h in this JSON feed (0–105 observed), unlike GTFS-RT's m/s. Null when unknown. */
  speed: number | null;
  current_status: string | null;
  operational_date: number; // YYYYMMDD service date
  created_at: number; // epoch ms of the fix
  received_at: number;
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

/** `/{org}/alerts`. Shape taken from Carris Metropolitana's feed: UNIR publishes none yet. */
export interface HubAlert {
  _id: string;
  agency_id: string;
  title: string;
  description: string;
  cause: string; // GTFS-RT cause, e.g. "CONSTRUCTION"
  effect: string; // GTFS-RT effect, e.g. "DETOUR"
  active_period_start_date: number; // epoch ms
  active_period_end_date: number | null; // epoch ms
  info_url: string | null;
  image_url: string | null;
  municipality_ids: string[];
  /** lines: parent = hub line id. stops: parent = hub stop id, children = hub line ids. agency: parent = agency id. */
  reference_type: "lines" | "stops" | "agency";
  references: { parent_id: string; child_ids: string[] }[];
}
