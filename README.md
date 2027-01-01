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
- Keeps the last timetable for up to 31 days when no new one is published, and marks its times as unconfirmed.

**What it doesn't do**

- Fares and tickets. The source has no fare data.
- Service alerts, for now. The tool exists, but UNIR publishes no alerts yet.
- Street addresses and landmarks. It takes a stop name, a stop id or coordinates.
- Other operators. See [stcp-mcp](https://github.com/randrade23/stcp-mcp) for STCP and [metroporto-mcp](https://github.com/randrade23/metroporto-mcp) for Metro do Porto, or [cp-mcp](https://github.com/randrade23/cp-mcp) for CP trains. Each server plans journeys on its own network only.
- Hosting. You run it on your own computer or server.

> [!WARNING]
> **This project is unofficial.** It is not affiliated with or endorsed by UNIR, the Área Metropolitana do Porto, Transportes Metropolitanos do Porto or TML. It comes as is, without warranty.

## How it works

The MCP server gives your assistant the tools. A custom-built API behind it fetches the data, applies the rules and plans the journeys. The same question on the same data always gets the same answer, and the model doesn't spend tokens working out timetables.

The [wiki](https://github.com/randrade23/unir-mcp/wiki) has the architecture, every setting and the details of each tool.

## Run

You need Git and [Docker](https://docs.docker.com/get-started/get-docker/).

```bash
git clone https://github.com/randrade23/unir-mcp
cd unir-mcp
docker compose up -d --build
```

The MCP server is now at `http://localhost:8798/mcp`. To stop it, run `docker compose down`.

You can also [run it with Node](https://github.com/randrade23/unir-mcp/wiki/Running-and-configuration), without Docker.

## Connect your assistant

**Claude Code**

```bash
claude mcp add --transport http unir http://localhost:8798/mcp
```

**Codex**

```bash
codex mcp add unir --url http://localhost:8798/mcp
```

**Cursor**, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "unir": { "url": "http://localhost:8798/mcp" }
  }
}
```

**Claude Desktop** starts the MCP server itself, so it needs [the Node setup](https://github.com/randrade23/unir-mcp/wiki/Running-and-configuration#claude-desktop).

For any other assistant that supports MCP over HTTP, use the same address.

## Tools

All the tools only read data.

| Tool | What it does |
|---|---|
| `find_stops` | Finds stops by name, municipality or id, or near a point. |
| `find_lines` | Finds lines by number, name or a place they serve. |
| `get_line` | Lists a line's directions and stops in order. |
| `get_departures` | Lists the next buses at a stop, with live times and delays when available. |
| `get_line_schedule` | Gives a line's timetable for one day. |
| `get_trip` | Follows one trip stop by stop. |
| `get_vehicles` | Shows where a line's buses are now. |
| `plan_trip` | Plans a journey on UNIR buses, with changes and walking. |
| `plan_trips` | Plans journeys from one place to as many as 12 destinations. |
| `get_alerts` | Lists service alerts. UNIR publishes none yet. |
| `list_line_colors` | Gives each line's colours, for apps that draw them. |

## Data sources

All the data comes from the public [TML Mobilidade hub](https://github.com/tmlmobilidade/go), which carries UNIR's stops, lines, timetables, live arrival times and bus positions. The hub can change at any time.

**EU open data rules.** [Regulation (EU) 2017/1926](https://eur-lex.europa.eu/eli/reg_del/2017/1926/oj/eng), [updated in 2024](https://eur-lex.europa.eu/eli/reg_del/2024/490/oj/eng), requires transport operators to share timetables and fares, and in stages live delays and cancellations, for others to reuse. Licence terms may restrict that reuse as little as possible. In Portugal, this data is shared through the [National Access Point](https://nap-portugal.imt-ip.pt/nap/home). UNIR's data comes from the TML hub, which doesn't state a licence.

## Licence

The code is under the [MIT licence](LICENSE), which doesn't cover the data.
