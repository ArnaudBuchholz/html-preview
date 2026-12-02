/**
 * CommentQueue — in-memory FIFO queue with bounded-wait pull.
 *
 * Single in-flight waiter model: at most one caller may be blocked in
 * waitForNext at any time (sufficient for the MCP tool use case).
 */
export class CommentQueue {
  #buffer = [];
  #pendingResolver = null;
  #pendingTimer = null;

  /**
   * Push a comment onto the queue.
   * If a waiter is blocked, resolve it immediately (no-buffer path).
   * Otherwise append to the buffer.
   * @param {object} comment
   */
  push(comment) {
    if (this.#pendingResolver) {
      clearTimeout(this.#pendingTimer);
      this.#pendingTimer = null;
      const resolve = this.#pendingResolver;
      this.#pendingResolver = null;
      resolve({ comment });
    } else {
      this.#buffer.push(comment);
    }
  }

  /**
   * Wait up to timeoutMs for the next comment.
   * @param {{ timeoutMs: number }} opts
   * @returns {Promise<{ comment: object } | { pending: true } | { closed: true }>}
   */
  waitForNext({ timeoutMs }) {
    if (this.#buffer.length > 0) {
      return Promise.resolve({ comment: this.#buffer.shift() });
    }
    // Defend the single-waiter model: if a prior waiter is still blocked,
    // release it with { pending: true } (and clear its timer) before taking
    // over, so it resolves cleanly — "call next_comment again" — instead of
    // hanging forever with a leaked timer.
    if (this.#pendingResolver) {
      clearTimeout(this.#pendingTimer);
      const prev = this.#pendingResolver;
      this.#pendingResolver = null;
      this.#pendingTimer = null;
      prev({ pending: true });
    }
    return new Promise((resolve) => {
      this.#pendingResolver = resolve;
      this.#pendingTimer = setTimeout(() => {
        this.#pendingResolver = null;
        this.#pendingTimer = null;
        resolve({ pending: true });
      }, timeoutMs);
    });
  }

  /**
   * Close the queue; resolves any in-flight waiter with { closed: true }.
   */
  close() {
    if (this.#pendingResolver) {
      clearTimeout(this.#pendingTimer);
      this.#pendingTimer = null;
      const resolve = this.#pendingResolver;
      this.#pendingResolver = null;
      resolve({ closed: true });
    }
  }
}
