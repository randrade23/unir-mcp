import { copyFile } from "node:fs/promises";
import { build } from "esbuild";

await build({
  entryPoints: ["npm/src/index.ts"],
  outfile: "npm/dist/index.js",
  bundle: true,
  packages: "external",
  platform: "node",
  target: "node22",
  format: "esm",
});
await copyFile("LICENSE", "npm/LICENSE");
