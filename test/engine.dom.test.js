/**
 * test/engine.dom.test.js
 * DOM-level tests for browser render behaviour (C1 and I2).
 *
 * Loads engine.client.js into a jsdom document and exercises:
 *  C1 — id-based AI-vs-reviewer detection (ai_ prefix → renderMd + AI styling + no delete btn)
 *  I2 — toast handler parses JSON and shows .message, not raw JSON string
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENGINE_SCRIPT = readFileSync(
  join(__dirname, '../src/engine/engine.client.js'),
  'utf8'
);

// ---------------------------------------------------------------------------
// DOM fixture helper
// ---------------------------------------------------------------------------

/**
 * Build a minimal JSDOM document with all elements the engine IIFE needs,
 * then evaluate the engine script inside it.
 *
 * @param {object[]} annotations  - Annotation objects to seed the store with.
 * @param {string}   hash         - Optional URL hash (without #) to open a thread.
 * @returns {{ dom: JSDOM, getEventSource: () => MockEventSource }}
 */
function makeDOM(annotations, hash = '') {
  const storeJson = JSON.stringify(annotations);
  const url = hash ? `http://localhost/#ann-${hash}` : 'http://localhost/';

  const html = `<!DOCTYPE html>
<html><body>
<p>Hello world</p>
<script id="annotations" type="application/json">${storeJson}</script>
<div id="ann-sel-popover"></div>
<div id="ann-thread">
  <div id="ann-thread-header">
    <span id="ann-thread-title">Comments</span>
    <button id="ann-thread-resolve">Resolve</button>
    <button id="ann-thread-close">✕</button>
  </div>
  <div id="ann-thread-quote"></div>
  <div id="ann-thread-list"></div>
  <div id="ann-thread-compose">
    <textarea id="ann-compose-text" placeholder="Add a comment…"></textarea>
    <div class="ann-compose-row">
      <button id="ann-compose-cancel">Cancel</button>
      <button id="ann-compose-save">Save</button>
    </div>
  </div>
</div>
<div id="ann-save-bar">
  <span>Unsaved annotations</span>
  <button id="ann-save-btn">Save annotations</button>
  <span id="ann-save-msg">✓ Saved</span>
</div>
<div id="ann-toast-container"></div>
<button id="ann-overlay-btn"><span id="ann-overlay-count"></span></button>
<div id="ann-overlay">
  <div id="ann-overlay-header">
    <span>All Comments</span>
    <button id="ann-overlay-close">✕</button>
  </div>
  <div id="ann-overlay-list"></div>
</div>
<div id="ann-llm-status"><span id="ann-llm-reload-note"> A page reload is waiting.</span></div>
</body></html>`;

  const dom = new JSDOM(html, {
    url,
    // 'dangerously' lets us eval scripts that touch the DOM
    runScripts: 'dangerously',
  });

  // ── Mock EventSource ──
  // The engine calls new EventSource('/events') during connectSSE().
  // We capture the instance so tests can dispatch synthetic events.
  let capturedEs = null;
  dom.window.EventSource = class MockEventSource {
    constructor(src) {
      this._src = src;
      this._listeners = new Map();
      capturedEs = this;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    /** Dispatch a synthetic event to all registered listeners of `type`. */
    dispatch(type, data) {
      const fns = this._listeners.get(type) ?? [];
      const eventData =
        typeof data === 'string' ? data : JSON.stringify(data);
      fns.forEach((fn) => fn({ type, data: eventData }));
    }
  };

  // ── Mock fetch ── (no-op; we don't want real HTTP in unit tests)
  dom.window.fetch = async () => ({ ok: true });

  // ── Mock requestAnimationFrame ── (jsdom doesn't implement it)
  dom.window.requestAnimationFrame = (fn) => fn();

  // Run the engine IIFE; this also calls connectSSE() and checkUrlHash().
  dom.window.eval(ENGINE_SCRIPT);

  return { dom, getEventSource: () => capturedEs };
}

// ---------------------------------------------------------------------------
// C1: id-based AI detection in renderThread
// ---------------------------------------------------------------------------

test('C1: comment with ai_ id renders with ann-item-ai class and no delete button', () => {
  const annotations = [
    {
      id: 'thread-c1',
      anchor: null,
      comments: [
        { id: 'ai_1234', text: 'AI reply **here**', date: '2026-01-01' },
        { id: 'r5678', text: 'Reviewer comment', date: '2026-01-01' },
      ],
    },
  ];

  // Open the thread via URL hash on initialisation.
  const { dom } = makeDOM(annotations, 'thread-c1');
  const list = dom.window.document.getElementById('ann-thread-list');

  // ── AI comment ──
  const aiItem = list.querySelector('.ann-item-ai');
  assert.ok(aiItem, 'ai_ comment should have class ann-item-ai');
  assert.equal(
    aiItem.querySelector('.ann-item-del'),
    null,
    'AI comment must not have a delete button'
  );

  // The AI text should be rendered as markdown HTML (renderMd), not escaped.
  const aiTextEl = aiItem.querySelector('.ann-item-text');
  assert.ok(
    aiTextEl.innerHTML.includes('<strong>'),
    'AI reply should be rendered via renderMd (markdown → HTML)'
  );

  // ── Reviewer comment ──
  // Find the non-AI item (there should be exactly one)
  const allItems = list.querySelectorAll('.ann-item');
  const reviewerItem = Array.from(allItems).find((el) => !el.classList.contains('ann-item-ai'));
  assert.ok(reviewerItem, 'reviewer comment should exist');
  assert.ok(
    reviewerItem.querySelector('.ann-item-del'),
    'reviewer comment must have a delete button'
  );
});

test('C1: comment without ai_ id but with 🤖 prefix still renders as plain reviewer', () => {
  // Edge-case: old-style 🤖-prefixed text but non-ai_ id → should be plain reviewer
  const annotations = [
    {
      id: 'thread-old',
      anchor: null,
      comments: [
        { id: 'r9999', text: '🤖 This has the old prefix but reviewer id', date: '2026-01-01' },
      ],
    },
  ];

  const { dom } = makeDOM(annotations, 'thread-old');
  const list = dom.window.document.getElementById('ann-thread-list');

  const aiItem = list.querySelector('.ann-item-ai');
  assert.equal(aiItem, null, 'r-prefixed id should NOT be treated as AI regardless of text');

  const delBtn = list.querySelector('.ann-item-del');
  assert.ok(delBtn, 'r-prefixed comment must have a delete button');
});

// ---------------------------------------------------------------------------
// I2: toast handler parses JSON and shows .message, not raw JSON
// ---------------------------------------------------------------------------

test('I2: toast event shows parsed .message, not the raw JSON string', () => {
  const { dom, getEventSource } = makeDOM([]);

  const es = getEventSource();
  assert.ok(es, 'EventSource should have been constructed by connectSSE');

  // Dispatch a toast event exactly as the server sends it:
  //   broadcast('toast', { message: 'AI reply posted', ok: true })
  // → data field is JSON.stringify({ message: 'AI reply posted', ok: true })
  es.dispatch('toast', { message: 'AI reply posted', ok: true });

  const container = dom.window.document.getElementById('ann-toast-container');
  const toast = container.querySelector('.ann-toast');
  assert.ok(toast, 'a toast element should have been created');
  assert.equal(
    toast.textContent,
    'AI reply posted',
    'toast should show parsed message, not raw JSON'
  );
});

test('I2: toast handler falls back to raw data if JSON.parse fails', () => {
  const { dom, getEventSource } = makeDOM([]);

  const es = getEventSource();
  // Dispatch malformed JSON — engine must not throw and should show raw data.
  es.dispatch('toast', 'not-valid-json');

  const container = dom.window.document.getElementById('ann-toast-container');
  const toast = container.querySelector('.ann-toast');
  assert.ok(toast, 'a toast element should still be created on parse failure');
  assert.equal(
    toast.textContent,
    'not-valid-json',
    'toast should fall back to raw data when JSON.parse fails'
  );
});

// ---------------------------------------------------------------------------
// Review finding #2: applyHighlights resolves all ranges against the clean DOM
// ---------------------------------------------------------------------------

test('#2: two annotations in the same text node both highlight (stored reverse-doc order)', () => {
  // Both anchors point at the single text node of <p>Hello world</p>.
  // "Hello" = offsets 0–5, "world" = offsets 6–11. They are stored in REVERSE
  // document order, which is exactly what tripped the old resolve-while-wrapping
  // code (wrapping the first annotation shifted the second anchor's text node).
  const sc = '/html/body/p[1]/text()[1]';
  const annotations = [
    { id: 'w', anchor: { sc, so: 6, ec: sc, eo: 11, quote: 'world' }, comments: [] },
    { id: 'h', anchor: { sc, so: 0, ec: sc, eo: 5, quote: 'Hello' }, comments: [] },
  ];

  const { dom } = makeDOM(annotations);
  const marks = [...dom.window.document.querySelectorAll('mark.ann-mark')];
  const texts = marks.map((m) => m.textContent);
  assert.equal(marks.length, 2, 'both annotations must be highlighted');
  assert.ok(texts.includes('Hello'), 'the "Hello" annotation must be highlighted');
  assert.ok(texts.includes('world'), 'the "world" annotation must be highlighted');
});

// ---------------------------------------------------------------------------
// Review finding #5: renderMd must not corrupt multi-line code blocks
// ---------------------------------------------------------------------------

test('#5: fenced code block keeps its newlines and asterisks (no <br>/<strong> inside)', () => {
  const annotations = [
    {
      id: 'thread-md',
      anchor: null,
      comments: [
        { id: 'ai_1', text: '```\nline1 *not bold*\nline2\n```', date: '2026-01-01' },
      ],
    },
  ];
  const { dom } = makeDOM(annotations, 'thread-md');
  const el = dom.window.document.querySelector('.ann-item-ai .ann-item-text');
  const html = el.innerHTML;
  assert.ok(html.includes('<pre><code>'), 'code should render inside <pre><code>');
  assert.ok(!html.includes('<br>'), 'code block must not gain <br> tags');
  assert.ok(!/<strong>|<em>/.test(html), 'asterisks inside code must not become bold/italic');
  assert.ok(html.includes('line1 *not bold*'), 'code content must survive verbatim');
});

// ---------------------------------------------------------------------------
// Review finding #3: a newly created thread sets the URL hash
// ---------------------------------------------------------------------------

test('#3: creating a new thread from a selection sets the #ann-<id> hash', () => {
  const { dom } = makeDOM([]);
  const win = dom.window;
  const doc = win.document;

  // Select the paragraph's text so the popover click opens a new thread.
  const textNode = doc.querySelector('p').firstChild;
  const range = doc.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = win.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  assert.ok(!sel.isCollapsed, 'precondition: a non-collapsed selection exists in jsdom');

  doc.getElementById('ann-sel-popover').dispatchEvent(new win.Event('click'));

  assert.match(
    win.location.hash,
    /^#ann-c\d+$/,
    'a freshly created thread must set the #ann-<id> hash so it reopens after reload'
  );
});

// ---------------------------------------------------------------------------
// Review finding #7: optimistic reviewer comment uses a full ISO timestamp
// ---------------------------------------------------------------------------

test('#7: saved reviewer comment stores a full ISO date (matches the server format)', () => {
  const annotations = [
    { id: 'thread-d', anchor: null, comments: [] },
  ];
  const { dom } = makeDOM(annotations, 'thread-d');
  const doc = dom.window.document;

  doc.getElementById('ann-compose-text').value = 'a new comment';
  doc.getElementById('ann-compose-save').dispatchEvent(new dom.window.Event('click'));

  const metas = [...doc.querySelectorAll('.ann-item-meta')];
  const last = metas[metas.length - 1];
  assert.ok(last, 'the new comment should have rendered');
  assert.match(
    last.textContent,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
    'optimistic comment date must be a full ISO timestamp, not date-only'
  );
});

// ---------------------------------------------------------------------------
// Review finding #5: opening (then cancelling) an empty thread leaves no
// stale "Unsaved annotations" bar
// ---------------------------------------------------------------------------

test('#5: opening a new empty thread does not show the unsaved save bar', () => {
  const { dom } = makeDOM([]);
  const win = dom.window;
  const doc = win.document;

  const textNode = doc.querySelector('p').firstChild;
  const range = doc.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = win.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  doc.getElementById('ann-sel-popover').dispatchEvent(new win.Event('click'));

  // A thread is open (hash set) but nothing was typed → no unsaved state.
  assert.match(win.location.hash, /^#ann-c\d+$/, 'precondition: a new thread opened');
  assert.ok(
    !doc.getElementById('ann-save-bar').classList.contains('visible'),
    'the save bar must not show for an empty, unsubmitted thread'
  );
});

// ---------------------------------------------------------------------------
// Review finding #2: overlapping annotations must not throw and kill all
// highlights — an un-wrappable range is skipped, not fatal
// ---------------------------------------------------------------------------

test('#2: overlapping annotations render without throwing (at least one highlight)', () => {
  const sc = '/html/body/p[1]/text()[1]';
  const annotations = [
    { id: 'a', anchor: { sc, so: 0, ec: sc, eo: 7, quote: 'Hello w' }, comments: [] },
    { id: 'b', anchor: { sc, so: 3, ec: sc, eo: 11, quote: 'lo world' }, comments: [] },
  ];
  // Must not throw during init (applyHighlights runs on load).
  const { dom } = makeDOM(annotations);
  const marks = dom.window.document.querySelectorAll('mark.ann-mark');
  assert.ok(marks.length >= 1, 'at least one overlapping annotation must still highlight');
});

// ---------------------------------------------------------------------------
// Overlay tests
// ---------------------------------------------------------------------------

test('overlay lists all annotation threads with comments on load', () => {
  const anns = [
    { id: 'ov1', anchor: null, comments: [{ id: 'c1', text: 'hi', date: '2026-01-01' }] },
    { id: 'ov2', anchor: null, comments: [{ id: 'c2', text: 'bye', date: '2026-01-01' }] },
  ];
  const { dom } = makeDOM(anns);
  const list = dom.window.document.getElementById('ann-overlay-list');
  assert.equal(list.querySelectorAll('.ann-overlay-item').length, 2,
    'overlay must list all threads that have comments');
});

test('overlay marks threads whose anchor cannot be resolved', () => {
  const anns = [
    {
      id: 'orphan',
      anchor: { sc: '/html/body/div[99]', so: 0, ec: '/html/body/div[99]', eo: 5, quote: 'gone' },
      comments: [{ id: 'c1', text: 'hi', date: '2026-01-01' }],
    },
  ];
  const { dom } = makeDOM(anns);
  const list = dom.window.document.getElementById('ann-overlay-list');
  assert.ok(list.querySelector('.ann-overlay-orphaned'),
    'orphaned thread must have an orphaned badge');
});

test('overlay FAB badge shows orphaned thread count only', () => {
  const badSc = '/html/body/div[99]';
  const anns = [
    { id: 'o1', anchor: { sc: badSc, so: 0, ec: badSc, eo: 5, quote: 'gone' },
      comments: [{ id: 'c1', text: 'hi', date: '2026-01-01' }] },
    { id: 'o2', anchor: null,
      comments: [{ id: 'c2', text: 'hi', date: '2026-01-01' }] },
  ];
  const { dom } = makeDOM(anns);
  const count = dom.window.document.getElementById('ann-overlay-count');
  assert.equal(count.textContent, '1',
    'FAB badge must show orphaned count (1), not total thread count (2)');
});

test('clicking resolve in overlay removes thread and POSTs /resolve', () => {
  const anns = [
    { id: 'res1', anchor: null, comments: [{ id: 'c1', text: 'hi', date: '2026-01-01' }] },
  ];
  const { dom } = makeDOM(anns);
  const fetchCalls = [];
  dom.window.fetch = async (url, opts) => { fetchCalls.push({ url, opts }); return { ok: true }; };

  const list = dom.window.document.getElementById('ann-overlay-list');
  const resolveBtn = list.querySelector('.ann-overlay-resolve');
  assert.ok(resolveBtn, 'each overlay item must have a resolve button');
  resolveBtn.dispatchEvent(new dom.window.Event('click'));

  assert.equal(list.querySelectorAll('.ann-overlay-item').length, 0,
    'thread must be removed from the overlay after resolve');
  assert.ok(fetchCalls.some(c => c.url === '/resolve'),
    'resolve must POST to /resolve');
});

test('resolve rolls back annotation when POST /resolve fails', async () => {
  const anns = [
    { id: 'rollback1', anchor: null, comments: [{ id: 'c1', text: 'hi', date: '2026-01-01' }] },
  ];
  const { dom } = makeDOM(anns);
  dom.window.fetch = async () => { throw new Error('network error'); };

  const list = dom.window.document.getElementById('ann-overlay-list');
  const resolveBtn = list.querySelector('.ann-overlay-resolve');
  resolveBtn.dispatchEvent(new dom.window.Event('click'));

  assert.equal(list.querySelectorAll('.ann-overlay-item').length, 0,
    'thread optimistically removed immediately');

  await new Promise(r => setTimeout(r, 20));

  assert.equal(list.querySelectorAll('.ann-overlay-item').length, 1,
    'annotation restored after fetch failure');
});

// ---------------------------------------------------------------------------
// LLM status banner tests
// ---------------------------------------------------------------------------

test('llm-status working:true shows #ann-llm-status banner', () => {
  const { dom, getEventSource } = makeDOM([]);
  const banner = dom.window.document.getElementById('ann-llm-status');
  assert.ok(banner, 'banner element must exist');
  assert.ok(!banner.classList.contains('visible'), 'banner must be hidden initially');

  getEventSource().dispatch('llm-status', { working: true });
  assert.ok(banner.classList.contains('visible'), 'banner must be visible after working:true');
});

test('llm-status working:false hides #ann-llm-status banner', () => {
  const { dom, getEventSource } = makeDOM([]);
  const banner = dom.window.document.getElementById('ann-llm-status');
  getEventSource().dispatch('llm-status', { working: true });
  assert.ok(banner.classList.contains('visible'), 'precondition: banner visible');
  getEventSource().dispatch('llm-status', { working: false });
  assert.ok(!banner.classList.contains('visible'), 'banner must be hidden after working:false');
});

test('reload event while compose has text defers the reload', () => {
  const { dom, getEventSource } = makeDOM([]);
  const doc = dom.window.document;

  doc.getElementById('ann-compose-text').value = 'draft text';

  getEventSource().dispatch('reload', {});

  const banner = doc.getElementById('ann-llm-status');
  assert.ok(banner.classList.contains('reload-pending'),
    'banner must have reload-pending class when reload is deferred due to dirty compose');
  assert.ok(banner.classList.contains('visible'),
    'banner must be visible when reload is pending');
});

test('pending reload-pending state clears when compose is cancelled', () => {
  const { dom, getEventSource } = makeDOM([]);
  const doc = dom.window.document;

  doc.getElementById('ann-compose-text').value = 'draft text';
  getEventSource().dispatch('reload', {});
  assert.ok(doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'precondition: reload-pending set');

  // Cancel the compose — clears textarea → should clear reload-pending and trigger reload
  doc.getElementById('ann-compose-cancel').dispatchEvent(new dom.window.Event('click'));
  assert.ok(!doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'reload-pending must be cleared after compose is cancelled');
});

test('llm-status working:false with dirty compose clears banner but keeps reload pending', () => {  const { dom, getEventSource } = makeDOM([]);
  const doc = dom.window.document;

  doc.getElementById('ann-compose-text').value = 'draft text';
  getEventSource().dispatch('reload', {});
  assert.ok(doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'precondition: reload-pending set');

  // LLM signals done — banner hides but reload-pending stays until compose clears
  getEventSource().dispatch('llm-status', { working: false });
  const bannerAfterDone = doc.getElementById('ann-llm-status');
  assert.ok(!bannerAfterDone.classList.contains('visible'),
    'banner must be hidden after working:false');
  assert.ok(bannerAfterDone.classList.contains('reload-pending'),
    'reload-pending class must stay when compose is still dirty after working:false');

  // After compose clears, reload-pending is gone
  doc.getElementById('ann-compose-cancel').dispatchEvent(new dom.window.Event('click'));
  assert.ok(!doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'reload-pending must clear after compose cancelled following working:false');
});

test('opening a new thread when reload is pending clears reload-pending state', () => {
  const { dom, getEventSource } = makeDOM([]);
  const doc = dom.window.document;
  const win = dom.window;

  doc.getElementById('ann-compose-text').value = 'draft text';
  getEventSource().dispatch('reload', {});
  assert.ok(doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'precondition: reload-pending set');

  // Clear compose and open a new thread — simulates user abandoning draft to start annotation
  // Since compose is now empty, checkPendingReload should fire and clear reload-pending
  doc.getElementById('ann-compose-text').value = '';
  const textNode = doc.querySelector('p').firstChild;
  const range = doc.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  win.getSelection().removeAllRanges();
  win.getSelection().addRange(range);
  doc.getElementById('ann-sel-popover').dispatchEvent(new win.Event('click'));

  assert.ok(!doc.getElementById('ann-llm-status').classList.contains('reload-pending'),
    'reload-pending must clear when openNewThread is called with empty compose');
});
