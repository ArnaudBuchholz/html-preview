/**
 * test/bin.test.js
 * Smoke test: spawn bin/html-review.js, perform MCP initialize + tools/list
 * over its stdio, assert the five expected tool names are present.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = join(__dirname, '..', 'bin', 'html-review.js');

const EXPECTED_TOOLS = [
  'start_review',
  'next_comment',
  'post_reply',
  'reload',
  'stop_review',
];

describe('bin/html-review.js smoke test', () => {
  it('exposes the five MCP tools over stdio', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath, // path to the node binary
      args: [BIN_PATH],
      stderr: 'pipe',
    });

    const client = new Client({
      name: 'test-client',
      version: '1.0.0',
    });

    try {
      await client.connect(transport);

      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name);

      for (const expected of EXPECTED_TOOLS) {
        assert.ok(
          toolNames.includes(expected),
          `Expected tool "${expected}" to be listed, got: ${JSON.stringify(toolNames)}`,
        );
      }

      assert.strictEqual(
        tools.length,
        EXPECTED_TOOLS.length,
        `Expected exactly ${EXPECTED_TOOLS.length} tools, got ${tools.length}: ${JSON.stringify(toolNames)}`,
      );
    } finally {
      await client.close();
    }
  });
});
