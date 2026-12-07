# TML Mobilidade hub API: notes for UNIR

The UNIR network (Área Metropolitana do Porto) publishes its open data through the **TML Mobilidade "GO" hub**, the same platform behind Carris Metropolitana in Lisbon. The hub is open source: [`tmlmobilidade/go`](https://github.com/tmlmobilidade/go), routes in `modules/hub/apps/api/src/endpoints/v1/*/routes.ts`, response types in `packages/types/hub`. There is no OpenAPI file; this list comes from that source and from live calls on 2026-12-07.

- **Base URL:** `https://go.tmlmobilidade.pt/hub/api/v1`
- **No auth, no API key.** CORS is `*`.
- **Organization scope:** since 2 Nov 2026 every data route is `/{organizationId}/…`; the old unscoped paths return 404. UNIR is organization **`53JAZ`** ("Transportes Metropolitanos do Porto", short name TMP).
- **Envelope:** `{ data, error, status_code: "200", generated_at: ms|null, timestamp: ms }`. Errors are returned in the same envelope with `error` set, **except 404**. The hub's proxy replaces every 404 with an HTML page, whether the route is unknown or a resource is missing (for example a pattern ID that doesn't exist). So a missing resource cannot be told apart from a removed route, except by context. Encoding `[`, `]` and `:` as `%5B`, `%5D` and `%3A` in a path segment is fine.
- **Cache hints** (from the handlers): agencies 5 min, network 1 h, ETA / vehicles 3 s, alerts 30 s.
- **Rate:** the hub asks clients to wait about 3 s between vehicle position reads (see pt-transit-delays). There is no published limit for the rest; we should cache hard anyway.
- **Times:** epoch milliseconds (UTC). Dates in schedules are `YYYYMMDD` integers; clock times are `HH:MM:SS` strings, Europe/Lisbon.

## UNIR agencies (lots)

`GET /53JAZ/agencies`. Six agencies, all named "Unir":

| agency_id | code | Has network data? |
|---|---|---|
| `KJTOU` | UT1 | yes |
| `1H6XC` | UT2 | yes |
| `OP1VZ` | UT3 | yes |
| `VZAS3` | UT4 | yes |
| `8NDX4` | UT5 | yes |
| `0AMEO` | UT6 | listed, but no lines, stops or vehicles yet |

Each agency has `services: { eta_enabled, positions_enabled, service_alerts_enabled }`. On 2026-12-07 ETA and positions were enabled for all six and alerts for none. `fare_url` is `https://www.unir.pt/tarifarios`; there is no fare data.

## IDs

Different feeds use different ID forms, and the server must translate between them:

| Thing | Form | Example |
|---|---|---|
| Stop (hub) | numeric string | `281263` |
| Stop (legacy / GTFS-RT) | `prg:<mun>:<n>` | `prg:mat:229`, found in `stop.legacy_ids[]` and in vehicle positions' `stop_id` |
| Line | `[agency]<short>` | `[KJTOU]5001` |
| Route | `[agency]ln:<line>:<variant>` | `[KJTOU]ln:5001:0` |
| Pattern (one direction of a route) | `[agency]rt:<line>:<variant>:<dir+1>` | `[KJTOU]rt:5001:0:1` |
| Trip | `[plan][agency]<service>:<line>:<variant>:<dir>:<HHMM>` | `[6SZUY][KJTOU]A-U:5102:0:1:1930` |
| Vehicle | `[agency]<fleet>` in positions, bare `<fleet>` in ETA | `[KJTOU]1-135` / `1-135` |

Line short names (`5001`, …) are unique across all UNIR lots, so a bare line number is enough as user input. Stop names are not: "Igreja" names 51 stops, so stop search must show locality and municipality.

**A pole shared by lots has one hub stop record per lot.** All of them carry the same `prg:` legacy ID, name and coordinates: 845 legacy IDs map to 2 or 3 hub stops, so 12,394 records make 11,469 physical stops. Each hub stop has exactly one `flags[] {agency_id, stop_id}`. The pair **(agency_id, legacy ID) is unique**, but the legacy ID alone is not. The GTFS `stops.txt` also keeps one row per lot.

## Endpoints

✅ = verified live for `53JAZ`. All are `GET`.

### Network (static, cached for 1 h)

