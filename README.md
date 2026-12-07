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

## Status

Work in progress. See [docs/plan.md](docs/plan.md).

PORT defaults to 8788, so this API can run next to cp-mcp (8787).

## License

[MIT](LICENSE).
