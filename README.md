# unir-mcp

An unofficial MCP server for **UNIR**, the bus network of the Área Metropolitana do Porto. It answers questions like these:

- which stop is this, and which stops are near a place
- which lines go somewhere, and what route a line takes
- when the next buses leave a stop, with live ETAs and delays
- where a bus is now
- how to get from A to B on UNIR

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

### Env

| Var | Where | Default |
|---|---|---|
| `PORT`, `HOST` | api | `8788`, `127.0.0.1` |
| `UNIR_API_TOKEN` | api + mcp | unset; when set, the API requires `Authorization: Bearer …` |
| `TML_HUB_URL`, `TML_HUB_ORG` | api | `https://go.tmlmobilidade.pt/hub/api/v1`, `53JAZ` |
| `UNIR_API_URL` | mcp | `http://127.0.0.1:8788` |

## Stop and line ids

Stops are identified by id, never by name. Names are only searched by `find_stops`.

- A **stop** is a physical pole with a `prg:xxx:n` id, e.g. `prg:mai:552`. The hub keeps one stop record per lot at a shared pole, so "Maia (Igreja)" is hub stops `106736` (UT1) and `146334` (UT2). This API groups them into one stop. Either hub id is accepted and resolves to the pole.
- A **line** is identified by its number (`5001`), which is unique across lots.
- Every mapping is an exact lookup. A collision is dropped and logged, never guessed. See [docs/plan.md](docs/plan.md#identity-rules).

## MCP tools

| Tool | What it does |
|---|---|
| `find_stops` | Stops by name (accent-insensitive) and/or near `lat,lon` or a place (geocoded, limited to the UNIR area), optionally by municipality. Returns stop ids, locality, municipality and the lines serving each stop. |
| `find_lines` | Lines by number, name or a place they serve. |
| `get_line` | A line's directions and the ordered stops for each, with whether it runs on a date and how many trips. |

More tools are planned in [docs/plan.md](docs/plan.md): departures, line timetable, trip, vehicles, trip planning and alerts.

## REST API

```
GET /stops?query=&municipality=&near=lat,lon|place&radius=&limit=
GET /stops/:stop                 (prg id or hub id)
GET /lines?query=&municipality=&limit=
GET /lines/:line?date=
```

Errors look like `{error:{code,message,details}}`.

## License

[MIT](LICENSE).
