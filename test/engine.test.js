/**
 * test/engine.test.js
 * Structural (no-DOM) tests for the annotation engine assets.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHtml } from '../src/engine/index.js';

// --- Structure: one <style>, #ann-thread, one <script> ---

test('engineHtml() contains exactly one <style> tag', () => {
  const html = engineHtml();
  const matches = html.match(/<style[\s>]/g);
  assert.equal(matches?.length ?? 0, 1, 'should have exactly one <style>');
});

test('engineHtml() contains the #ann-thread sidebar markup', () => {
  const html = engineHtml();
  assert.ok(html.includes('id="ann-thread"'), 'should contain the #ann-thread sidebar');
});

test('engineHtml() contains exactly one <script> tag', () => {
  const html = engineHtml();
  const matches = html.match(/<script[\s>]/g);
  assert.equal(matches?.length ?? 0, 1, 'should have exactly one <script>');
});

// --- Endpoints: comment and SSE ---

test("engineHtml() script references fetch('/comment'", () => {
  const html = engineHtml();
  assert.ok(html.includes("fetch('/comment'"), "script should POST to /comment");
});

test("engineHtml() script references new EventSource('/events')", () => {
  const html = engineHtml();
  assert.ok(html.includes("new EventSource('/events')"), "script should use SSE at /events");
});

// --- Asset embedding: CSS and JS content is non-empty ---

test('engineHtml() embeds non-empty engine.css content', () => {
  const html = engineHtml();
  const m = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(m, 'should have a <style>…</style> block');
  assert.ok(m[1].trim().length > 0, 'embedded CSS should not be empty');
});

test('engineHtml() embeds non-empty engine.client.js content', () => {
  const html = engineHtml();
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'should have a <script>…</script> block');
  assert.ok(m[1].trim().length > 0, 'embedded JS should not be empty');
});

test('engineHtml() contains #ann-overlay-btn FAB', () => {
  const html = engineHtml();
  assert.ok(html.includes('id="ann-overlay-btn"'), 'should contain the overlay FAB button');
});

test('engineHtml() contains #ann-overlay panel with #ann-overlay-list', () => {
  const html = engineHtml();
  assert.ok(html.includes('id="ann-overlay"'), 'should contain the overlay panel');
  assert.ok(html.includes('id="ann-overlay-list"'), 'should contain the overlay list container');
});

test('engineHtml() contains #ann-llm-status banner', () => {
  const html = engineHtml();
  assert.ok(html.includes('id="ann-llm-status"'), 'should contain the LLM status banner');
});

test('engineHtml() contains #ann-thread-resolve button in sidebar', () => {
  const html = engineHtml();
  assert.ok(html.includes('id="ann-thread-resolve"'), 'thread sidebar should have a resolve button');
});

