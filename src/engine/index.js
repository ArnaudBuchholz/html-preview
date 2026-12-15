/**
 * src/engine/index.js
 * Annotation engine assembler.
 *
 * Reads engine.css and engine.client.js from disk (via import.meta.url) and
 * returns a single HTML string containing:
 *   <style>…</style>  — the engine styles
 *   markup            — selection popover, thread sidebar, save bar, toast container
 *   <script>…</script> — the engine IIFE (browser-side logic)
 *
 * This string is injected before </body> by src/core/inject.js (buildPage).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Assemble and return the annotation engine HTML string.
 *
 * @returns {string}
 */
export function engineHtml() {
  const css = readFileSync(join(__dirname, 'engine.css'), 'utf-8');
  const js  = readFileSync(join(__dirname, 'engine.client.js'), 'utf-8');

  return (
    `<style>${css}</style>\n` +

    '<!-- ── Selection popover ── -->\n' +
    '<div id="ann-sel-popover">💬 Comment on selection</div>\n\n' +

    '<!-- ── Thread sidebar ── -->\n' +
    '<div id="ann-thread">\n' +
    '  <div id="ann-thread-header">\n' +
    '    <span id="ann-thread-title">Comments</span>\n' +
    '    <button id="ann-thread-resolve" title="Resolve thread">Resolve</button>\n' +
    '    <button id="ann-thread-close" title="Close">✕</button>\n' +
    '  </div>\n' +
    '  <div id="ann-thread-quote"></div>\n' +
    '  <div id="ann-thread-list"></div>\n' +
    '  <div id="ann-thread-compose">\n' +
    '    <textarea id="ann-compose-text" placeholder="Add a comment… (Ctrl+Enter to save)"></textarea>\n' +
    '    <div class="ann-compose-row">\n' +
    '      <button class="ann-btn ann-btn-cancel" id="ann-compose-cancel">Cancel</button>\n' +
    '      <button class="ann-btn ann-btn-save"   id="ann-compose-save">Save</button>\n' +
    '    </div>\n' +
    '  </div>\n' +
    '</div>\n\n' +

    '<!-- ── Save bar ── -->\n' +
    '<div id="ann-save-bar">\n' +
    '  <span>Unsaved annotations</span>\n' +
    '  <button id="ann-save-btn">Save annotations</button>\n' +
    '  <span id="ann-save-msg">✓ Saved</span>\n' +
    '</div>\n\n' +

    '<!-- ── Toast container ── -->\n' +
    '<div id="ann-toast-container"></div>\n\n' +

    '<!-- ── LLM status banner ── -->\n' +
    '<div id="ann-llm-status">🤖 AI is working on your document…<span id="ann-llm-reload-note"> Close this thread to reload.</span></div>\n\n' +

    '<!-- ── Comments overlay FAB ── -->\n' +
    '<button id="ann-overlay-btn" title="All comments">💬 <span id="ann-overlay-count"></span></button>\n\n' +

    '<!-- ── Comments overlay panel ── -->\n' +
    '<div id="ann-overlay">\n' +
    '  <div id="ann-overlay-header">\n' +
    '    <span>All Comments</span>\n' +
    '    <button id="ann-overlay-close" title="Close">✕</button>\n' +
    '  </div>\n' +
    '  <div id="ann-overlay-list"></div>\n' +
    '</div>\n\n' +

    `<script>${js}</script>\n`
  );
}
