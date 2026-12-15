/**
 * test/help.test.js
 * Verifies `html-review --help` and `--version` print to stdout and exit 0
 * without starting the MCP server, and that the help text documents all five
 * tools (keeping src/mcp/help.js in sync with the registered tools).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

import { renderHelp } from '../src/mcp/help.js';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = join(__dirname, '..', 'bin', 'html-review.js');
const pkg = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
);

const TOOLS = [
  'start_review',
  'next_comment',
  'post_reply',
  'reload',
  'stop_review',
];

describe('renderHelp()', () => {
  it('documents every MCP tool and the setup snippet', () => {
    const help = renderHelp();
    for (const tool of TOOLS) {
      assert.ok(help.includes(tool), `help should mention ${tool}`);
    }
    assert.ok(help.includes('"mcpServers"'), 'help should show the config snippet');
    assert.ok(help.includes(pkg.version), 'help should include the version');
  });
});

describe('bin/html-review.js --help / --version', () => {
  it('--help prints docs and exits 0 without hanging', async () => {
    const { stdout } = await execFileP(process.execPath, [BIN_PATH, '--help'], {
      timeout: 10000,
    });
    assert.ok(stdout.includes('mcpServers'), 'should print setup docs');
    for (const tool of TOOLS) {
      assert.ok(stdout.includes(tool), `should list ${tool}`);
    }
  });

  it('--version prints the package version and exits 0', async () => {
    const { stdout } = await execFileP(
      process.execPath,
      [BIN_PATH, '--version'],
      { timeout: 10000 },
    );
    assert.strictEqual(stdout.trim(), pkg.version);
  });
});
