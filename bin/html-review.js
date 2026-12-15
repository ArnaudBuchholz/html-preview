#!/usr/bin/env node
/**
 * bin/html-review.js
 * MCP stdio entry point for the html-review package.
 *
 * Runs as:
 *   npx html-review
 *
 * Connects the MCP server to a StdioServerTransport so any MCP-compatible
 * agent harness (Claude Code, Cursor, Claude Desktop, …) can communicate with
 * it over the process's stdin/stdout.
 *
 * The five tools (start_review, next_comment, post_reply, reload, stop_review)
 * are registered by createMcpServer; see src/mcp/server.js for their schemas.
 *
 *   npx html-review            start the MCP server on stdio (default)
 *   npx html-review --help     print agent-facing setup & usage docs, then exit
 *   npx html-review --version  print the version, then exit
 *
 * --help / --version must be handled before the stdio transport is created:
 * once connected, the process writes the MCP protocol to stdout and blocks
 * waiting for JSON-RPC input, so any human-readable output would corrupt the
 * stream and the command would appear to hang.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from '../src/mcp/server.js';
import { renderHelp } from '../src/mcp/help.js';

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(renderHelp());
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  );
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

const { connect } = createMcpServer();
const transport = new StdioServerTransport();
await connect(transport);
