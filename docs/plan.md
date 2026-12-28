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
- Stack: Node 22, pnpm workspace, TypeScript, Hono, zod, vitest on a made-up network in the hub's format (no hub data is kept in the repo).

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
  - **(agency_id, legacy ID) → hub ID** is unique (0 collisions). A legacy ID alone does **not** map to a hub record (845 are shared).
  - **Vehicle position → stop**: a position's `stop_id` is the legacy ID, which is the pole code, so the pole is an exact key lookup. Its hub record comes from (`agency_id`, legacy ID) and is `null` when that lot has no record at the pole (live 2026-12-07: 193 of 195 positions had one; UT3 reported `prg:mai:4`, which only another lot's record has, and `prg:vcd:954`, unknown to the hub). Unknown poles are counted (`unknownStops`), never matched to a nearby stop. The reported stop **trails** the bus (see below), so it is shown as `reportedStop`, never as the next stop.
  - If an index key collides on load (it should not), the key is dropped and logged. It is never resolved by order.
- **Lines**: `short_name` is unique across lots (426 of 426), so a line is identified by its number. `get_vehicles` also accepts a number missing from the hub's line list if the timetable has it and exactly one agency runs it (UT3's 3535 had buses on the road on 2026-12-07 but no line record).
- **Timetable source**: each lot's active plan GTFS, not the pattern API or the merged GTFS (both are wrong for UT3; see [tml-hub-api.md](tml-hub-api.md#timetables-checked-2026-12-07)). IDs are qualified exactly as the hub does. If two active plans of one lot overlap, the overlapping dates are dropped and logged; neither plan is chosen.
- **Trip on a date**: one GTFS trip ID has one service, and it runs on a date if `calendar.txt` plus `calendar_dates.txt`, clipped to the plan's active range, say so.
- **ETA to scheduled call**: match on (trip ID, stop sequence), and only if the ETA's hub stop and the call's stop are the same pole. A run of 3 or more consecutive identical ETAs in a trip is discarded, as is a duplicated key. Live ETAs that match nothing are listed separately (`unmatchedRealtime`) and never merged.
- **Times after midnight**: `24:xx`/`25:xx` belong to the service date. A board for day D includes D−1's calls that fall after midnight.
- **Vehicle IDs**: positions use `[agency]fleet` (`[KJTOU]1-205`); ETAs give the bare fleet number. The ETA vehicle is qualified with the agency in the ETA's trip ID (the position prefix equalled `agency_id`, and the trip's agency, for 195 of 195 positions). Fleet numbers repeat across lots, so a bare `vehicleId` that matches several lots is refused (`VEHICLE_AMBIGUOUS`).
- **Vehicles on a trip**: the positions whose `trip_id` is the trip and whose `operational_date` is the service date. Several can report one trip (2 trips on 2026-12-07); all are listed. The vehicle the ETAs assign (`assignedVehicleId`) is often still finishing its previous trip: only 189 of 274 ETA-assigned vehicles with a position were on that trip, so `assignedVehicleCurrentTripId` says where it is.
- **Trip status**: from the ETAs only. The next stop is the lowest sequence with a reliable same-pole ETA at or after now; lower sequences are `passed`, higher ones `upcoming`. Without such an ETA, every status is `null` (`statusSource: "none"`). The position's `stop_id` is not used: against the ETA next stop it was 1 behind in 35 of 68 samples, 2 behind in 27, and sometimes far ahead.
- **Trip service date**: the given date (default today) if the trip runs then. Otherwise the day before, only if the trip ran then and its last time is 24:00 or later. Otherwise 404 `TRIP_NOT_RUNNING` with the next date it runs. Live data is used only when the service date is today, or yesterday with the trip still running past midnight.
- **Departures vs arrivals**: a call at a trip's last stop is not a departure. It is counted in `arrivalsOnly`.
- **Sorting** is always total, with an ID as the last tie-break, so the same data gives the same output.
- **Alerts**: a hub line ID maps to a line number through the line index, a hub stop ID to its pole, an agency ID to its lot. IDs not in the UNIR network are listed in `unresolved`, never matched loosely. A stop alert naming no line applies to every line at that pole.

## Trip planning

