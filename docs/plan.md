# unir-mcp: plan

This is a rolling plan. Update it as phases land or the plan changes. The hub endpoints we rely on are in [`tml-hub-api.md`](tml-hub-api.md).

## Shape

Same layout as `cp-mcp`:

```
agent ──MCP/stdio──▶ packages/mcp ──HTTP──▶ packages/api ──HTTPS──▶ TML hub (go.tmlmobilidade.pt, org 53JAZ)
                     (thin tool layer)      (Hono REST: hub client, caches,
                                             indexes, merging rules)
```

- `packages/api` holds all the logic: hub client, in-memory caches (stops and lines 1 h, patterns 1 h per ID, ETA and positions about 3 s), search indexes, and the merge of schedule with realtime data.
- `packages/mcp`: each tool makes one HTTP call to the API.
- Stack: Node 22, pnpm workspace, TypeScript, Hono, zod, vitest with recorded hub fixtures.

## Operations (MCP tools)

All tools are read-only. UNIR has no ticketing API (tickets are Andante or bought on board), so there is nothing to book or buy.

Common inputs:
- **stop**: always an ID, never a name. Names are only searched in `find_stops`, which returns IDs. See [Identity rules](#identity-rules).
- **line**: the line number (`5001`), or the hub line ID (`[KJTOU]5001`). Exact match only.
- **date**: `YYYY-MM-DD`, `today` or `tomorrow` (Portugal time). **after**: `HH:mm`.

## Identity rules

Every mapping is an exact lookup in an index built from hub data. There is no fuzzy matching or nearest-point guessing outside `find_stops` and `find_lines`, and if an input matches nothing or matches twice, the call fails.

- **A stop is a physical pole, identified by its `prg:` code** (`prg:mai:552`). The hub keeps **one stop record per lot** at a shared pole: "Maia (Igreja)" is `106736` for UT1 and `146334` for UT2, with the same name, coordinates and code. There are 845 such poles (12,394 hub records make 11,469 poles). Sibling records never disagree on name, coordinates or place (checked 2026-12-07). The GTFS keeps them apart as well.
  - Accepted input: `prg:xxx:n`, or a hub ID (`\d+`). A hub ID resolves to its pole, so results always cover every lot at that pole.
  - Hub ID → pole: each hub stop has exactly one `flags[] {agency_id, stop_id}`, so this is a function.
  - Pole → hub IDs: one per lot. Used to call `eta/by-stop` for every hub ID and merge the results.
  - **(agency_id, legacy ID) → hub ID** is unique (0 collisions). Vehicle positions carry both, so a position's `stop_id` maps exactly. A legacy ID alone does **not** map (845 are shared).
  - If an index key collides on load (it should not), the key is dropped and logged. It is never resolved by order.
- **Lines**: `short_name` is unique across lots (426 of 426), so a line is identified by its number.
- **Timetable source**: each lot's active plan GTFS, not the pattern API or the merged GTFS (both are wrong for UT3; see [tml-hub-api.md](tml-hub-api.md#timetables-checked-2026-12-07)). IDs are qualified exactly as the hub does. If two active plans of one lot overlap, the overlapping dates are dropped and logged; neither plan is chosen.
- **Trip on a date**: one GTFS trip ID has one service, and it runs on a date if `calendar.txt` plus `calendar_dates.txt`, clipped to the plan's active range, say so.
- **ETA to scheduled call**: match on (trip ID, stop sequence), and only if the ETA's hub stop and the call's stop are the same pole. A run of 3 or more consecutive identical ETAs in a trip is discarded, as is a duplicated key. Live ETAs that match nothing are listed separately (`unmatchedRealtime`) and never merged.
- **Times after midnight**: `24:xx`/`25:xx` belong to the service date. A board for day D includes D−1's calls that fall after midnight.
- **Departures vs arrivals**: a call at a trip's last stop is not a departure. It is counted in `arrivalsOnly`.
- **Sorting** is always total, with an ID as the last tie-break, so the same data gives the same output.

| # | Tool | What it answers | Hub sources | Phase |
|---|---|---|---|---|
| 1 | `find_stops` | "Which stop is X?", "Stops near me / near this place". Fuzzy name search, optionally filtered by `municipality`, **or** a `near` search (lat/lon, or a place name geocoded through MOTIS) within a radius. Returns ID, name, locality, municipality, distance and the lines serving each stop. | stops, motis/geocode | 1 |
| 2 | `find_lines` | "Which buses go to Póvoa?", "What is line 5001?" Searches by number or by text in the long name, localities or municipalities. Returns number, name, lot (UT1–UT5), colour and municipalities. | lines | 1 |
| 3 | `get_line` | The line's directions (headsign) and the ordered stops for each one, with the dates it runs. | lines, stops, per-lot plan GTFS | 1 |
| 4 | `get_departures` | **The main tool.** Next buses at a stop: line, headsign, scheduled time, live ETA and delay when a vehicle is assigned, and the vehicle ID. Scheduled and live rows are merged and labelled `realtime` or `scheduled`. Filters: `line`, `date`, `after`, `limit`. A future date gives the timetable only. | per-lot plan GTFS, `/eta` | 2 |
| 5 | `get_line_schedule` | The timetable of a line for a date and direction, as departure times at the first stop or at a given `stop`. Answers "When does the 5001 leave Matosinhos on Saturday?" | per-lot plan GTFS | 2 |
| 6 | `get_trip` | Where one specific bus is: every stop of the trip with scheduled time, live ETA, delay, whether it has passed, and the vehicle's last position. Takes a `tripId` from `get_departures` or `get_vehicles`. | per-lot plan GTFS, `/eta`, vehicles/positions | 3 |
| 7 | `get_vehicles` | Live buses, by `line` or by `vehicleId`: position, bearing, speed, direction or headsign, the nearest or current stop (mapped from the legacy ID), how old the fix is, and the trip ID. | vehicles/positions, stops | 3 |
| 8 | `plan_trip` | A to B with UNIR buses only. Origin and destination can be stops, coordinates or places. v1 lists **direct** options: patterns that serve a stop near A and then a stop near B, with the next departures, arrival time and walking distance. 1-transfer options come in phase 5. | stops, patterns, motis/geocode, eta | 4 |
| 9 | `get_alerts` | Service alerts, optionally filtered by line or stop. Returns `[]` today, because no UNIR lot publishes alerts yet, but it costs little and will work once they do. | alerts | 4 |

### Not doing (for now)
- Fares and tickets: the hub has no fare data, only a link.
- Vehicle metadata: the hub returns an empty list for UNIR.
- MOTIS `plan`: it has no Porto timetables.
- Feedback POST, metrics, GTFS-RT protobuf.
- The full GTFS zip: a fallback only, if the pattern API turns out not to be enough.

## REST API (draft)

```
GET /stops?query=&municipality=&near=lat,lon|place&radius=&limit=
GET /stops/:stop
GET /stops/:stop/departures?date=&after=&line=&limit=      (phase 2)
GET /lines?query=&municipality=&limit=
GET /lines/:line
GET /lines/:line/schedule?date=&direction=&stop=          (phase 2)
GET /trips/:tripId
GET /vehicles?line=&vehicleId=
GET /plan?from=&to=&date=&after=&maxWalk=
GET /alerts?line=&stop=
```

Errors use the same shape as in cp-mcp: `{error:{code,message,details}}`.

## Phases

- [x] **0. Research and scaffold.** Endpoints mapped and verified live. Operations agreed. Private GitHub repo.
- [x] **1. Static network.** Hub client with envelope and error handling, caches, accent-insensitive search, stop/line resolvers, and the `find_stops`, `find_lines` and `get_line` tools. Fixtures and tests.
- [x] **2. Departures.** Expand patterns to trips for a date (handling `valid_on` and times past 24:00), merge them with ETAs, and compute delay. Tools: `get_departures`, `get_line_schedule`. Also add the directions served (line + headsign) to each `find_stops` result: poles across the street from each other share a name and lines, and only direction tells them apart (e.g. Maia "Igreja" `prg:mai:253` / `prg:mai:533`).
- [ ] **3. Live tracking.** Tools: `get_trip` and `get_vehicles`, with the legacy-to-hub stop index.
- [ ] **4. Trip planning v1.** Direct-only `plan_trip`, geocoding for places, and `get_alerts`.
- [ ] **5. Later.** 1-transfer planning. Health and readiness checks. Packaging (`npx`).

UNIR plus CP: an agent with both MCPs can combine them itself. To help, stops and lines include coordinates and municipality, which can be matched against CP stations. Neither MCP calls the other.

## Open questions
- Big delays (40–65 min) on some trips: real traffic, or vehicles logged on the wrong trip? We show what the hub reports.
- ETA lists about 425 vehicles but positions list about 300. Find out which vehicles have no position fix.
- UT6 (`0AMEO`) has no data yet. Pick it up automatically once it publishes (filter by organization, not a fixed agency list).
