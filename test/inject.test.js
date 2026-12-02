import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPage } from '../src/core/inject.js';

const ENGINE = '<!--ENGINE-SENTINEL-->';

// --- buildPage: injection before last </body> ---

test('buildPage injects store and engine before </body>', () => {
  const html = '<html><body>hi</body></html>';
  const anns = [
    { id: 't1', anchor: '#a', comments: [{ id: 'c1', text: 'hello', date: '2026-12-02T00:00:00Z' }] },
  ];
  const result = buildPage(html, anns, ENGINE);

  assert.ok(result.includes('<script id="annotations"'), 'should contain annotations script tag');
  assert.ok(result.includes(ENGINE), 'should contain engine sentinel');

  // Both must appear before the (last) </body>
  const bodyClose = result.lastIndexOf('</body>');
  const storePos = result.indexOf('<script id="annotations"');
  const enginePos = result.indexOf(ENGINE);

  assert.ok(storePos !== -1, 'store tag found');
  assert.ok(enginePos !== -1, 'engine sentinel found');
  assert.ok(storePos < bodyClose, 'store should be before </body>');
  assert.ok(enginePos < bodyClose, 'engine should be before </body>');
});

// --- buildPage: no </body> fallback ---

test('buildPage appends store and engine when no </body> present', () => {
  const html = '<html><body>no closing tag here';
  const anns = [];
  const result = buildPage(html, anns, ENGINE);

  assert.ok(result.includes('<script id="annotations"'), 'should contain annotations script tag');
  assert.ok(result.includes(ENGINE), 'should contain engine sentinel');
  // The original HTML had no </body>, and we must not add one
  assert.ok(!result.includes('</body>'), 'should not introduce </body>');
});

// --- buildPage: injected JSON equals serialised anns ---

test('buildPage injects the exact serialised anns argument', () => {
  const html = '<html><body>hi</body></html>';
  const anns = [
    {
      id: 'thread-1',
      anchor: '#section-2',
      comments: [{ id: 'c-1', text: 'Looks good', date: '2026-12-02T00:00:00Z' }],
    },
  ];
  const result = buildPage(html, anns, ENGINE);

  assert.ok(
    result.includes(JSON.stringify(anns)),
    'output should contain exact JSON serialisation of anns'
  );
});

// --- C2 regression: buildPage deduplicates pre-existing annotations store ---

test('C2: buildPage strips pre-existing annotations store before injecting a fresh one', () => {
  // Simulate a file that already had /annotate run on it (store embedded in HTML).
  const staleAnns = [{ id: 'stale', anchor: '#x', comments: [] }];
  const htmlWithStore =
    `<html><body><p>Hi</p><script id="annotations" type="application/json">${JSON.stringify(staleAnns)}</script></body></html>`;

  const freshAnns = [{ id: 'fresh', anchor: '#y', comments: [{ id: 'c1', text: 'new', date: '2026-01-01' }] }];
  const result = buildPage(htmlWithStore, freshAnns, ENGINE);

  // Must have exactly one store tag.
  const matches = result.match(/<script\s+id="annotations"/g);
  assert.equal(matches?.length ?? 0, 1, 'buildPage must produce exactly one annotations store tag');

  // The store must reflect the fresh data, not the stale one.
  assert.ok(result.includes('"fresh"'), 'fresh annotation must be in the store');
  assert.ok(!result.includes('"stale"'), 'stale annotation must be stripped');
});
