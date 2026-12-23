#!/usr/bin/env node
// The parley command. The npm package runs a session's server and hooks from the built bundle:
// from source they need libraries only Pi supplies. A checkout runs everything from source, with
// tsx's loader in this process, so MCP stdio stays direct.
import { existsSync } from "node:fs";

const built = new URL("../plugins/parley/parley.mjs", import.meta.url);
const checkout = existsSync(new URL("../scripts/build-plugin.mjs", import.meta.url));
if (!checkout && ["mcp", "hook"].includes(process.argv[2])) {
  await import(built.href);
} else {
  const { register } = await import("tsx/esm/api");
  register();
  await import("../hosts/cli.ts");
}
