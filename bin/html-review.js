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
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from '../src/mcp/server.js';

const { connect } = createMcpServer();
const transport = new StdioServerTransport();
await connect(transport);
