# unir-mcp

An unofficial MCP server for **UNIR**, the bus network of the Porto metropolitan area.

UNIR has more than 400 lines and 11,000 stops, run by several operators. Fifty-one stops have "Igreja" in their name, and a shared pole appears once for each operator that uses it. This server sorts out which stop is which and combines the timetable with live arrival times, so an AI assistant can tell you when your bus is due.

You can ask things like:

- "When does the next 5001 leave Maia (Igreja)?"
- "Which UNIR lines go to Póvoa de Varzim?"
- "Where is the bus on this line now, and how late is it?"
- "How do I get from Maia to Matosinhos on UNIR, changing if I have to?"

**What it does well**

- Lists the next buses at a stop from every operator that serves it, with live times and delays when they are available.
- Plans journeys with up to three changes, including walks between nearby stops, and suggests earlier buses as a backup.
- Searches stops by municipality, so you can find the right "Igreja".

**What it doesn't do**

- Fares and tickets. The source has no fare data.
- Service alerts, for now. The tool exists, but UNIR publishes no alerts yet.
- Street addresses and landmarks. It takes a stop name, a stop id or coordinates.
- Other operators. See [stcp-mcp](https://github.com/randrade23/stcp-mcp) for STCP and [metroporto-mcp](https://github.com/randrade23/metroporto-mcp) for Metro do Porto, or [cp-mcp](https://github.com/randrade23/cp-mcp) for CP trains. Each server plans journeys on its own network only.
- Hosting. You run it on your own computer or server.

## How it works

```
agent ──MCP/stdio──▶ packages/mcp ──HTTP──▶ packages/api ──HTTPS──▶ TML Mobilidade hub (public, org 53JAZ)
```

- `docs/tml-hub-api.md`: the hub endpoints, verified live.
- `docs/plan.md`: the tools we plan to provide and the phases to get there.

> [!WARNING]
> **This project is unofficial.** It is not affiliated with or endorsed by UNIR, the Área Metropolitana do Porto, Transportes Metropolitanos do Porto or TML. It reads the public TML Mobilidade open-data hub, which can change at any time. Provided as is, without warranty (see [LICENSE](LICENSE)).

## Run

```bash
pnpm install
pnpm dev:api            # http://127.0.0.1:8788
pnpm test
```

MCP client config (e.g. Claude Desktop / Claude Code):

```json
{
  "mcpServers": {
    "unir": {
      "command": "npx",
      "args": ["tsx", "/ABS/PATH/unir-mcp/packages/mcp/src/index.ts"],
      "env": { "UNIR_API_URL": "http://127.0.0.1:8788" }
    }
  }
}
```

The API defaults to port 8788, so it can run next to cp-mcp (8787).

### HTTP mode and Docker

By default the MCP server speaks stdio. Set `MCP_TRANSPORT=http` to serve MCP Streamable HTTP instead (stateless: a fresh server per request), for use from another container or machine:

```bash
UNIR_API_URL=http://127.0.0.1:8788 MCP_TRANSPORT=http pnpm --filter @unir-mcp/mcp dev
node scripts/smoke.mjs http://127.0.0.1:8798/mcp     # lists the tools, asserts there are 11, calls none
```

- `POST /mcp` is the MCP endpoint (GET and DELETE answer 405). `GET /healthz` returns `{"ok":true}` and never touches the upstream hub.
- `GET /readyz` (no auth) is 200 when the API container answers its own `/healthz` and 503 when it does not (checked with a 2 s timeout, cached 5 s, 2 s after a failure); it never touches the operator's service, so an upstream outage keeps it ready. Docker healthchecks stay on `/healthz`, so a down API never restarts the MCP container.
- With `MCP_HTTP_TOKEN` set, `/mcp` requires `Authorization: Bearer <token>` (401 otherwise); `/healthz` stays open.
- With `MCP_READONLY=1`, only tools marked read-only are registered. Every current tool is read-only (and carries `readOnlyHint`), so today this changes nothing; it keeps parity with cp-mcp.
- The API also answers `GET /healthz` (as well as `/health`). It holds no state on disk and loads the network and timetables on first use: about 20 MB when idle, about 430 MB after the first `plan_trip`, which takes about 5 s. Give the API container at least 768 MB.

```bash
docker compose up -d          # api (internal) + server on http://localhost:8798/mcp
docker compose down
```

The `Dockerfile` has two targets, built on distroless `nodejs22-debian12:nonroot`: `api` (port 8788, `HOST=0.0.0.0`) and `server` (port 8798, `MCP_TRANSPORT=http MCP_READONLY=1`, needs `UNIR_API_URL`, e.g. `http://unir-mcp-api:8788`). CI builds, runs and smoke-tests both; on pushes to `main` and `v*` tags it publishes multi-arch images:

- `ghcr.io/randrade23/unir-mcp-api`
- `ghcr.io/randrade23/unir-mcp-server`

Tags: `sha-<short>`, `latest` (main), and semver on `v*` tags. The published images are private for now, so build them yourself with `docker compose up -d --build`.

### Env

| Var | Where | Default |
|---|---|---|
| `PORT`, `HOST` | api | `8788`, `127.0.0.1` |
| `UNIR_API_TOKEN` | api + mcp | unset; when set, the API requires `Authorization: Bearer …` |
| `TML_HUB_URL`, `TML_HUB_ORG` | api | `https://go.tmlmobilidade.pt/hub/api/v1`, `53JAZ` |
| `NODE_OPTIONS` | api image | `--max-old-space-size=448`: fits a 768 MiB container; keep the heap below the container limit |
| `UNIR_API_URL` | mcp | `http://127.0.0.1:8788` |
| `MCP_TRANSPORT` | mcp | `stdio` (or `http`) |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | mcp, http only | `127.0.0.1`, `8798` |
| `MCP_HTTP_TOKEN` | mcp, http only | unset; when set, `/mcp` requires `Authorization: Bearer …` |
| `MCP_READONLY` | mcp | unset; `1` registers only read-only tools |

## Stop and line ids

Stops are identified by id, never by name. Names are only searched by `find_stops`.

- A **stop** is a physical pole with a `prg:xxx:n` id, e.g. `prg:mai:552`. The hub keeps one stop record per lot at a shared pole, so "Maia (Igreja)" is hub stops `106736` (UT1) and `146334` (UT2). This API groups them into one stop. Either hub id is accepted and resolves to the pole.
- A **line** is identified by its number (`5001`), which is unique across lots.
- Every mapping is an exact lookup. A collision is dropped and logged, never guessed. See [docs/plan.md](docs/plan.md#identity-rules).

## MCP tools

| Tool | What it does |
|---|---|
| `find_stops` | Stops by name (accent-insensitive) and/or near `lat,lon`, a stop id or an exact stop name, optionally by municipality. Returns stop ids, locality, municipality and the lines serving each stop. |
| `find_lines` | Lines by number, name or a locality or municipality they serve. |
| `get_line` | A line's directions and the ordered stops for each, with whether it runs on a date and how many trips. |
| `get_departures` | Next buses at a stop, from every lot serving it: timetable merged with live ETAs (delay, vehicle). Trips ending at the stop are counted as arrivals, not listed. |
| `get_line_schedule` | A line's timetable for a day, per direction, from the first stop or a given stop. |
| `get_trip` | One trip stop by stop: scheduled time, live ETA and delay, status (passed / next / upcoming, from the ETAs), and the buses on it. |
| `get_vehicles` | Live buses of a line, or one bus: position, speed (km/h), fix age, trip, the stop it last reported and its next stop with ETA and delay. |
| `plan_trip` | A to B on UNIR buses, **with changes** (up to 2 by default, across lots), from stop ids, exact stop names or `lat,lon`. Returns the options no other beats on leaving later, arriving earlier and changing less, with walk and bus legs. From now on, the search uses the live times of buses on the road. |
| `plan_trips` | `plan_trip` from one origin to 1 to 12 destinations (`to` is an array) in one call and one routing pass. Returns `provider` (`"unir"`), the resolved `from`, and `results`: one per destination, in input order, each with `to` (as given), `destination`, `itineraries` (same as `plan_trip`, default 3), `note`, or an `error {code, message}` that fails only that destination. No backups. |
| `get_alerts` | Current and upcoming service alerts, by line or by stop, mapped to line numbers and stop ids. UNIR publishes none yet. |
| `list_line_colors` | Every line's colour and text colour (`#RRGGBB`, or null when the feed gives none), for a client to draw lines in. No other tool answer needs it. |

The MCP server's `find_stops` and `get_departures` answers are compact: no hub-internal ids, line colours or per-row null and false values. The REST API answers in full.

## Trip planning

`plan_trip` runs RAPTOR (round-based public transit routing) over the lots' timetables, so it can change buses any number of times up to `maxTransfers`. It is deterministic: every tie is broken by id.

- **Network**: the trips running on the day before, the day and the day after (so night buses and journeys past midnight work). Trips with the same stop sequence form a route.
- **Changes**: at the same stop, or by walking to another stop within 400 m (straight line). A change takes at least 2 minutes plus the walk, and never waits more than 90 minutes for the next bus.
- **Walking**: 1.2 m/s over 1.3 times the straight-line distance. From and to `lat,lon`, stops within `maxWalk` (default 800 m, straight line) count. When the ends are within that distance, walking all the way is also offered.
- **Options**: searches leaving from `after`, then again just after each departure found, for up to 4 hours. It keeps the options that no other beats on all three of leaving later, arriving earlier and fewer buses. A bus is boarded where one would wait for it: never by walking to an earlier stop of the same bus just to leave sooner.
- **Backups**: the options hide buses that leave earlier but arrive later. Those are still worth taking if they come first or the option's bus runs late, so `backups` lists, for the gap before each option (`backupFor`), every bus one could board there with its best way on, as long as it beats waiting for the next option. Backups never ride an option's own bus (from the start or by changing onto it), since it would be just as late.
- **Places**: `near`, `from` and `to` take a stop id, an exact stop name (case, accents, punctuation and connecting words like "de" aside) or `lat,lon`. Poles of one name chained within 250 m are one place; a name used in places far apart is `STOP_AMBIGUOUS`, with up to 20 candidates (stop ids, locality, municipality, lines). Addresses and other place names are not looked up (`PLACE_NOT_FOUND`): resolve them yourself and pass coordinates.
- **Lots without service**: `timetable.lotsWithoutService` lists lots whose published timetable covers the date but runs no trip on it, so their buses are missing just like those of `lotsWithoutTimetable`. On a weekday this is likely a gap in the published data: UT4's plan for Nov-Dec 2026 drops its only weekday service from 21 to 31 Dec, so 9511 (Espinho - Casa da Música) and every other UT4 bus is absent on those days, while UT5 switches to a school-holiday service.
- **Live data**: when the search starts now or later (up to 10 minutes earlier counts as now; it then starts at now), buses on the road run at their live ETAs in the search itself. A late bus the timetable says has gone can still be caught, and a change a delay breaks is replaced by one that works. Stops a bus has passed can't be boarded. Buses not yet on the road keep the timetable: no delay is guessed for them. Bus legs show both the scheduled and the estimated times; itinerary times are the estimates.
- **Many destinations**: `plan_trips` resolves the origin once and scans each search round once for all destinations still looking (destinations that leave at the same start time share a pass). Each destination's itineraries equal what `plan_trip` gives for it alone, minus backups. The result shape names its `provider` and carries no UNIR-specific fields beyond the itineraries' `lot`, so another operator's MCP server (e.g. Metro do Porto) can return the same shape and a client can merge them.
- **Concurrency**: RAPTOR is synchronous CPU (about 60 to 80 ms per `plan_trip`) on one event loop, so parallel `plan_trip` calls queue behind each other however they arrive; one `plan_trips` call does the shared work once.
- Only UNIR buses: no Metro, STCP or CP. An agent can combine this with the CP tools itself.

## Data sources

- **Stops and lines**: the hub's network JSON.
- **Timetables**: each lot's **active plan GTFS** from `/53JAZ/plans`. The hub's pattern JSON and merged GTFS are both wrong for UT3 ([details](docs/tml-hub-api.md#timetables-checked-2026-12-07)). These feeds are about 17.5 MB in all, downloaded at most every 6 h.
- **Live ETAs**: the hub's `/eta`, read at most every 10 s. They are checked before use: an ETA must name the same pole, and flat predictions are discarded.
- **Live positions**: the hub's `/vehicles/positions`, read at most every 10 s. Nothing older is served.
- **Alerts**: the hub's `/alerts`, read at most every 30 s.
- **Notices**: kept by hand in `packages/api/src/services/notices-data.ts`, for what the hub may not say (a strike, a closure). An entry has an `id`, a `sourceUrl`, `publishedAt`, a Portuguese `text` in our own words (at most 200 characters) and a `period: { from: "2026-12-31T04:00", until: "2027-01-02T04:00" }` in Lisbon time. Answers about a date the period touches carry `notices: [{text, sourceUrl, publishedAt}]`, and `/alerts` every one not over yet. It expires at `until` with nothing to deploy. cp-mcp, metroporto-mcp and stcp-mcp take the same `period`.

## REST API

```
GET /stops?query=&municipality=&near=lat,lon|stop&radius=&limit=
GET /stops/:stop                 (prg id or hub id)
GET /lines?query=&municipality=&limit=
GET /line-colors
GET /lines/:line?date=
GET /stops/:stop/departures?date=&after=HH:mm&line=&limit=
GET /lines/:line/schedule?date=&direction=0|1&stop=
GET /trips/:tripId?date=         (qualified id, e.g. [6SZUY][KJTOU]A-U:5001:0:1:0755)
GET /vehicles?line=&vehicleId=   (one of them is required)
GET /plan?from=&to=&date=&after=HH:mm&maxTransfers=&maxWalk=&limit=
GET /plan-many?from=&to=&to=&…&date=&after=HH:mm&maxTransfers=&maxWalk=&limit=   (1 to 12 `to`)
GET /alerts?line=&stop=
```

Errors look like `{error:{code,message,details}}`.

## Logging

Logs carry metadata only: error name and code, route pattern or MCP tool name, status and duration (JSON lines on stderr). Tool arguments, query strings, request bodies and error messages are never logged, because arguments can contain a user's coordinates. Errors from the TML hub name the route without its query string. See `packages/api/src/lib/log.ts` and `packages/mcp/src/log.ts`.

## License

[MIT](LICENSE).
