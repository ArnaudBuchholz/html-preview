/**
 * test/mcp.test.js
 * Integration tests for the MCP server (Task 6).
 *
 * Uses InMemoryTransport so no stdio pipe is needed. Each test spins up a fresh
 * MCP server + Client pair against a temporary HTML file and tears everything
 * down in a finally block so handles are always released.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp/server.js';

// Tests use a small waitMs so the suite is fast.
const WAIT_MS = 50;

const BASE_HTML = '<html><body><p>Hello world</p></body></html>';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a tmp dir and HTML file, return { dir, file }. Caller must clean up. */
async function makeTmpHtml() {
  const dir = await mkdtemp(join(tmpdir(), 'html-review-mcp-'));
  const file = join(dir, 'test.html');
  await writeFile(file, BASE_HTML, 'utf8');
  return { dir, file };
}

/**
 * Wire up a fresh MCP server + Client pair.
 * Returns { client, mcpSetup } — caller must close both when done.
 */
async function makePair(waitMs = WAIT_MS) {
  const mcpSetup = createMcpServer({ waitMs });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  // Connect both sides concurrently — each blocks until the other is ready.
  await Promise.all([
    mcpSetup.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return { client, mcpSetup };
}

/** Extract the text from a tool call result. */
function getText(result) {
  return result.content[0].text;
}

/** POST a comment to the review server (strips trailing slash from url). */
async function postComment(url, payload) {
  const base = url.replace(/\/$/, '');
  const res = await fetch(`${base}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 200);
  return res.json();
}

/** Open an SSE connection to the review server and return readUntil + close. */
async function openMcpSse(url) {
  const ctrl = new AbortController();
  const res = await fetch(url.replace(/\/$/, '') + '/events', {
    signal: ctrl.signal,
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  function readUntil(str, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timeout (${timeoutMs}ms) waiting for "${str}"`)),
        timeoutMs,
      );
      async function loop() {
        try {
          while (!buffer.includes(str)) {
            const { value, done } = await reader.read();
            if (done) {
              clearTimeout(timer);
              reject(new Error(`SSE stream ended before "${str}" was seen`));
              return;
            }
            buffer += decoder.decode(value, { stream: true });
          }
          clearTimeout(timer);
          resolve(buffer);
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') resolve(buffer);
          else reject(err);
        }
      }
      loop();
    });
  }

  async function close() {
    ctrl.abort();
    try { await reader.cancel(); } catch { /* AbortError is fine */ }
  }

  return { readUntil, close };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MCP server', () => {
  // ── Test 1: start_review returns a URL and the server is reachable ──────────
  it('start_review returns a URL and the server is reachable', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const result = await client.callTool({
        name: 'start_review',
        arguments: { file },
      });
      const text = getText(result);
      assert.ok(text.includes('http://'), `expected URL in response, got: ${text}`);

      // Extract URL from response text.
      const urlMatch = text.match(/http:\/\/[^\s]+/);
      assert.ok(urlMatch, 'expected a URL in the response text');
      const url = urlMatch[0];

      // The server should be reachable and return the review page.
      const res = await fetch(url);
      assert.equal(res.status, 200, `expected 200 from ${url}`);
      const html = await res.text();
      assert.ok(
        html.includes('html-review') || html.includes('Hello world'),
        'expected page content to include review engine or original HTML',
      );

      // Clean up: stop the review.
      await client.callTool({ name: 'stop_review', arguments: {} });
    } finally {
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test 2: next_comment resolves with a posted comment ────────────────────
  it('next_comment resolves with a posted comment', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      // Start a review.
      const startResult = await client.callTool({
        name: 'start_review',
        arguments: { file },
      });
      const urlMatch = getText(startResult).match(/http:\/\/[^\s]+/);
      assert.ok(urlMatch, 'expected a URL in start_review response');
      const url = urlMatch[0];

      // Post a comment to the review server directly.
      const commentPayload = {
        threadId: 'thread-1',
        commentId: 'cmt-1',
        anchor: 'p:first-child',
        comment: 'This is a test comment',
      };
      await postComment(url, commentPayload);

      // next_comment should resolve with the comment payload.
      const nextResult = await client.callTool({
        name: 'next_comment',
        arguments: {},
      });
      const text = getText(nextResult);
      const parsed = JSON.parse(text);
      assert.equal(parsed.threadId, 'thread-1', 'expected threadId in comment');
      assert.equal(parsed.comment, 'This is a test comment', 'expected comment text');
      assert.equal(parsed.file, file, 'expected file path in comment payload');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test 3: next_comment with no pending comment returns "call again" ──────
  it('next_comment with no pending comment returns "call again" text', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      await client.callTool({ name: 'start_review', arguments: { file } });

      // No comment posted — should time out and return the "call again" message.
      const result = await client.callTool({
        name: 'next_comment',
        arguments: {},
      });
      const text = getText(result);
      assert.ok(
        text.includes('call next_comment again'),
        `expected "call next_comment again" message, got: ${text}`,
      );
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test 4: post_reply adds an ai_* reply to the sidecar ──────────────────
  it('post_reply adds an ai_* reply to the sidecar file', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      // Start review and post a comment so a thread exists.
      const startResult = await client.callTool({
        name: 'start_review',
        arguments: { file },
      });
      const urlMatch = getText(startResult).match(/http:\/\/[^\s]+/);
      const url = urlMatch[0];
      await postComment(url, {
        threadId: 'thread-reply',
        commentId: 'cmt-reply',
        anchor: 'p',
        comment: 'Please reply to me',
      });
      // Drain the comment from the queue.
      await client.callTool({ name: 'next_comment', arguments: {} });

      // Post a reply.
      const replyResult = await client.callTool({
        name: 'post_reply',
        arguments: { threadId: 'thread-reply', text: 'AI reply here' },
      });
      assert.ok(
        getText(replyResult).includes('Reply posted'),
        `expected ok text, got: ${getText(replyResult)}`,
      );

      // Read sidecar and assert an ai_* reply exists.
      const sidecarFile = `${file}.annotations.json`;
      const raw = await readFile(sidecarFile, 'utf8');
      const annotations = JSON.parse(raw);
      const thread = annotations.find((a) => a.id === 'thread-reply');
      assert.ok(thread, 'expected thread-reply annotation to exist');
      const aiReply = thread.comments.find(
        (c) => c.id.startsWith('ai_') && c.text === 'AI reply here',
      );
      assert.ok(aiReply, 'expected ai_* reply in thread comments');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1a: default payload omits history ────────────────────────────────
  it('next_comment default payload omits history (already in context)', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];
      await postComment(url, {
        threadId: 't-nohist',
        commentId: 'c-nohist',
        anchor: 'p',
        comment: 'no history test',
        history: [{ id: 'old', text: 'old comment', date: '2026-01-01' }],
      });
      const result = await client.callTool({ name: 'next_comment', arguments: {} });
      const parsed = JSON.parse(getText(result));
      assert.ok(!('history' in parsed), 'default payload must not include history');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1b: default payload has fileChangedSinceLastComment ──────────────
  it('next_comment default payload includes fileChangedSinceLastComment', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];
      await postComment(url, { threadId: 't-flag', commentId: 'c-flag', anchor: 'p', comment: 'flag test' });
      const result = await client.callTool({ name: 'next_comment', arguments: {} });
      const parsed = JSON.parse(getText(result));
      assert.ok('fileChangedSinceLastComment' in parsed, 'default payload must include fileChangedSinceLastComment');
      assert.equal(typeof parsed.fileChangedSinceLastComment, 'boolean', 'fileChangedSinceLastComment must be a boolean');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1c: full:true restores history and omits the flag ───────────────
  it('next_comment full:true returns history and no fileChangedSinceLastComment', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];
      await postComment(url, {
        threadId: 't-full',
        commentId: 'c-full',
        anchor: 'p',
        comment: 'full test',
        history: [{ id: 'h1', text: 'prior', date: '2026-01-01' }],
      });
      const result = await client.callTool({ name: 'next_comment', arguments: { full: true } });
      const parsed = JSON.parse(getText(result));
      assert.ok('history' in parsed, 'full:true payload must include history');
      assert.ok(!('fileChangedSinceLastComment' in parsed), 'full:true must not include fileChangedSinceLastComment');
      assert.equal(parsed.file, file, 'full:true must include file');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1d: first comment in fresh session → fileChangedSinceLastComment:true
  it('next_comment first comment in a session sets fileChangedSinceLastComment true', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];
      await postComment(url, { threadId: 't-first', commentId: 'c-first', anchor: 'p', comment: 'first' });
      const result = await client.callTool({ name: 'next_comment', arguments: {} });
      const parsed = JSON.parse(getText(result));
      assert.equal(parsed.fileChangedSinceLastComment, true,
        'first comment must set fileChangedSinceLastComment:true (file not yet read by agent)');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1e: false path — second comment with file unchanged ─────────────
  it('next_comment fileChangedSinceLastComment is false on second comment (file unchanged)', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];

      // Comment #1 — first call in session, must be true (baseline established)
      await postComment(url, { threadId: 't-e1', commentId: 'c-e1', anchor: 'p', comment: 'first' });
      const r1 = await client.callTool({ name: 'next_comment', arguments: {} });
      const p1 = JSON.parse(getText(r1));
      assert.equal(p1.fileChangedSinceLastComment, true, 'first comment must be true');

      // Comment #2 — file not touched → must be false
      await postComment(url, { threadId: 't-e2', commentId: 'c-e2', anchor: 'p', comment: 'second' });
      const r2 = await client.callTool({ name: 'next_comment', arguments: {} });
      const p2 = JSON.parse(getText(r2));
      assert.equal(p2.fileChangedSinceLastComment, false, 'second comment without file change must be false');

      // Modify the file, comment #3 — must be true again
      await writeFile(file, '<html><body><p>Updated content</p></body></html>', 'utf8');
      await postComment(url, { threadId: 't-e3', commentId: 'c-e3', anchor: 'p', comment: 'third' });
      const r3 = await client.callTool({ name: 'next_comment', arguments: {} });
      const p3 = JSON.parse(getText(r3));
      assert.equal(p3.fileChangedSinceLastComment, true, 'third comment after file modification must be true');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T1f: session restart resets the mtime baseline ───────────────────
  it('next_comment first comment after stop+start returns fileChangedSinceLastComment true', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      // First session: post a comment, drain it (mtime baseline recorded)
      const s1 = await client.callTool({ name: 'start_review', arguments: { file } });
      const url1 = getText(s1).match(/http:\/\/[^\s]+/)[0];
      await postComment(url1, { threadId: 'ta', commentId: 'ca', anchor: 'p', comment: 'session1' });
      const ra = await client.callTool({ name: 'next_comment', arguments: {} });
      assert.equal(JSON.parse(getText(ra)).fileChangedSinceLastComment, true, 'precondition: first call true');

      // Post a second comment without modifying the file (mtime baseline now recorded as "current")
      await postComment(url1, { threadId: 'tb', commentId: 'cb', anchor: 'p', comment: 'session1-2' });
      const rb = await client.callTool({ name: 'next_comment', arguments: {} });
      assert.equal(JSON.parse(getText(rb)).fileChangedSinceLastComment, false, 'precondition: second call false');

      // Stop and restart — the baseline must be cleared
      await client.callTool({ name: 'stop_review', arguments: {} });
      const s2 = await client.callTool({ name: 'start_review', arguments: { file } });
      const url2 = getText(s2).match(/http:\/\/[^\s]+/)[0];

      // First comment in the new session must be true even though the file wasn't modified
      await postComment(url2, { threadId: 'tc', commentId: 'cc', anchor: 'p', comment: 'session2' });
      const rc = await client.callTool({ name: 'next_comment', arguments: {} });
      const p = JSON.parse(getText(rc));
      assert.equal(p.fileChangedSinceLastComment, true,
        'first comment in new session must be true (mtime baseline was reset by stop_review)');
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T2a: next_comment broadcasts llm-status working:true ─────────────
  it('next_comment broadcasts llm-status working:true when a comment arrives', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];

      const sse = await openMcpSse(url);
      try {
        const statusPromise = sse.readUntil('"working":true', 2000);
        await postComment(url, { threadId: 't-s1', commentId: 'c-s1', anchor: 'p', comment: 'status test' });
        await client.callTool({ name: 'next_comment', arguments: {} });
        await statusPromise;
      } finally {
        await sse.close();
      }
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T2b: MCP reload broadcasts llm-status working:false before reload ─
  it('MCP reload tool broadcasts llm-status working:false before reload event', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];

      const sse = await openMcpSse(url);
      try {
        const statusPromise = sse.readUntil('"working":false', 2000);
        await client.callTool({ name: 'reload', arguments: {} });
        const received = await statusPromise;
        const wfPos = received.indexOf('"working":false');
        const relPos = received.indexOf('event: reload');
        assert.ok(wfPos !== -1, 'working:false must be broadcast');
        assert.ok(relPos === -1 || wfPos < relPos, 'working:false must precede reload event');
      } finally {
        await sse.close();
      }
    } finally {
      await client.callTool({ name: 'stop_review', arguments: {} }).catch(() => {});
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test T2c: stop_review broadcasts llm-status working:false ─────────────
  it('stop_review broadcasts llm-status working:false', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      const startResult = await client.callTool({ name: 'start_review', arguments: { file } });
      const url = getText(startResult).match(/http:\/\/[^\s]+/)[0];

      const sse = await openMcpSse(url);
      try {
        const statusPromise = sse.readUntil('"working":false', 2000);
        await client.callTool({ name: 'stop_review', arguments: {} });
        await statusPromise;
      } finally {
        await sse.close();
      }
    } finally {
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ── Test 5: stop_review while next_comment is in flight ────────────────────
  it('stop_review while next_comment is in flight resolves it cleanly', async () => {
    const { dir, file } = await makeTmpHtml();
    const { client, mcpSetup } = await makePair();
    try {
      await client.callTool({ name: 'start_review', arguments: { file } });

      // Start next_comment without awaiting — it will block waiting for a comment.
      const nextCommentPromise = client.callTool({
        name: 'next_comment',
        arguments: {},
      });

      // Give the in-flight call a moment to reach the server and start waiting.
      await new Promise((resolve) => setTimeout(resolve, 20));

      // stop_review should close the queue, unblocking next_comment.
      const stopResult = await client.callTool({
        name: 'stop_review',
        arguments: {},
      });
      assert.ok(
        getText(stopResult).includes('stopped') || getText(stopResult).includes('No active'),
        `expected ok from stop_review, got: ${getText(stopResult)}`,
      );

      // The in-flight next_comment should resolve with "Review stopped."
      const nextResult = await nextCommentPromise;
      const text = getText(nextResult);
      assert.ok(
        text === 'Review stopped.' || text.includes('Review stopped'),
        `expected "Review stopped." from in-flight next_comment, got: ${text}`,
      );
    } finally {
      await mcpSetup.server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
