#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { connectNotices } from "./betanyc-tools.js";
import { TOOLS, callTool, FOOTER_WARNING, SERVER_INSTRUCTIONS } from "./tools.js";
import { INDEX_DIR, INDEX_DIR_ENV } from "./corpus.js";
import { PACKAGE_VERSION } from "./version.js";

const server = new Server(
  {
    name: "nyc-charter-laws-rules",
    version: PACKAGE_VERSION,
  },
  {
    capabilities: { tools: {} },
    // The full disclaimer, once per connection, in every footer mode (#25).
    // Some clients do not pass instructions to the model, which is why every
    // tool response still carries at least the compact line.
    // Then the shared module's instructions: about_data, about_betanyc, whats_changed.
    instructions: SERVER_INSTRUCTIONS,
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) =>
  callTool(request.params.name, request.params.arguments)
);

// stdout carries the MCP protocol; diagnostics go to stderr.
if (FOOTER_WARNING) console.error(FOOTER_WARNING);
if (process.env[INDEX_DIR_ENV]?.trim()) {
  console.error(`nyc-charter-laws-rules: serving index from ${INDEX_DIR} (${INDEX_DIR_ENV})`);
}

// Short notes from BetaNYC (mcp-server#158): read in the background, never part of the data. BETANYC_NOTICES
// turns them down or off; off makes no request. The words about it go to stderr: stdout is the protocol's.
const transport = connectNotices(new StdioServerTransport(), { serverName: "nyc-charter-laws-rules", version: PACKAGE_VERSION, npmPackage: "@betanyc/nyc-charter-laws-rules", repoUrl: "https://github.com/BetaNYC/nyc-charter-laws-rules" });
await server.connect(transport);