| Path | Returns | Notes |
|---|---|---|
| ✅ `/53JAZ/network/stops` | `Stop[]` (12,394 stops, about 8.7 MB) | Full dump, no query params. Fields: `_id, name, short_name, tts_name, latitude, longitude, locality_name, parish_name, municipality_name, district_name, line_ids, route_ids, pattern_ids, legacy_ids, agency_ids, lifecycle_status (active/draft)`. Covers 28 municipalities. |
| ✅ `/53JAZ/network/stops/{stopId}` | `Stop` | Hub ID only. |
| ✅ `/53JAZ/network/lines` | `Line[]` (426 lines, about 365 KB) | `_id, short_name, long_name, color, text_color, agency_id, route_ids, pattern_ids, municipality_names, locality_names, facilities`. `stop_ids` comes back empty. |
| ✅ `/53JAZ/network/lines/{lineId}` | `Line` | Needs `[KJTOU]5001`, URL-encoded. |
| ✅ `/53JAZ/network/routes` | `Route[]` (602) | Same shape as a line, plus `line_id`. |
| ✅ `/53JAZ/network/routes/{routeId}` | `Route` | |
| ✅ `/53JAZ/network/patterns/{patternId}` | `Pattern[]`, usually 1, one per version | **This is where the timetables are.** `headsign, direction_id, path[] {stop_id, stop_sequence, distance, allow_pickup, allow_drop_off}, shape_polyline, valid_on[] (YYYYMMDD), trips[] {trip_ids[], service_ids[], valid_on[], schedule[] {stop_id, stop_sequence, arrival_time, arrival_time_24h}}`. Each trip group shares one timetable across several service days. There are 1,101 patterns in all. `valid_on` arrays are not sorted. |
| `/53JAZ/network/shapes/{shapeId}` | `{encoded_polyline, extension}` | Slow, because it scans patterns on the server. Use `pattern.shape_polyline` instead. |

### Realtime

| Path | Returns | Notes |
|---|---|---|
| ✅ `/53JAZ/eta/by-stop/{stopId}` | `Eta[]` `{trip_id, vehicle_id, stop_id, stop_name, stop_sequence, eta_seconds, eta_at}` | Hub stop ID only (a legacy `prg:` ID returns `[]`). **Only trips that already have a vehicle**, so it lists no departures that are only scheduled. `eta_seconds` can be negative (just passed). |
| ✅ `/53JAZ/eta/by-trip/{tripId}` | `Eta[]` for the remaining stops of one trip | |
| ✅ `/53JAZ/eta` | every ETA (about 7.7k rows, 1.3 MB) | |
| `/53JAZ/eta/gtfs`, `/gtfs.pb` | GTFS-RT TripUpdates (JSON / protobuf) | |
| ✅ `/53JAZ/vehicles/positions` | `VehiclePosition[]` (about 300 live) | `vehicle_id, agency_id, latitude, longitude, bearing, speed, route_short_name, route_id, pattern_id, trip_id, direction_id, stop_id (legacy prg: form), shape_id, created_at, received_at, operational_date`. `current_status` and `license_plate` are null. Fixes are up to about 75 s old. |
| `/53JAZ/vehicles/positions/gtfs`, `/gtfs.pb` | GTFS-RT VehiclePositions | What pt-transit-delays reads. |
| ✅ `/53JAZ/vehicles/metadata` | `[]` | Empty for UNIR, so there is no fleet info (accessibility, model). |

### Alerts

| Path | Notes |
|---|---|
| ✅ `/53JAZ/alerts` | JSON. Returns `[]` for UNIR today (`service_alerts_enabled: false` on every lot). |
| `/53JAZ/alerts/gtfs`, `/gtfs.pb`, `/53JAZ/alerts.rss` | Other formats of the same feed. |

### Plans / GTFS

| Path | Notes |
|---|---|
| ✅ `/53JAZ/plans` | Approved plans per lot with `active_from/until`, `is_active`, and pre-signed (expiring) GTFS URLs. |
| ✅ `/53JAZ/plans/gtfs` | Merged GTFS zip (12.7 MB zipped, 80 MB unzipped; no `calendar.txt`, only `calendar_dates`). A fallback if the pattern API is not enough. |

### Global (not organization-scoped)

| Path | Notes |
|---|---|
| ✅ `/organizations` | Lists orgs and their agency IDs. |
| ✅ `/motis/geocode?text=&numResults=&type=` | OSM geocoder (MOTIS). **Works for Porto**, e.g. "Matosinhos Sul" resolves. Useful to turn a place or address into coordinates. |
| ⚠️ `/motis/plan?fromPlace=lat,lon&toPlace=lat,lon&time=ISO&arriveBy=&maxItineraries=` | Journey planner. **Lisbon only**: Porto trips return 0 itineraries (verified), so we cannot use it for UNIR. |
| `/metrics/*`, `/debug/time` | Not useful to us. |
| `POST /feedback` | Out of scope. |

## Implications for the MCP

1. **Static data**: load stops and lines once, cache them for about 1 h, and search in memory (accent-insensitive). Fetch patterns lazily per ID and cache them for about 1 h.
2. **A full departure board** merges two sources: scheduled departures from the patterns serving the stop (`stop.pattern_ids`, filtered by `trip.valid_on` containing the date), and live ETAs from `eta/by-stop`, joined on `trip_id`. ETA alone misses every bus that is not on the road yet.
3. **Delay** = `eta_at` minus the scheduled time for the same `trip_id` and `stop_sequence`.
4. **Vehicle positions** give a legacy stop ID and an `agency_id`. Map the pair (agency, legacy ID) to a hub stop: it is unique. The legacy ID alone is not.
5. **Trip planning** has to be ours, because MOTIS has no Porto timetables. Direct trips come from patterns that serve both stops in order; transfers come later.