RAPTOR (Delling, Pajor, Werneck, 2012): round k finds the earliest arrival with at most k buses, so one search gives the Pareto set of (arrival, buses).

- **Network for date D**: every trip running on D−1, D or D+1, with times as epoch seconds. Trips with an identical stop sequence form a route, split where a trip would overtake another (so the first catchable trip is a binary search). Stops are poles; stops, routes and trips are indexed in ID order.
- **Changes**: at the same pole, or one walk to a pole within 400 m (straight line). At least 2 min plus the walk. A change never waits more than 90 min (otherwise a late bus plus the first bus next morning would count as a journey).
- **Walking**: 1.2 m/s over 1.3 × the straight line. Origin/destination: a stop ID gives that pole plus its 400 m neighbours; `lat,lon` gives the poles within `maxWalk` (default 800 m). A stop name stands for every pole of that name in one place (chained within 250 m); a name used far apart is `STOP_AMBIGUOUS`. No other place names: there is no place search. Same stop at both ends is a 400. When the ends are within `maxWalk`, walking all the way is also offered.
- **Options**: search from `after`, then from one minute after the earliest departure found, up to 10 searches and 4 h of departures. Drop any option that another beats or equals on leave (later), arrival (earlier) and buses (fewer); among identical ones keep the first by leg signature. Boarding straight from the origin, a trip is boarded at the origin stop that leaves latest (bus time − walk), not at the first one the scan reaches.
- **Backups**: for the gap before each option (from just after the previous one, or `after`), RAPTOR with a latest departure and the options' first trips banned, so nothing rides an option's bus. Each search finds the best journeys leaving in the gap; the gap is split at their departures and searched again, so an earlier, slower bus is not lost behind a better one (at most 40 searches). Kept: per first trip, its Pareto-best ways on; and only those no option other than the one backed up beats on leave, arrival and buses. Sorted by leave, at most `limit`.
- **Live times in the search**: used when the search starts no earlier than 10 min before now; it then starts at now (nobody leaves in the past). Per query, a copy of the network gets live times for every trip with reliable ETAs (same rules as departures: (trip, sequence), same pole, plateaus dropped):
  - the ETA goes to the trip's instance (D−1, D or D+1) whose scheduled time there is nearest; instances are 24 h apart;
  - positions before the first ETA are passed: set before now, so nobody boards there;
  - a position between ETAs without one keeps the last known delay; times never decrease along a trip;
  - trips without ETAs (not yet on the road) keep the timetable; a delay on a bus's current trip is not carried to its next one;
  - routes whose trips now overtake each other are split again, so the search stays exact.
  Bus legs show scheduled times plus estimates; itinerary leave/arrive are the estimates. `realtime: {applied, liveTrips}` says whether this happened. About 150–400 live trips; no measurable cost per query.

