/**
 * src/core/annotations.js
 * Annotation sidecar + data model for html-review.
 *
 * Annotation = { id: string, anchor: string, comments: { id, text, date }[] }
 */

import { readFile, writeFile } from 'node:fs/promises';

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/**
 * Returns the sidecar file path for a given HTML file.
 * e.g. "report.html" → "report.html.annotations.json"
 * @param {string} htmlFile
 * @returns {string}
 */
export function sidecarPath(htmlFile) {
  return `${htmlFile}.annotations.json`;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/**
 * Load annotations from the sidecar file next to `htmlFile`.
 * Returns [] if the file is missing or cannot be parsed.
 * @param {string} htmlFile
 * @returns {Promise<Annotation[]>}
 */
export async function loadAnnotations(htmlFile) {
  try {
    const raw = await readFile(sidecarPath(htmlFile), 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

/**
 * Persist `anns` to the sidecar file next to `htmlFile`.
 * @param {string} htmlFile
 * @param {Annotation[]} anns
 * @returns {Promise<void>}
 */
export async function saveAnnotations(htmlFile, anns) {
  await writeFile(sidecarPath(htmlFile), JSON.stringify(anns, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// Mutation helpers (pure — return new arrays, do not mutate)
// ---------------------------------------------------------------------------

/**
 * Add a comment to a thread, creating the thread if it does not exist.
 * Idempotent: if `commentId` already exists in the thread, the array is
 * returned unchanged.
 *
 * @param {Annotation[]} anns
 * @param {{ threadId: string, commentId: string, anchor: string, text: string, date: string }} opts
 * @returns {Annotation[]}
 */
export function addComment(anns, { threadId, commentId, anchor, text, date }) {
  const existing = anns.find((a) => a.id === threadId);

  if (!existing) {
    // New thread
    return [
      ...anns,
      { id: threadId, anchor, comments: [{ id: commentId, text, date }] },
    ];
  }

  // Thread exists — check for duplicate commentId (idempotent)
  if (existing.comments.some((c) => c.id === commentId)) {
    return anns;
  }

  // Append comment to existing thread
  return anns.map((a) =>
    a.id === threadId
      ? { ...a, comments: [...a.comments, { id: commentId, text, date }] }
      : a
  );
}

/**
 * Append a reply (typically with an `ai_` prefixed id) to an existing thread.
 * No-op if the thread does not exist.
 *
 * @param {Annotation[]} anns
 * @param {{ threadId: string, replyId: string, text: string, date: string }} opts
 * @returns {Annotation[]}
 */
export function addReply(anns, { threadId, replyId, text, date }) {
  return anns.map((a) =>
    a.id === threadId
      ? { ...a, comments: [...a.comments, { id: replyId, text, date }] }
      : a
  );
}

/**
 * Remove a thread by id. Returns the array unchanged if the thread is not found.
 *
 * @param {Annotation[]} anns
 * @param {string} threadId
 * @returns {Annotation[]}
 */
export function removeThread(anns, threadId) {
  return anns.filter((a) => a.id !== threadId);
}

// ---------------------------------------------------------------------------
// HTML injection
// ---------------------------------------------------------------------------

/** The script tag id used for the annotations store. */
const ANNOTATIONS_SCRIPT_ID = 'annotations';

/**
 * Build the `<script id="annotations" …>` tag string from an annotations array.
 * This is the single source of truth for that tag — reused by mergeIntoHtml
 * and available to other modules (e.g. buildPage).
 *
 * @param {Annotation[]} anns
 * @returns {string}
 */
export function buildAnnotationsScriptTag(anns) {
  // Escape '<' as its JSON unicode escape so a comment containing the literal
  // "</script>" cannot terminate the script element and inject markup
  // (stored-XSS guard). '<' parses back to '<' via JSON.parse, so the
  // store still round-trips unchanged.
  const json = JSON.stringify(anns).replace(/</g, '\\u003c');
  return `<script id="${ANNOTATIONS_SCRIPT_ID}" type="application/json">${json}</script>`;
}

/** Regex that matches an existing annotations script tag (including its content). */
export const ANNOTATIONS_SCRIPT_RE = /<script\s+id="annotations"[^>]*>[\s\S]*?<\/script>/;

/**
 * Inject or replace the `<script id="annotations">` store in an HTML string.
 *
 * - If the tag already exists it is replaced in-place.
 * - If not, the tag is appended before `</body>` when present, or appended to
 *   the end of the string as a fallback.
 *
 * @param {string} html
 * @param {Annotation[]} anns
 * @returns {string}
 */
export function mergeIntoHtml(html, anns) {
  const tag = buildAnnotationsScriptTag(anns);

  // Strip any existing store (empty replacement is safe), then insert the
  // fresh tag by slicing — never via String.replace with `tag` as the
  // replacement, because comment text can contain `$&`/`$1`/`$$` sequences
  // that String.replace would expand and corrupt the document.
  const clean = html.replace(ANNOTATIONS_SCRIPT_RE, '');

  // Insert before the LAST </body> (matching inject.js/buildPage), so the two
  // code paths agree on placement even when the document contains an earlier
  // literal </body> (e.g. inside a code example).
  const lastBodyClose = clean.lastIndexOf('</body>');
  if (lastBodyClose !== -1) {
    return clean.slice(0, lastBodyClose) + tag + clean.slice(lastBodyClose);
  }

  return clean + tag;
}
