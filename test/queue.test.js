import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CommentQueue } from '../src/core/queue.js';

describe('CommentQueue', () => {
  it('push before waitForNext resolves with that comment', async () => {
    const q = new CommentQueue();
    const comment = { text: 'hello' };
    q.push(comment);
    const result = await q.waitForNext({ timeoutMs: 100 });
    assert.deepEqual(result, { comment });
  });

  it('waitForNext first, then push resolves with the comment', async () => {
    const q = new CommentQueue();
    const comment = { text: 'async push' };
    const p = q.waitForNext({ timeoutMs: 200 });
    // push after a tick so the waiter is registered first
    setImmediate(() => q.push(comment));
    const result = await p;
    assert.deepEqual(result, { comment });
  });

  it('two pushes then two waitForNexts returns in FIFO order', async () => {
    const q = new CommentQueue();
    const a = { text: 'first' };
    const b = { text: 'second' };
    q.push(a);
    q.push(b);
    const r1 = await q.waitForNext({ timeoutMs: 100 });
    const r2 = await q.waitForNext({ timeoutMs: 100 });
    assert.deepEqual(r1, { comment: a });
    assert.deepEqual(r2, { comment: b });
  });

  it('waitForNext with no push resolves { pending: true } after timeout', async () => {
    const q = new CommentQueue();
    const start = Date.now();
    const result = await q.waitForNext({ timeoutMs: 20 });
    const elapsed = Date.now() - start;
    assert.deepEqual(result, { pending: true });
    // allow generous tolerance: timeout fires ≥ timeoutMs, not far beyond
    assert.ok(elapsed >= 15, `elapsed ${elapsed}ms was too short`);
    assert.ok(elapsed < 200, `elapsed ${elapsed}ms was too long`);
  });

  it('close while waitForNext is pending resolves { closed: true }', async () => {
    const q = new CommentQueue();
    const p = q.waitForNext({ timeoutMs: 5000 });
    setImmediate(() => q.close());
    const result = await p;
    assert.deepEqual(result, { closed: true });
  });

  it('a second waitForNext releases the first with { pending: true } (no orphaned waiter)', async () => {
    const q = new CommentQueue();
    const first = q.waitForNext({ timeoutMs: 5000 });
    // Second waiter arrives before the first resolves.
    const second = q.waitForNext({ timeoutMs: 5000 });
    // The first must not hang forever — it resolves pending so the caller retries.
    assert.deepEqual(await first, { pending: true });
    // The second waiter is the live one and receives the comment.
    const comment = { text: 'to the live waiter' };
    q.push(comment);
    assert.deepEqual(await second, { comment });
    // Cleanly closeable with nothing left dangling.
    q.close();
  });
});
