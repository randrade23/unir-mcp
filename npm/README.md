# unir-mcp

An unofficial MCP server for UNIR. Requires Node.js 22 or later.

After installation, configure your MCP client to run the `unir-mcp` command over stdio. The command runs its API in the same process by default. To use an existing API, set `UNIR_API_URL` and, if that API requires a token, `UNIR_API_TOKEN`.

See the [source repository](https://github.com/randrade23/unir-mcp) for the available tools, data sources and configuration.

## Maintainer release steps

1. Bump the version in `npm/package.json` and merge the release commit to `main`.
2. Run **Publish to npm** on `main` to validate the tarball.
3. For a new package, create the first version from the reviewed release commit using an authorized npm account. Run `pnpm install --frozen-lockfile`, `pnpm test:npm`, and `npm publish ./npm --access public` from the repository root.
4. In npm package settings, authorize the GitHub Actions trusted publisher for `randrade23/unir-mcp`, workflow `publish-npm.yml`, with permission to publish.
5. For subsequent versions, run **Publish to npm** on `main` with the publish option enabled.
