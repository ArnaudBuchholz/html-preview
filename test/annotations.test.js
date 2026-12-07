import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';

import {
  sidecarPath,
  loadAnnotations,
  saveAnnotations,
  addComment,
  addReply,
  removeThread,
  mergeIntoHtml,
  buildAnnotationsScriptTag,
} from '../src/core/annotations.js';

// --- sidecarPath ---
test('sidecarPath appends .annotations.json', () => {
  assert.equal(sidecarPath('report.html'), 'report.html.annotations.json');
  assert.equal(sidecarPath('/abs/path/review.html'), '/abs/path/review.html.annotations.json');
});

// --- loadAnnotations ---
test('loadAnnotations returns [] for nonexistent file', async () => {
  const result = await loadAnnotations('/nonexistent/does-not-exist.html');
  assert.deepEqual(result, []);
});

test('loadAnnotations returns [] for corrupt (non-JSON) file', async () => {
  const tmp = join(tmpdir(), 'corrupt-test.html');
  const sidecar = sidecarPath(tmp);
  writeFileSync(sidecar, 'not json');
  try {
    const result = await loadAnnotations(tmp);
    assert.deepEqual(result, []);
  } finally {
    rmSync(sidecar, { force: true });
  }
});

// --- addComment ---
test('addComment creates a new thread for unknown threadId', () => {
  const result = addComment([], {
    threadId: 'thread-1',
    commentId: 'c-1',
    anchor: '#section-2',
    text: 'Looks good',
    date: '2026-12-02T00:00:00Z',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'thread-1');
  assert.equal(result[0].anchor, '#section-2');
  assert.equal(result[0].comments.length, 1);
  assert.equal(result[0].comments[0].id, 'c-1');
  assert.equal(result[0].comments[0].text, 'Looks good');
});

test('addComment appends to existing thread', () => {
  const initial = addComment([], {
    threadId: 'thread-1',
    commentId: 'c-1',
    anchor: '#section-2',
    text: 'First',
    date: '2026-12-02T00:00:00Z',
  });
  const result = addComment(initial, {
    threadId: 'thread-1',
    commentId: 'c-2',
    anchor: '#section-2',
    text: 'Second',
    date: '2026-12-02T01:00:00Z',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].comments.length, 2);
  assert.equal(result[0].comments[1].text, 'Second');
});

test('addComment is idempotent on duplicate commentId', () => {
  const initial = addComment([], {
    threadId: 'thread-1',
    commentId: 'c-1',
    anchor: '#section-2',
    text: 'Original',
    date: '2026-12-02T00:00:00Z',
  });
  const result = addComment(initial, {
    threadId: 'thread-1',
    commentId: 'c-1',
    anchor: '#section-2',
    text: 'Duplicate',
    date: '2026-12-02T00:00:00Z',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].comments.length, 1);
  assert.equal(result[0].comments[0].text, 'Original');
});

// --- addReply ---
test('addReply appends a reply to the named thread', () => {
  const initial = addComment([], {
    threadId: 'thread-1',
    commentId: 'c-1',
    anchor: '#section-2',
    text: 'Base comment',
    date: '2026-12-02T00:00:00Z',
  });
  const result = addReply(initial, {
    threadId: 'thread-1',
    replyId: 'ai_reply-1',
    text: 'AI response here',
    date: '2026-12-02T02:00:00Z',
  });
  assert.equal(result[0].comments.length, 2);
  assert.equal(result[0].comments[1].id, 'ai_reply-1');
  assert.equal(result[0].comments[1].text, 'AI response here');
});

// --- saveAnnotations / loadAnnotations round-trip ---
test('saveAnnotations then loadAnnotations round-trips a value', async () => {
  const tmp = join(tmpdir(), `roundtrip-${Date.now()}.html`);
  const anns = addComment([], {
    threadId: 'thread-rt',
    commentId: 'c-rt',
    anchor: '#rt',
    text: 'Round trip test',
    date: '2026-12-02T00:00:00Z',
  });
  await saveAnnotations(tmp, anns);
  const loaded = await loadAnnotations(tmp);
  assert.deepEqual(loaded, anns);
  // cleanup
  rmSync(sidecarPath(tmp), { force: true });
});

// --- mergeIntoHtml ---
test('mergeIntoHtml inserts annotations script into HTML without existing tag', () => {
  const html = '<html><body><p>Hello</p></body></html>';
  const anns = [{ id: 'thread-1', anchor: '#p1', comments: [{ id: 'c-1', text: 'Hi', date: '2026-12-02T00:00:00Z' }] }];
  const result = mergeIntoHtml(html, anns);
  assert.ok(result.includes('<script id="annotations" type="application/json">'));
  assert.ok(result.includes(JSON.stringify(anns)));
});

test('buildAnnotationsScriptTag escapes </script> in comment text (stored-XSS guard)', () => {
  const anns = [
    {
      id: 't1',
      anchor: '#p1',
      comments: [
        { id: 'c1', text: '</script><img src=x onerror=alert(1)>', date: '2026-12-02T00:00:00Z' },
      ],
    },
  ];
  const tag = buildAnnotationsScriptTag(anns);
  // The only literal </script> must be the real closing tag.
  assert.equal((tag.match(/<\/script>/g) || []).length, 1);
  // The payload's '<' must be unicode-escaped so it cannot terminate the tag.
  assert.ok(tag.includes('\\u003c/script>'));
  // And it must still round-trip back to the exact original via JSON.parse.
  const inner = tag.slice(tag.indexOf('>') + 1, tag.lastIndexOf('</script>'));
  assert.deepEqual(JSON.parse(inner), anns);
});

test('mergeIntoHtml replaces existing <script id="annotations"> tag', () => {
  const oldAnns = [{ id: 'old', anchor: '#x', comments: [] }];
  const html = `<html><head><script id="annotations" type="application/json">${JSON.stringify(oldAnns)}</script></head><body></body></html>`;
  const newAnns = [{ id: 'new', anchor: '#y', comments: [] }];
  const result = mergeIntoHtml(html, newAnns);
  // Should have the new annotations, not the old
  assert.ok(result.includes('"id":"new"'));
  assert.ok(!result.includes('"id":"old"'));
  // Should only have one annotations script tag
  const matches = result.match(/<script id="annotations"/g);
  assert.equal(matches.length, 1);
});

test('mergeIntoHtml preserves $-sequences in comment text (no String.replace expansion)', () => {
  const html = '<html><body><p>Hi</p></body></html>';
  const anns = [
    {
      id: 't1',
      anchor: '#p1',
      comments: [{ id: 'c1', text: 'price is $& big, see $1 and $$', date: '2026-12-02T00:00:00Z' }],
    },
  ];
  const result = mergeIntoHtml(html, anns);
  // The store, parsed back, must contain the exact original text — no '$&'
  // expansion to the matched substring and no '$$' collapse to '$'.
  const inner = result.slice(
    result.indexOf('type="application/json">') + 'type="application/json">'.length,
    result.indexOf('</script>')
  );
  assert.equal(JSON.parse(inner)[0].comments[0].text, 'price is $& big, see $1 and $$');
});

// --- removeThread ---
test('removeThread removes the named thread', () => {
  const anns = [
    { id: 'a', anchor: null, comments: [] },
    { id: 'b', anchor: null, comments: [] },
  ];
  const result = removeThread(anns, 'a');
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'b');
});

test('removeThread is a no-op for an unknown threadId', () => {
  const anns = [{ id: 'a', anchor: null, comments: [] }];
  const result = removeThread(anns, 'missing');
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'a');
});

test('mergeIntoHtml inserts before the LAST </body> (matches buildPage placement)', () => {
  // A literal </body> appears earlier (inside a code example) than the real one.
  const html = '<html><body><pre>&lt;/body&gt;</pre><p>x</p></body></html>';
  const anns = [{ id: 't', anchor: '#x', comments: [] }];
  const result = mergeIntoHtml(html, anns);
  // The store tag must sit at the final </body>, i.e. right before the last one.
  const tagStart = result.indexOf('<script id="annotations"');
  const lastBody = result.lastIndexOf('</body>');
  assert.ok(tagStart !== -1 && tagStart < lastBody, 'store must precede the last </body>');
  // Nothing of the document should follow the store except the final </body></html>.
  assert.equal(result.slice(result.indexOf('</script>') + '</script>'.length), '</body></html>');
});
