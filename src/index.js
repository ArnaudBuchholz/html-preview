/**
 * src/index.js
 * Public library entry point for html-review.
 *
 * Re-exports the two top-level factory functions so consumers can use
 * the annotation/HTTP core or the full MCP layer independently:
 *
 *   import { createReviewServer } from 'html-review';          // HTTP core only
 *   import { createMcpServer }    from 'html-review';          // MCP + HTTP core
 */

export { createReviewServer } from './core/server.js';
export { createMcpServer } from './mcp/server.js';
