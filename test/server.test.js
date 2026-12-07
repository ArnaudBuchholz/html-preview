/**
 * test/server.test.js
 * Integration tests for the review server (Task 5).
 *
 * Each test spins up a fresh server against a temporary HTML file and
 * tears it down in a finally block so handles are always released.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createReviewServer } from '../src/core/server.js';

const BASE_HTML = '<html><body><p>Hello world</p></body></html>';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a tmp dir + HTML file, start a server, run fn, then close cleanly. */
async function withServer(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'html-review-srv-'));
  const file = join(dir, 'test.html');
  await writeFile(file, BASE_HTML, 'utf8');
  const server = await createReviewServer({ file, port: 0 });
  try {
    await fn(server, file);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Open an SSE connection and return helpers for reading events and closing.
 *
 * readUntil(str, timeoutMs) — buffers chunks until str is found, or throws on
 * timeout / stream end. Uses Promise.race so a blocked reader.read() does not
 * stall the test beyond the timeout.
 */
async function openSse(url, extraHeaders = {}) {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal, headers: extraHeaders });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  function readUntil(str, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timeout (${timeoutMs}ms) waiting for "${str}"`)),
        timeoutMs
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
          // Swallow AbortError — the connection was closed intentionally.
          if (err.name === 'AbortError') resolve(buffer);
          else reject(err);
        }
      }

      loop();
    });
  }

  async function close() {
    ctrl.abort();
    try {
      await reader.cancel();
    } catch {
      // May throw AbortError; that's fine.
    }
  }

  return { readUntil, close };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createReviewServer', () => {
  it('GET / returns injected HTML containing annotations store and engine', async () => {
    await withServer(async (server) => {
      const res = await fetch(server.url);
      assert.equal(res.status, 200);
      const contentType = res.headers.get('content-type') ?? '';
      assert.ok(contentType.includes('text/html'), `expected text/html, got: ${contentType}`);
      const html = await res.text();
      assert.ok(
        html.includes('<script id="annotations"'),
        'response should contain the annotations script tag'
      );
      // Engine HTML includes these identifiers from src/engine/index.js
      assert.ok(
        html.includes('ann-thread') || html.includes('ann-sel-popover'),
        'response should contain engine markup'
      );
    });
  });

  it('POST /comment persists to sidecar and queue.waitForNext yields the payload', async () => {
    await withServer(async (server, file) => {
      const payload = {
        threadId: 'thread-1',
        commentId: 'c-1',
        anchor: '#p-1',
        comment: 'This is a test comment',
        quote: 'Hello world',
        history: [],
      };

      // Register the queue waiter BEFORE posting so we don't miss it.
      const queuePromise = server.queue.waitForNext({ timeoutMs: 3000 });

      const res = await fetch(`${server.url}comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      // The sidecar file must have been written with the new annotation.
      const sidecarPath = `${file}.annotations.json`;
      const sidecar = JSON.parse(await readFile(sidecarPath, 'utf8'));
      assert.equal(sidecar.length, 1, 'sidecar should contain one annotation thread');
      assert.equal(sidecar[0].id, 'thread-1');
      assert.equal(sidecar[0].comments[0].text, 'This is a test comment');

      // The queue must resolve with the posted payload.
      const queued = await queuePromise;
      assert.ok('comment' in queued, 'queue result should have a "comment" key');
      assert.equal(queued.comment.threadId, 'thread-1');
    });
  });

  it('POST /reload delivers a reload event to a connected /events client', async () => {
    await withServer(async (server) => {
      const sse = await openSse(`${server.url}events`);
      try {
        // Start listening first, then trigger the event.
        const eventPromise = sse.readUntil('event: reload');

        await fetch(`${server.url}reload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ok: true }),
        });

        const received = await eventPromise;
        assert.ok(received.includes('event: reload'), 'SSE client should receive the reload event');
      } finally {
        await sse.close();
      }
    });
  });

  it('reconnect after a reload-while-disconnected emits a catch-up reload', async () => {
    await withServer(async (server) => {
      // A reload is broadcast while no client (or this client) was listening,
      // advancing the server's reload id past the client's Last-Event-ID.
      await fetch(`${server.url}reload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      // Reconnect with an older Last-Event-ID → catch-up reload must arrive.
      const sse = await openSse(`${server.url}events`, { 'Last-Event-ID': '-1' });
      try {
        const received = await sse.readUntil('event: reload');
        assert.ok(
          received.includes('event: reload'),
          'server should emit a catch-up reload when a reload happened while disconnected'
        );
      } finally {
        await sse.close();
      }
    });
  });

  it('quiet reconnect (no reload while away) does NOT force a reload', async () => {
    await withServer(async (server) => {
      // No reload has ever been broadcast; a transient reconnect must not nuke
      // the page (which would wipe a comment the reviewer is mid-typing).
      const sse = await openSse(`${server.url}events`, { 'Last-Event-ID': '5' });
      try {
        await assert.rejects(
          sse.readUntil('event: reload', 400),
          /Timeout/,
          'a quiet reconnect must not emit a reload event'
        );
      } finally {
        await sse.close();
      }
    });
  });

  it('POST /comment with a malformed body returns 400 (comment not silently lost)', async () => {
    await withServer(async (server) => {
      const res = await fetch(`${server.url}comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'this is not json',
      });
      assert.equal(res.status, 400, 'a non-JSON body must be rejected with 400, not crash with 500');
    });
  });

  it('POST /annotate merges sidecar annotations into the on-disk HTML file', async () => {
    await withServer(async (server, file) => {
      // Add a comment so the sidecar is populated.
      await fetch(`${server.url}comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadId: 'thread-ann',
          commentId: 'c-ann-1',
          anchor: '#p-1',
          comment: 'Merge test comment',
          quote: 'Hello world',
          history: [],
        }),
      });
      // Drain the queue entry before closing later.
      await server.queue.waitForNext({ timeoutMs: 500 });

      const annotateRes = await fetch(`${server.url}annotate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(annotateRes.status, 200);
      assert.deepEqual(await annotateRes.json(), { ok: true });

      // The HTML file on disk must now contain the merged annotation data.
      const htmlContent = await readFile(file, 'utf8');
      assert.ok(
        htmlContent.includes('<script id="annotations"'),
        'merged HTML should contain the annotations script tag'
      );
      assert.ok(
        htmlContent.includes('thread-ann'),
        'merged HTML should contain the annotation thread id'
      );
    });
  });

  // ── C2 regression: exactly one store tag after /annotate + GET / ──────────
  it('C2: GET / after /annotate yields exactly one annotations store tag with current data', async () => {
    await withServer(async (server) => {
      // Post a comment so the sidecar is non-empty.
      await fetch(`${server.url}comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadId: 'thread-c2',
          commentId: 'c-c2-1',
          anchor: '#p-1',
          comment: 'C2 test comment',
          quote: 'Hello world',
          history: [],
        }),
      });
      await server.queue.waitForNext({ timeoutMs: 500 });

      // /annotate writes the store into the HTML file on disk.
      await fetch(`${server.url}annotate`, { method: 'POST' });

      // GET / reads that modified file and must inject a fresh store.
      // The result must have EXACTLY ONE store tag, not two.
      const html = await (await fetch(server.url)).text();
      const matches = html.match(/<script\s+id="annotations"/g);
      assert.equal(
        matches?.length ?? 0,
        1,
        'GET / after /annotate should produce exactly one annotations store tag'
      );
      assert.ok(html.includes('thread-c2'), 'store tag must contain the saved annotation data');
    });
  });

  // ── I1 regression: SSE frames carry id: lines ─────────────────────────────
  it('I1: broadcast SSE frames include an id: line', async () => {
    await withServer(async (server) => {
      const sse = await openSse(`${server.url}events`);
      try {
        const eventPromise = sse.readUntil('event: reload', 2000);

        await fetch(`${server.url}reload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ok: true }),
        });

        const received = await eventPromise;
        assert.ok(/^id: \d+/m.test(received), 'SSE frames must carry an id: line');
      } finally {
        await sse.close();
      }
    });
  });

  // ── I3 regression: concurrent sidecar mutations do not clobber each other ──
  it('I3: two concurrent /comment POSTs both persist (no lost update)', async () => {
    await withServer(async (server, file) => {
      // Fire both requests concurrently — without the mutex one would overwrite the other.
      const [res1, res2] = await Promise.all([
        fetch(`${server.url}comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            threadId: 'thread-i3-a',
            commentId: 'c-i3-a',
            anchor: '#p-1',
            comment: 'Comment A',
            quote: 'Hello world',
            history: [],
          }),
        }),
        fetch(`${server.url}comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            threadId: 'thread-i3-b',
            commentId: 'c-i3-b',
            anchor: '#p-1',
            comment: 'Comment B',
            quote: 'Hello world',
            history: [],
          }),
        }),
      ]);

      assert.equal(res1.status, 200, 'first concurrent comment should succeed');
      assert.equal(res2.status, 200, 'second concurrent comment should succeed');

      // Both threads must be present in the sidecar — no lost update.
      const sidecarPath = `${file}.annotations.json`;
      const sidecar = JSON.parse(await readFile(sidecarPath, 'utf8'));
      assert.ok(
        sidecar.some((a) => a.id === 'thread-i3-a'),
        'thread-i3-a must be present in sidecar after concurrent write'
      );
      assert.ok(
        sidecar.some((a) => a.id === 'thread-i3-b'),
        'thread-i3-b must be present in sidecar after concurrent write'
      );
    });
  });

  it('POST /resolve removes the named thread from the sidecar and broadcasts reload', async () => {
    await withServer(async (server, file) => {
      // Seed a thread
      await fetch(`${server.url}comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadId: 'thread-resolve',
          commentId: 'c-resolve-1',
          anchor: '#p-1',
          comment: 'to be resolved',
          quote: 'Hello world',
          history: [],
        }),
      });
      await server.queue.waitForNext({ timeoutMs: 500 });

      const sse = await openSse(`${server.url}events`);
      try {
        const reloadPromise = sse.readUntil('event: reload', 2000);

        const res = await fetch(`${server.url}resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ threadId: 'thread-resolve' }),
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });

        await reloadPromise;

        const sidecar = JSON.parse(await readFile(`${file}.annotations.json`, 'utf8'));
        assert.ok(
          !sidecar.some((a) => a.id === 'thread-resolve'),
          'resolved thread must not be in the sidecar'
        );
      } finally {
        await sse.close();
      }
    });
  });

  it('POST /resolve with unknown threadId returns ok:true (no-op)', async () => {
    await withServer(async (server) => {
      const res = await fetch(`${server.url}resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: 'does-not-exist' }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
    });
  });

  it('POST /resolve with unknown threadId does not broadcast a reload event', async () => {
    await withServer(async (server) => {
      const sse = await openSse(`${server.url}events`);
      try {
        await fetch(`${server.url}resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ threadId: 'does-not-exist' }),
        });

        await assert.rejects(
          sse.readUntil('event: reload', 300),
          /Timeout/,
          'an unknown threadId must not broadcast a reload event'
        );
      } finally {
        await sse.close();
      }
    });
  });
});
