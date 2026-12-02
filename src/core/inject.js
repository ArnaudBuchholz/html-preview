/**
 * src/core/inject.js
 * HTML page injection for html-review.
 *
 * Builds a final HTML page by injecting the annotations data store and the
 * annotation engine immediately before the last </body> tag, or at the end
 * of the document when no </body> is present.
 */

import { buildAnnotationsScriptTag, ANNOTATIONS_SCRIPT_RE } from './annotations.js';

/**
 * @typedef {{ id: string, anchor: string, comments: { id: string, text: string, date: string }[] }} Annotation
 */

/**
 * Inject the annotations store and engine HTML into `rawHtml`.
 *
 * - The store tag is built via `buildAnnotationsScriptTag` (single source of truth).
 * - Both store and engine are inserted immediately before the last `</body>`.
 * - When there is no `</body>`, both are appended at the end of the document.
 *
 * @param {string} rawHtml   - The original HTML document string.
 * @param {Annotation[]} anns - Annotations to embed in the store tag.
 * @param {string} engine     - The annotation engine HTML string (produced by Task 4).
 * @returns {string}          - The modified HTML string.
 */
export function buildPage(rawHtml, anns, engine) {
  // Strip any pre-existing annotations store (from a previous /annotate save)
  // before injecting the fresh one — prevents duplicate store tags on reload.
  const cleanHtml = rawHtml.replace(ANNOTATIONS_SCRIPT_RE, '');

  const store = buildAnnotationsScriptTag(anns);
  const injection = store + engine;

  const lastBodyClose = cleanHtml.lastIndexOf('</body>');
  if (lastBodyClose !== -1) {
    return (
      cleanHtml.slice(0, lastBodyClose) +
      injection +
      cleanHtml.slice(lastBodyClose)
    );
  }

  // No </body> — append at the end of the document.
  return cleanHtml + injection;
}
