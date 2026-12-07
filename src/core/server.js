/**
 * src/core/server.js
 * HTTP + SSE review server for html-review.
 *
 * Uses `reserve` to handle all routes. Exposes:
 *   createReviewServer({ file, port? }) -> Promise<ReviewServer>
 *
 * ReviewServer = { url, port, queue, broadcast(event, data), postReply({ threadId, text }), close() }
 */

import { readFile, writeFile } from 'node:fs/promises';
import { serve, body } from 'reserve';
import {
  loadAnnotations,
  saveAnnotations,
  addComment,
  addReply,
  removeThread,
  mergeIntoHtml,
} from './annotations.js';
import { buildPage } from './inject.js';
import { CommentQueue } from './queue.js';
import { engineHtml } from '../engine/index.js';

/**
 * Create and start the review server.
 *
 * @param {{ file: string, port?: number, hostname?: string }} opts
 * @returns {Promise<ReviewServer>}
 */
export async function createReviewServer({ file, port = 0, hostname = '127.0.0.1' }) {
  const queue = new CommentQueue();
  const sseClients = new Set();

  // Incrementing event id for SSE frames — lets browsers track lastEventId
  // and send Last-Event-ID on reconnect, triggering the reload branch below.
  let sseEventId = 0;

  // The id of the most recent 'reload' frame. A reconnecting client is told to
  // reload only when a reload happened while it was gone (lastReloadId beyond
  // its Last-Event-ID), so a transient blip no longer blows away an in-progress
  // comment the reviewer is typing.
  let lastReloadId = -1;

  // Promise-tail mutex: serialises all sidecar load→mutate→save sequences so
  // concurrent requests cannot clobber each other (I3 fix).
  let mutationChain = Promise.resolve();
  function serializedMutation(fn) {
    const next = mutationChain.then(fn);
    // Keep the chain alive even if fn rejects, so subsequent mutations proceed.
    mutationChain = next.then(() => {}, () => {});
    return next;
  }

  /** Send an SSE frame to every connected /events client. */
  function broadcast(event, data) {
    const id = sseEventId++;
    if (event === 'reload') lastReloadId = id;
    const payload = `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        // Client may have disconnected between the check and the write.
        sseClients.delete(res);
      }
    }
  }

  // Build engine once at startup (reads files synchronously).
  const engine = engineHtml();

  const serverObj = serve({
    port,
    hostname,
    mappings: [
      // ── GET / ─────────────────────────────────────────────────────────────
      {
        match: /^\/$/,
        method: 'GET',
        custom: async (req, res) => {
          const rawHtml = await readFile(file, 'utf8');
          const anns = await loadAnnotations(file);
          const html = buildPage(rawHtml, anns, engine);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        },
      },

      // ── GET /events (SSE) ─────────────────────────────────────────────────
      // 'exclude-from-holding-list' tells reserve not to block server.close()
      // on this long-lived request; we manage its lifecycle ourselves.
      {
        match: /^\/events$/,
        method: 'GET',
        'exclude-from-holding-list': true,
        custom: (req, res) =>
          new Promise((resolve) => {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            });
            // Initial flush with an id so the browser stores a last-event-id
            // and will send it on reconnect.
            res.write(`id: ${sseEventId++}\n\n`);
            sseClients.add(res);

            // Reconnect support: only tell the browser to reload if a reload
            // was broadcast while it was disconnected (a reload frame with an id
            // beyond the client's Last-Event-ID). A quiet reconnect emits
            // nothing, preserving any comment the reviewer is mid-typing.
            const lastSeen = Number(req.headers['last-event-id']);
            if (Number.isFinite(lastSeen) && lastReloadId > lastSeen) {
              res.write(`id: ${sseEventId++}\nevent: reload\ndata: {}\n\n`);
            }

            req.on('close', () => {
              sseClients.delete(res);
              // End the response so reserve marks the request as complete.
              if (!res.writableEnded) res.end();
              resolve();
            });
          }),
      },

      // ── POST /comment ─────────────────────────────────────────────────────
      {
        match: /^\/comment$/,
        method: 'POST',
        custom: async (req, res) => {
          let payload;
          try {
            // reserve auto-parses an application/json body; await the body
            // promise itself (not .text()/.json(), which would leave reserve's
            // eager parse promise unhandled) so a malformed body rejects into
            // this catch instead of crashing with an unhandled rejection.
            payload = await body(req);
            if (!payload || typeof payload !== 'object' || Buffer.isBuffer(payload)) {
              throw new Error('body is not a JSON object');
            }
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'invalid JSON body' }));
            return;
          }
          const { threadId, commentId, anchor, comment } = payload;
          const date = new Date().toISOString();
          await serializedMutation(async () => {
            let anns = await loadAnnotations(file);
            anns = addComment(anns, { threadId, commentId, anchor, text: comment, date });
            await saveAnnotations(file, anns);
          });
          // Notify any waiting next_comment MCP tool call.
          queue.push(payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        },
      },

      // ── POST /reload ──────────────────────────────────────────────────────
      {
        match: /^\/reload$/,
        method: 'POST',
        custom: async (req, res) => {
          let payload = {};
          try {
            const parsed = await body(req);
            if (parsed && typeof parsed === 'object' && !Buffer.isBuffer(parsed)) {
              payload = parsed;
            }
          } catch {
            // Body may be empty or non-JSON; treat as {}.
          }
          const { toast, ...rest } = payload;
          broadcast('reload', rest);
          if (toast) broadcast('toast', { message: toast });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        },
      },

      // ── POST /resolve ─────────────────────────────────────────────────────────
      {
        match: /^\/resolve$/,
        method: 'POST',
        custom: async (req, res) => {
          let payload = {};
          try {
            const parsed = await body(req);
            if (parsed && typeof parsed === 'object' && !Buffer.isBuffer(parsed)) payload = parsed;
          } catch { /* treat as {} */ }
          const { threadId } = payload;
          if (threadId) {
            let changed = false;
            await serializedMutation(async () => {
              let anns = await loadAnnotations(file);
              if (anns.some(a => a.id === threadId)) {
                anns = removeThread(anns, threadId);
                await saveAnnotations(file, anns);
                changed = true;
              }
            });
            if (changed) broadcast('reload', {});
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        },
      },

      // ── POST /annotate ────────────────────────────────────────────────────
      {
        match: /^\/annotate$/,
        method: 'POST',
        custom: async (req, res) => {
          // Re-read + re-merge from the authoritative sidecar; never trust the
          // posted body for annotation content.
          await serializedMutation(async () => {
            const rawHtml = await readFile(file, 'utf8');
            const anns = await loadAnnotations(file);
            const merged = mergeIntoHtml(rawHtml, anns);
            await writeFile(file, merged, 'utf8');
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        },
      },

      // ── Catch-all 404 ─────────────────────────────────────────────────────
      { status: 404 },
    ],
  });

  return new Promise((resolve, reject) => {
    serverObj
      .on('ready', ({ url, port: actualPort }) => {
        resolve({
          url,
          port: actualPort,
          queue,
          broadcast,

          /**
           * Write an AI reply to an existing thread and broadcast reload.
           * This is how the MCP post_reply tool writes replies — the agent
           * never writes the sidecar directly.
           */
          async postReply({ threadId, text }) {
            const replyId = `ai_${Date.now()}`;
            const date = new Date().toISOString();
            await serializedMutation(async () => {
              let anns = await loadAnnotations(file);
              anns = addReply(anns, { threadId, replyId, text, date });
              await saveAnnotations(file, anns);
            });
            broadcast('reload', {});
          },

          /**
           * Shut down the server cleanly.
           * - Closes the queue (unblocks any pending waitForNext).
           * - Ends all open SSE connections.
           * - Closes the HTTP server (force-destroys remaining sockets).
           */
          async close() {
            queue.close();
            for (const res of sseClients) {
              try {
                res.end();
              } catch {
                // ignore already-closed responses
              }
            }
            sseClients.clear();
            // With 'exclude-from-holding-list' on the SSE mapping, reserve
            // does not wait for SSE requests; force: true destroys any
            // remaining sockets immediately.
            await serverObj.close({ force: true });
          },
        });
      })
      .on('error', (event) => {
        const err =
          event.reason instanceof Error
            ? event.reason
            : new Error(String(event.reason ?? 'Server failed to start'));
        reject(err);
      });
  });
}
