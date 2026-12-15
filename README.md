# html-review

An MCP server that serves an HTML file for annotation in a browser while letting an AI agent receive reviewer comments and reply to them in-place. The agent and human reviewer communicate through a live session: the reviewer annotates in the browser, the agent picks up each comment, edits the HTML file, posts a reply, and triggers a reload — without any copy-paste or file-sharing overhead.

---

## Quick start

```bash
npx html-review
```

Then, inside your MCP-compatible agent session, call `start_review` with an absolute path to an HTML file. The tool returns a URL you open in your browser to view and annotate the page.

Point an AI agent at the built-in documentation to have it set everything up for you:

```bash
npx html-review --help
```

`--help` prints agent-facing instructions — how to register the server in a harness and how the review loop works — then exits without starting the server. (`--version` prints the version.)

---

## Add to your MCP harness

Paste this into your harness configuration. It applies to **Claude Code**, **Cursor**, and **Claude Desktop**.

**Claude Code** (`~/.claude/settings.json` or `.claude/settings.json`):

```json
{
  "mcpServers": {
    "html-review": {
      "command": "npx",
      "args": ["-y", "html-review"]
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "html-review": {
      "command": "npx",
      "args": ["-y", "html-review"]
    }
  }
}
```

**Cursor** (`.cursor/mcp.json` or the global MCP settings):

```json
{
  "mcpServers": {
    "html-review": {
      "command": "npx",
      "args": ["-y", "html-review"]
    }
  }
}
```

---

## Tools

| Tool | Description |
|---|---|
| `start_review` | Start a review session for an HTML file. Returns the browser URL. |
| `next_comment` | Wait for the next reviewer comment. Call repeatedly in a loop. |
| `post_reply` | Post an AI reply to a comment thread and broadcast a reload. |
| `reload` | Broadcast a reload event to all connected browsers, with an optional toast. |
| `stop_review` | Stop the review session and shut down the server. |

---

## How the loop works

1. The agent calls `start_review` with the HTML file path and opens the returned URL in the browser.
2. The human reviewer reads the rendered page and annotates it (selects text, types a comment, submits).
3. The agent calls `next_comment` to receive the comment payload (thread ID, anchor text, comment body).
4. The agent edits the HTML file on disk based on the comment.
5. The agent calls `post_reply` with the thread ID and its reply text — the sidecar is updated and a reload is broadcast.
6. The browser reloads automatically and shows the updated page with the AI reply visible in the thread.
7. Repeat from step 2 until the review is complete, then call `stop_review`.

---

## Session lifecycle

**The web server lives only while the MCP session is connected.** When the agent harness closes the MCP connection (e.g. the user ends the conversation or the session times out), the server is torn down and the browser URL stops responding. Start a new session to resume work on the same file — annotations are persisted in a sidecar file (`<filename>.annotations.json`) next to the HTML file and are reloaded automatically.

---

## Library usage

The annotation/HTTP core is usable standalone without the MCP layer:

```js
import { createReviewServer } from 'html-review';

const review = await createReviewServer({ file: '/path/to/page.html', port: 3000 });
console.log('Open:', review.url);

// Listen for comments
const result = await review.queue.waitForNext({ timeoutMs: 30000 });
console.log(result.comment);

await review.close();
```

Import the MCP server factory directly:

```js
import { createMcpServer } from 'html-review';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const { connect } = createMcpServer();
await connect(new StdioServerTransport());
```

---

## Maintainer acceptance checklist

Before publishing, a human maintainer should perform the following manual check that cannot be automated:

**Step 6 (PENDING-HUMAN): Multi-harness portability check**

Register the server in Claude Code, Cursor, and Claude Desktop using the config snippets above, then in each harness:

1. Start a conversation and call `start_review` with a local HTML file path.
2. Open the returned URL in a browser.
3. Submit one comment as the reviewer.
4. Confirm the agent can call `next_comment` and receives the comment within the tool-call timeout.
5. Have the agent call `post_reply`, confirm the browser reloads and shows the reply.
6. Call `stop_review` and confirm the server shuts down cleanly.

**Record the observed tool-call timeout for each harness** and confirm that the `waitMs` bounded-wait default (currently **25000 ms** in `src/mcp/server.js`) sits safely under the tightest harness timeout. Adjust `waitMs` before publishing if any harness has a shorter timeout.

---

## Requirements

- Node.js >= 20

## Publishing

Releases are automated with [semantic-release](https://semantic-release.gitbook.io/) and run from GitHub Actions, authenticated with npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC — no long-lived `NPM_TOKEN`). The workflow mirrors [ui5-test-runner](https://github.com/ArnaudBuchholz/ui5-test-runner)'s: `semantic-release` is installed ad-hoc at release time (not a devDependency), and `scripts`/`devDependencies` are stripped from the published `package.json`.

1. Land changes on `main` using [conventional commits](https://www.conventionalcommits.org/) (`fix:`, `feat:`, `feat!:`/`BREAKING CHANGE:` …) — the commit types drive the next version number.
2. Trigger the **NPM Publish** workflow (`.github/workflows/npm-publish.yml`) from the Actions tab (`workflow_dispatch`). It installs `semantic-release` and runs it, which:
   - computes the next version from the commits since the last tag,
   - publishes to npm via OIDC with [provenance](https://docs.npmjs.com/generating-provenance-statements),
   - creates the GitHub release and version tag.

Tests are not run by the publish workflow — the release is manually controlled, and the CI workflow (`.github/workflows/node.js.yml`) already runs the suite on every push and pull request to `main`.

Trusted publishing needs npm ≥ 11.5.1; the Node version in `.nvmrc` bundles a new-enough npm.

One-time setup — configure a **Trusted Publisher** for the package on npmjs.com (package **Settings → Trusted Publisher → GitHub Actions**):

- Organization/user: `ArnaudBuchholz`
- Repository: `html-preview`
- Workflow filename: `npm-publish.yml`

No secrets are required: the workflow already grants `id-token: write` for the OIDC exchange, and the default `GITHUB_TOKEN` handles the GitHub release.

> First publish: if the `html-review` package does not exist on npm yet, publish it once manually (`npm publish`) so the Trusted Publisher can be configured against it, then rely on the workflow for all subsequent releases.

## License

MIT
