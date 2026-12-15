/**
 * src/mcp/help.js
 * Self-documentation for the html-review MCP server.
 *
 * `renderHelp()` produces the text printed by `npx html-review --help`. The
 * audience is an AI agent (LLM): it is written as actionable instructions for
 * registering the server in an MCP harness and driving a review session, not as
 * a terse CLI usage blurb. Keep the five tool names here in sync with the tools
 * registered in src/mcp/server.js (test/help.test.js enforces this).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Read name/version/homepage from package.json so help never drifts from the manifest. */
function readPkg() {
  const pkgPath = join(__dirname, '..', '..', 'package.json');
  return JSON.parse(readFileSync(pkgPath, 'utf8'));
}

const RULE =
  '──────────────────────────────────────────────────────────────────────────────';

/**
 * Build the full --help text.
 * @returns {string}
 */
export function renderHelp() {
  const pkg = readPkg();
  const name = pkg.name ?? 'html-review';
  const version = pkg.version ?? '0.0.0';
  const repo =
    (pkg.homepage && String(pkg.homepage).replace(/#.*$/, '')) ||
    'https://github.com/ArnaudBuchholz/html-preview';

  return `${name} v${version}

An MCP (Model Context Protocol) server that turns an HTML file into a live,
annotatable review session. A human opens the rendered page in a browser and
leaves inline comments; you — the AI agent — receive each comment, edit the HTML
file on disk, reply, and reload the page. No copy-paste of the file or the
comments between the human and you.

Running \`npx ${name}\` with no arguments starts the MCP server on stdio. It is
not meant to be launched by hand in a terminal — an MCP-compatible harness
(Claude Code, Cursor, Claude Desktop, …) spawns it and talks to it over
stdin/stdout. This --help output exists so an agent can learn how to set the
server up and how the review loop works.

${RULE}
SETUP — register this server in your harness
${RULE}

Add the following to your harness's MCP configuration, then reload/restart the
harness so it picks up the new server:

  {
    "mcpServers": {
      "${name}": {
        "command": "npx",
        "args": ["-y", "${name}"]
      }
    }
  }

Where that configuration lives:
  • Claude Code    — ~/.claude/settings.json   or   .claude/settings.json (per project)
  • Claude Desktop — claude_desktop_config.json
  • Cursor         — .cursor/mcp.json   or   the global MCP settings

No API key and no network access are required. The server runs locally and
serves the browser UI on a loopback port.

${RULE}
TOOLS
${RULE}

  start_review   Start a session for one HTML file.
                 Args: file (absolute path, required), port (optional),
                 hostname (optional; use 0.0.0.0 inside a container/sandbox so
                 the browser can reach it). Returns the URL to hand to the human.

  next_comment   Block until the next reviewer comment, then return its payload
                 (threadId, commentId, anchor, quote, comment, file, and
                 fileChangedSinceLastComment). Returns "call next_comment again"
                 when nothing has arrived yet — so call it in a loop. Pass
                 full:true to restore the thread history after a context compaction.

  post_reply     Post your reply to a thread. Args: threadId, text. The server
                 writes the annotation sidecar and reloads the browser for you —
                 never write the sidecar file yourself.

  reload         Broadcast a browser reload. Optional toast message.

  stop_review    End the session and shut the server down. Any in-flight
                 next_comment resolves cleanly.

${RULE}
THE REVIEW LOOP — how to drive a session
${RULE}

  1. Call start_review with the absolute path to the HTML file. Give the
     returned URL to the human and ask them to open it in a browser.
  2. Call next_comment. Keep calling it (it returns "call next_comment again"
     while nothing has arrived) until a comment payload comes back.
  3. Read the comment. If fileChangedSinceLastComment is true, re-read the HTML
     file from disk before editing — it may have changed since your last edit.
  4. Edit the HTML file on disk to address the comment.
  5. Call post_reply with the comment's threadId and your reply text. This
     records your reply and reloads the human's browser automatically.
  6. Go back to step 2. When the human says the review is complete, call
     stop_review.

${RULE}
SESSION LIFECYCLE
${RULE}

The web server lives only while the MCP session is connected. When the harness
closes the connection the server shuts down and the URL stops responding.
Annotations are persisted in a sidecar file (<filename>.annotations.json) next
to the HTML file, and are reloaded automatically when a new session starts on
the same file — so you can resume a review later.

Docs & source: ${repo}
`;
}
