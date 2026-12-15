/**
 * src/mcp/server.js
 * MCP server (stdio) exposing the five html-review tools.
 *
 * Usage:
 *   import { createMcpServer } from './src/mcp/server.js';
 *   const { server, connect } = createMcpServer({ waitMs: 25000 });
 *   const transport = new StdioServerTransport();
 *   await connect(transport);
 */

import { stat } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createReviewServer } from '../core/server.js';

/**
 * Create the MCP server with the five html-review tools.
 *
 * @param {{ waitMs?: number }} [options]
 *   waitMs — bounded wait passed to queue.waitForNext.
 *   Default: 25000 (provisional; validated against real harness tool-call timeouts in Task 7).
 *   Pass a small value (e.g. 50) in tests so the suite is fast.
 *
 * @returns {{ server: McpServer, connect(transport: Transport): Promise<void> }}
 */
export function createMcpServer(options = {}) {
  // waitMs: 25000 is provisional and validated against real harness tool-call timeouts in Task 7.
  const waitMs = options.waitMs ?? 25000;

  /** @type {{ url: string, port: number, queue, broadcast, postReply, close } | null} */
  let activeReview = null;

  /** The file path of the active review (needed to include in comment payloads). */
  let activeFile = null;

  /** The mtime (ms) of the HTML file at the time of the last next_comment call. null = fresh session. */
  let lastCommentFileMtime = null;

  const server = new McpServer({
    name: 'html-review',
    version: '1.0.0',
  });

  // ── start_review ─────────────────────────────────────────────────────────────
  server.registerTool(
    'start_review',
    {
      description:
        'Start a review session for an HTML file. Returns the URL to open in a browser. ' +
        'Once the browser is open, call next_comment repeatedly to receive comments from reviewers.',
      inputSchema: {
        file: z.string().describe('Absolute path to the HTML file to review'),
        port: z
          .number()
          .int()
          .optional()
          .describe('Port to listen on (default: an ephemeral free port)'),
        hostname: z
          .string()
          .optional()
          .describe(
            'Interface to bind (default 127.0.0.1; use 0.0.0.0 to accept non-local connections, e.g. in a container/sandbox)',
          ),
      },
    },
    async ({ file, port, hostname }) => {
      if (activeReview) {
        return {
          content: [
            {
              type: 'text',
              text:
                `Review already active at ${activeReview.url}. ` +
                'Call next_comment to receive comments.',
            },
          ],
        };
      }
      activeReview = await createReviewServer({ file, port, hostname });
      activeFile = file;
      lastCommentFileMtime = null;
      return {
        content: [
          {
            type: 'text',
            text:
              `Review server started at ${activeReview.url}\n\n` +
              'Open this URL in a browser to view and annotate the HTML file. ' +
              'Then call next_comment repeatedly to receive comments from reviewers.',
          },
        ],
      };
    },
  );

  // ── next_comment ─────────────────────────────────────────────────────────────
  server.registerTool(
    'next_comment',
    {
      description:
        'Wait for the next comment from a reviewer. ' +
        'Returns the comment payload (threadId, commentId, anchor, comment, quote, file) plus ' +
        'fileChangedSinceLastComment — a best-effort hint based on file mtime: re-read the HTML only when true. ' +
        'history is omitted by default since it is already in your context window; pass full: true if your context was compacted. ' +
        'Returns "call next_comment again" if none arrived yet. ' +
        'Call repeatedly until stop_review is called.',
      inputSchema: {
        full: z
          .boolean()
          .optional()
          .describe(
            'Pass true if your context was compacted; restores history and file without the fileChangedSinceLastComment flag.',
          ),
      },
    },
    async ({ full } = {}) => {
      if (!activeReview) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active review. Call start_review first.',
            },
          ],
        };
      }
      const result = await activeReview.queue.waitForNext({ timeoutMs: waitMs });

      if (result.pending) {
        // Timeout: no comment arrived within waitMs.
        return {
          content: [
            { type: 'text', text: 'No comment yet — call next_comment again.' },
          ],
        };
      }

      if (result.closed) {
        // stop_review was called while this was blocked — resolve cleanly.
        return {
          content: [{ type: 'text', text: 'Review stopped.' }],
        };
      }

      // A comment arrived: build the payload.
      // Signal to the browser that the LLM is now working on this comment.
      activeReview.broadcast('llm-status', { working: true });

      // Determine whether the HTML file changed since the last comment.
      // Note: this stat runs (and updates lastCommentFileMtime) even when full:true is
      // requested — a compacted-context agent re-reads the file, so the next default
      // call correctly sees "unchanged" if nothing touched the file in between.
      let fileChangedSinceLastComment = true;
      try {
        const { mtimeMs } = await stat(activeFile);
        fileChangedSinceLastComment = lastCommentFileMtime === null || mtimeMs !== lastCommentFileMtime;
        lastCommentFileMtime = mtimeMs;
      } catch {
        // File unreadable: default to true so agent re-reads rather than trusting stale context.
        lastCommentFileMtime = null;
      }

      const { history: _history, ...commentWithoutHistory } = result.comment;
      const payload = full
        ? { ...result.comment, file: activeFile }
        : { ...commentWithoutHistory, file: activeFile, fileChangedSinceLastComment };
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload),
          },
        ],
      };
    },
  );

  // ── post_reply ────────────────────────────────────────────────────────────────
  server.registerTool(
    'post_reply',
    {
      description:
        'Post an AI reply to a comment thread. ' +
        'The server writes the sidecar; the agent must never write it directly.',
      inputSchema: {
        threadId: z.string().describe('The thread ID to reply to'),
        text: z.string().describe('The reply text to post'),
      },
    },
    async ({ threadId, text }) => {
      if (!activeReview) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active review. Call start_review first.',
            },
          ],
        };
      }
      await activeReview.postReply({ threadId, text });
      return {
        content: [{ type: 'text', text: `Reply posted to thread ${threadId}.` }],
      };
    },
  );

  // ── reload ────────────────────────────────────────────────────────────────────
  server.registerTool(
    'reload',
    {
      description:
        'Broadcast a reload event to all connected browsers, optionally with a toast notification.',
      inputSchema: {
        toast: z
          .string()
          .optional()
          .describe('Optional toast message to display in the browser'),
      },
    },
    async ({ toast } = {}) => {
      if (!activeReview) {
        return {
          content: [
            {
              type: 'text',
              text: 'No active review. Call start_review first.',
            },
          ],
        };
      }
      activeReview.broadcast('llm-status', { working: false });
      activeReview.broadcast('reload', { at: new Date().toISOString() });
      if (toast) {
        activeReview.broadcast('toast', { message: toast });
      }
      return {
        content: [{ type: 'text', text: 'Reload broadcast sent.' }],
      };
    },
  );

  // ── stop_review ───────────────────────────────────────────────────────────────
  server.registerTool(
    'stop_review',
    {
      description:
        'Stop the current review session and close the server. ' +
        'Any in-flight next_comment call will resolve cleanly with "Review stopped."',
      inputSchema: {},
    },
    async () => {
      if (!activeReview) {
        return {
          content: [{ type: 'text', text: 'No active review.' }],
        };
      }
      const review = activeReview;
      activeReview = null;
      activeFile = null;
      lastCommentFileMtime = null;
      review.broadcast('llm-status', { working: false });
      await review.close();
      return {
        content: [{ type: 'text', text: 'Review stopped.' }],
      };
    },
  );

  return {
    server,
    /**
     * Attach to a transport and start listening.
     * @param {import('@modelcontextprotocol/sdk/shared/transport.js').Transport} transport
     * @returns {Promise<void>}
     */
    connect(transport) {
      return server.connect(transport);
    },
  };
}
