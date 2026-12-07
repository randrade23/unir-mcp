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
- **stop**: a hub stop ID (`281263`), a legacy ID (`prg:mat:229`), or a name. An ambiguous name returns `409 STOP_AMBIGUOUS` with candidates (name, locality, municipality, lines), as cp-mcp does for stations.
- **line**: the line number (`5001`). Line numbers are unique across the lots.
- **date**: `YYYY-MM-DD`, `today` or `tomorrow` (Portugal time). **after**: `HH:mm`.

| # | Tool | What it answers | Hub sources | Phase |
|---|---|---|---|---|
| 1 | `find_stops` | "Which stop is X?", "Stops near me / near this place". Fuzzy name search, optionally filtered by `municipality`, **or** a `near` search (lat/lon, or a place name geocoded through MOTIS) within a radius. Returns ID, name, locality, municipality, distance and the lines serving each stop. | stops, motis/geocode | 1 |
| 2 | `find_lines` | "Which buses go to Póvoa?", "What is line 5001?" Searches by number or by text in the long name, localities or municipalities. Returns number, name, lot (UT1–UT5), colour and municipalities. | lines | 1 |
| 3 | `get_line` | The line's directions (headsign) and the ordered stops for each one, with the dates it runs. | lines, patterns, stops | 1 |
| 4 | `get_departures` | **The main tool.** Next buses at a stop: line, headsign, scheduled time, live ETA and delay when a vehicle is assigned, and the vehicle ID. Scheduled and live rows are merged and labelled `realtime` or `scheduled`. Filters: `line`, `date`, `after`, `limit`. A future date gives the timetable only. | stop → patterns (+ `valid_on`), eta/by-stop | 2 |
| 5 | `get_line_schedule` | The timetable of a line for a date and direction, as departure times at the first stop or at a given `stop`. Answers "When does the 5001 leave Matosinhos on Saturday?" | patterns | 2 |
| 6 | `get_trip` | Where one specific bus is: every stop of the trip with scheduled time, live ETA, delay, whether it has passed, and the vehicle's last position. Takes a `tripId` from `get_departures` or `get_vehicles`. | eta/by-trip, patterns, vehicles/positions | 3 |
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
GET /stops/:stop/departures?date=&after=&line=&limit=
GET /lines?query=&municipality=&limit=
GET /lines/:line
GET /lines/:line/schedule?date=&direction=&stop=
GET /trips/:tripId
GET /vehicles?line=&vehicleId=
GET /plan?from=&to=&date=&after=&maxWalk=
GET /alerts?line=&stop=
```

Errors use the same shape as in cp-mcp: `{error:{code,message,details}}`.

## Phases

- [x] **0. Research and scaffold.** Endpoints mapped and verified live. Operations agreed. Private GitHub repo.
- [ ] **1. Static network.** Hub client with envelope and error handling, caches, accent-insensitive search, stop/line resolvers, and the `find_stops`, `find_lines` and `get_line` tools. Fixtures and tests.
- [ ] **2. Departures.** Expand patterns to trips for a date (handling `valid_on` and times past 24:00), merge them with ETAs, and compute delay. Tools: `get_departures`, `get_line_schedule`.
- [ ] **3. Live tracking.** Tools: `get_trip` and `get_vehicles`, with the legacy-to-hub stop index.
- [ ] **4. Trip planning v1.** Direct-only `plan_trip`, geocoding for places, and `get_alerts`.
- [ ] **5. Later.** 1-transfer planning, possibly with Metro do Porto/CP links (cp-mcp). Health and readiness checks. Packaging (`npx`).

## Open questions
- `arrival_time` vs `arrival_time_24h`: check how trips after midnight are encoded and which operational date they belong to.
- When a pattern has several versions, check how `version_id` and `valid_on` select the right one for a date.
- ETA lists about 425 vehicles but positions list about 300. Find out which vehicles have no position fix.
- UT6 (`0AMEO`) has no data yet. Pick it up automatically once it publishes (filter by organization, not a fixed agency list).