| # | Tool | What it answers | Hub sources | Phase |
|---|---|---|---|---|
| 1 | `find_stops` | "Which stop is X?", "Stops near me / near this point". Fuzzy name search, optionally filtered by `municipality`, **or** a `near` search (lat/lon, a stop id or an exact stop name) within a radius. Returns ID, name, locality, municipality, distance and the lines serving each stop. | stops | 1 |
| 2 | `find_lines` | "Which buses go to Póvoa?", "What is line 5001?" Searches by number or by text in the long name, localities or municipalities. Returns number, name, lot (UT1–UT5), colour and municipalities. | lines | 1 |
| 3 | `get_line` | The line's directions (headsign) and the ordered stops for each one, with the dates it runs. | lines, stops, per-lot plan GTFS | 1 |
| 4 | `get_departures` | **The main tool.** Next buses at a stop: line, headsign, scheduled time, live ETA and delay when a vehicle is assigned, and the vehicle ID. Scheduled and live rows are merged and labelled `realtime` or `scheduled`. Filters: `line`, `date`, `after`, `limit`. A future date gives the timetable only. | per-lot plan GTFS, `/eta` | 2 |
| 5 | `get_line_schedule` | The timetable of a line for a date and direction, as departure times at the first stop or at a given `stop`. Answers "When does the 5001 leave Matosinhos on Saturday?" | per-lot plan GTFS | 2 |
| 6 | `get_trip` | Where one specific bus is: every stop of the trip with scheduled time, live ETA, delay, status (passed / next / upcoming) and the last position of the buses on it. Takes a `tripId` from `get_departures` or `get_vehicles`. | per-lot plan GTFS, `/eta`, vehicles/positions | 3 |
| 7 | `get_vehicles` | Live buses, by `line` or by `vehicleId`: position, bearing, speed, direction or headsign, the stop it last reported (mapped exactly from the legacy ID), its next stop with ETA and delay, how old the fix is, and the trip ID. | vehicles/positions, stops | 3 |
| 8 | `plan_trip` | A to B with UNIR buses only, **changing buses** where needed (up to `maxTransfers`, default 2), across lots. Origin and destination can be stops (id or exact name) or coordinates. Returns the Pareto-best options (leave later, arrive earlier, fewer buses) with walk and bus legs. Buses on the road are routed at their live times. See [Trip planning](#trip-planning). | per-lot plan GTFS, stops, eta | 4 |
| 9 | `get_alerts` | Service alerts, optionally filtered by line or stop, mapped to line numbers and poles. Returns `[]` today, because no UNIR lot publishes alerts yet; the mapping follows the schema of Carris Metropolitana's feed on the same hub. | alerts | 4 |

### Not doing (for now)
- Fares and tickets: the hub has no fare data, only a link.
- Vehicle metadata: the hub returns an empty list for UNIR.
- MOTIS `plan`: it has no Porto timetables. Our own planner (above) replaces it.
- Feedback POST, metrics, GTFS-RT protobuf.
- The full GTFS zip: a fallback only, if the pattern API turns out not to be enough.

## REST API (draft)

```
GET /stops?query=&municipality=&near=lat,lon|stop&radius=&limit=
GET /stops/:stop
GET /stops/:stop/departures?date=&after=&line=&limit=      (phase 2)
GET /lines?query=&municipality=&limit=
GET /lines/:line
GET /lines/:line/schedule?date=&direction=&stop=          (phase 2)
GET /trips/:tripId?date=                                 (phase 3)
GET /vehicles?line=&vehicleId=                            (phase 3)
GET /plan?from=&to=&date=&after=&maxTransfers=&maxWalk=&limit=   (phase 4)
GET /plan-many?from=&to=&to=&…&date=&after=&maxTransfers=&maxWalk=&limit=   (`plan_trips`: one origin, 1 to 12 destinations)
GET /alerts?line=&stop=                                   (phase 4)
```

Errors use the same shape as in cp-mcp: `{error:{code,message,details}}`.

## Phases

- [x] **0. Research and scaffold.** Endpoints mapped and verified live. Operations agreed. Private GitHub repo.
- [x] **1. Static network.** Hub client with envelope and error handling, caches, accent-insensitive search, stop/line resolvers, and the `find_stops`, `find_lines` and `get_line` tools. Fixtures and tests.
- [x] **2. Departures.** Expand patterns to trips for a date (handling `valid_on` and times past 24:00), merge them with ETAs, and compute delay. Tools: `get_departures`, `get_line_schedule`. Also add the directions served (line + headsign) to each `find_stops` result: poles across the street from each other share a name and lines, and only direction tells them apart (e.g. Maia "Igreja" `prg:mai:253` / `prg:mai:533`).
- [x] **3. Live tracking.** Tools: `get_trip` and `get_vehicles`, with the legacy-to-hub stop index. Departures now give the qualified vehicle ID.
- [x] **4. Trip planning and alerts.** `plan_trip` with changes (RAPTOR over the per-lot timetables), live annotation; `get_alerts`.
- [ ] **5. Later.** Health and readiness checks. Packaging (`npx`). Maybe: delay propagation from a bus's current trip to its next (not done: it would be a guess).

UNIR plus CP: an agent with both MCPs can combine them itself. To help, stops and lines include coordinates and municipality, which can be matched against CP stations. Neither MCP calls the other.

## Open questions
- ETA vehicles without a position: on 2026-12-07, 274 of 370 ETA trips had a vehicle with a position fix. Which vehicles never report a position is still unknown.
- UT6 (`0AMEO`) has no data yet. Pick it up automatically once it publishes (filter by organization, not a fixed agency list).
