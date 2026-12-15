/* ── Annotation engine (browser) ── */
(function () {
  'use strict';

  const STORE_EL = document.getElementById('annotations');
  let annotations = JSON.parse(STORE_EL.textContent || '[]');
  let dirty = false;
  let activeAnnId = null;

  /* ── XPath helpers ──
     Always computed against the clean DOM (marks removed first).
     Element nodes always get an index so paths are unambiguous. */
  function xpathOf(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const textSiblings = Array.from(node.parentNode.childNodes)
        .filter(n => n.nodeType === Node.TEXT_NODE);
      return xpathOf(node.parentNode) + '/text()[' + (textSiblings.indexOf(node) + 1) + ']';
    }
    if (node === document.documentElement) return '/html';
    if (node === document.body) return '/html/body';
    const tag = node.tagName.toLowerCase();
    const siblings = Array.from(node.parentNode.children).filter(e => e.tagName === node.tagName);
    return xpathOf(node.parentNode) + '/' + tag + '[' + (siblings.indexOf(node) + 1) + ']';
  }

  function nodeByXpath(xpath) {
    try {
      return document.evaluate(xpath, document, null,
        XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
    } catch { return null; }
  }

  function serialiseRange(range) {
    return {
      sc: xpathOf(range.startContainer),
      so: range.startOffset,
      ec: xpathOf(range.endContainer),
      eo: range.endOffset,
      quote: range.toString().slice(0, 200),
    };
  }

  function deserialiseRange(anchor) {
    const sc = nodeByXpath(anchor.sc);
    const ec = nodeByXpath(anchor.ec);
    if (!sc || !ec) return null;
    try {
      const r = document.createRange();
      r.setStart(sc, Math.min(anchor.so, sc.nodeType === Node.TEXT_NODE ? sc.length : sc.childNodes.length));
      r.setEnd(ec,   Math.min(anchor.eo, ec.nodeType === Node.TEXT_NODE ? ec.length : ec.childNodes.length));
      return r.collapsed ? null : r;
    } catch { return null; }
  }

  /* ── Highlights ── */
  function clearHighlights() {
    document.querySelectorAll('mark.ann-mark').forEach(m => {
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
      p.normalize();
    });
  }

  function wrapRange(range, annId, isActive) {
    const iter = document.createNodeIterator(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT,
      { acceptNode: n => range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT }
    );
    const nodes = [];
    let n;
    while ((n = iter.nextNode())) nodes.push(n);

    nodes.forEach(textNode => {
      const nodeRange = document.createRange();
      nodeRange.selectNodeContents(textNode);
      if (textNode === range.startContainer) nodeRange.setStart(textNode, range.startOffset);
      if (textNode === range.endContainer)   nodeRange.setEnd(textNode,   range.endOffset);
      if (nodeRange.collapsed) return;

      const mark = document.createElement('mark');
      mark.className = 'ann-mark' + (isActive ? ' ann-active' : '');
      mark.dataset.annId = annId;
      mark.addEventListener('click', e => { e.stopPropagation(); openThread(annId); });
      nodeRange.surroundContents(mark);
    });
  }

  function applyHighlights() {
    clearHighlights();
    // Resolve EVERY range against the clean DOM before any wrapping mutates it.
    // wrapRange() splits text nodes and inserts <mark> elements, which shifts
    // the text()[n] / element indices that later XPaths depend on; resolving
    // up front keeps every anchor evaluating against the same unmodified DOM.
    const resolved = [];
    const orphanedIds = new Set();
    annotations.forEach(ann => {
      if (!ann.anchor) return;
      const range = deserialiseRange(ann.anchor);
      if (range) resolved.push({ ann, range });
      else orphanedIds.add(ann.id);
    });
    // Wrap in reverse document order so that for NON-overlapping ranges each
    // surroundContents only mutates DOM at/after the current range, leaving the
    // still-unwrapped (earlier) ranges' live boundaries valid. Overlapping
    // ranges can still leave a boundary straddling a freshly inserted <mark>;
    // guard each wrap so one un-wrappable range is skipped instead of throwing
    // and killing every highlight.
    resolved.sort((a, b) =>
      -a.range.compareBoundaryPoints(Range.START_TO_START, b.range)
    );
    resolved.forEach(({ ann, range }) => {
      try {
        wrapRange(range, ann.id, ann.id === activeAnnId);
      } catch {
        /* skip a range that can no longer be cleanly wrapped (e.g. overlap) */
      }
    });
    renderOverlay(orphanedIds);
  }

  /* ── Markdown renderer (for ai_-prefixed AI replies) ── */
  function renderMd(raw) {
    // HTML-escape first
    let s = raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Pull code out into placeholders BEFORE the newline/bold/italic passes,
    // so multi-line code and '*' inside code are never corrupted by them.
    const blocks = [];
    const stash = (html) => {
      blocks.push(html);
      return '\u0000B' + (blocks.length - 1) + '\u0000';
    };
    // Fenced code blocks (```...```) — multi-line
    s = s.replace(/```([\s\S]*?)```/g, (_, code) => stash('<pre><code>' + code + '</code></pre>'));
    // Inline code
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash('<code>' + code + '</code>'));

    // Bold (**text**)
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');

    // Italic (*text*)
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

    // Line breaks (code placeholders are opaque to this, so <pre> keeps its
    // own newlines instead of gaining <br> tags)
    s = s.replace(/\n/g, '<br>');

    // Restore code with its interior untouched.
    s = s.replace(/\u0000B(\d+)\u0000/g, (_, i) => blocks[Number(i)]);

    return s;
  }

  /* ── Selection popover ── */
  const popover = document.getElementById('ann-sel-popover');

  document.addEventListener('mouseup', e => {
    if (e.target.closest('#ann-thread,#ann-sel-popover,#ann-save-bar')) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        popover.classList.remove('visible');
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const left = Math.max(4, Math.min(rect.left + rect.width / 2 - 100, window.innerWidth - 220));
      const top  = Math.max(4, rect.top - 40);
      popover.style.left = left + 'px';
      popover.style.top  = top  + 'px';
      popover.classList.add('visible');
    }, 0);
  });

  document.addEventListener('mousedown', e => {
    if (!e.target.closest('#ann-sel-popover')) popover.classList.remove('visible');
  });

  popover.addEventListener('mousedown', e => e.preventDefault());
  popover.addEventListener('click', () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    clearHighlights();
    const anchor = serialiseRange(range);
    sel.removeAllRanges();
    popover.classList.remove('visible');
    openNewThread(anchor);
  });

  /* ── Thread sidebar ── */
  function openThread(annId) {
    activeAnnId = annId;
    const ann = annotations.find(a => a.id === annId);
    if (!ann) return;
    document.getElementById('ann-thread-quote').textContent = '”' + (ann.anchor?.quote || '') + '”';
    document.getElementById('ann-compose-text').value = '';
    checkPendingReload();
    renderThread();
    document.getElementById('ann-thread').classList.add('open');
    applyHighlights();
    // Reflect the open thread in the URL hash without pushing history
    history.replaceState(null, '', '#ann-' + annId);
  }

  function openNewThread(anchor) {
    const ann = { id: 'c' + Date.now(), anchor, comments: [] };
    annotations.push(ann);
    activeAnnId = ann.id;
    document.getElementById('ann-thread-quote').textContent = '”' + (anchor.quote || '') + '”';
    document.getElementById('ann-compose-text').value = '';
    checkPendingReload();
    renderThread();
    document.getElementById('ann-thread').classList.add('open');
    setTimeout(() => document.getElementById('ann-compose-text').focus(), 50);
    applyHighlights();
    // Reflect the new thread in the URL hash (like openThread) so it
    // auto-reopens after the agent's reply triggers a reload.
    history.replaceState(null, '', '#ann-' + ann.id);
    // Do NOT markDirty() here: an empty thread has nothing to save and is
    // filtered back out on close, so marking dirty would leave a false
    // "Unsaved annotations" bar if the reviewer cancels without typing.
    // saveComment() marks dirty once a real comment is added.
  }

  function closeThread() {
    annotations = annotations.filter(a => a.comments && a.comments.length > 0);
    activeAnnId = null;
    document.getElementById('ann-thread').classList.remove('open');
    applyHighlights();
    // Clear the hash without pushing history
    history.replaceState(null, '', location.pathname + location.search);
    checkPendingReload();
  }

  function renderThread() {
    const ann = annotations.find(a => a.id === activeAnnId);
    const list = document.getElementById('ann-thread-list');
    list.innerHTML = '';
    if (!ann || !ann.comments || ann.comments.length === 0) {
      list.innerHTML = '<div class="ann-thread-empty">No comments yet — add one below</div>';
      return;
    }
    ann.comments.forEach(c => {
      const isAi = c.id.startsWith('ai_');
      const item = document.createElement('div');
      item.className = 'ann-item' + (isAi ? ' ann-item-ai' : '');
      const bodyHtml = isAi ? renderMd(c.text) : escHtml(c.text);
      const delBtn = isAi
        ? ''
        : '<button class="ann-item-del" data-cid="' + escHtml(c.id) + '" title="Delete">✕</button>';
      item.innerHTML =
        '<div class="ann-item-row">' +
          '<span class="ann-item-text">' + bodyHtml + '</span>' +
          delBtn +
        '</div>' +
        '<div class="ann-item-meta">' + escHtml(c.date) + '</div>';
      list.appendChild(item);
    });
    list.querySelectorAll('.ann-item-del').forEach(btn => {
      btn.addEventListener('click', () => {
        const a = annotations.find(x => x.id === activeAnnId);
        if (!a) return;
        a.comments = a.comments.filter(c => c.id !== btn.dataset.cid);
        markDirty();
        renderThread();
      });
    });
  }

  function renderOverlay(orphanedIds) {
    const list = document.getElementById('ann-overlay-list');
    const countEl = document.getElementById('ann-overlay-count');
    if (!list) return;
    list.innerHTML = '';
    const visible = annotations.filter(a => a.comments && a.comments.length > 0);
    if (visible.length === 0) {
      list.innerHTML = '<div class="ann-overlay-empty">No comments yet</div>';
    } else {
      visible.forEach(ann => {
        const isOrphaned = orphanedIds.has(ann.id);
        const item = document.createElement('div');
        item.className = 'ann-overlay-item';
        const quote = ann.anchor?.quote || '(no anchor)';
        const n = ann.comments.length;
        const orphanBadge = isOrphaned
          ? '<span class="ann-overlay-orphaned">orphaned</span>'
          : '';
        item.innerHTML =
          '<div class="ann-overlay-info">' +
            '<div class="ann-overlay-quote">' + escHtml(quote) + orphanBadge + '</div>' +
            '<div class="ann-overlay-meta">' + n + ' comment' + (n !== 1 ? 's' : '') + '</div>' +
          '</div>' +
          '<button class="ann-overlay-resolve" data-tid="' + escHtml(ann.id) + '">Resolve</button>';
        item.querySelector('.ann-overlay-info').addEventListener('click', () => {
          openThread(ann.id);
          document.getElementById('ann-overlay').classList.remove('open');
        });
        item.querySelector('.ann-overlay-resolve').addEventListener('click', e => {
          e.stopPropagation();
          resolveThread(ann.id);
        });
        list.appendChild(item);
      });
    }
    if (countEl) countEl.textContent = orphanedIds.size > 0 ? String(orphanedIds.size) : '';
  }

  function resolveThread(threadId) {
    const removedAnn = annotations.find(a => a.id === threadId);
    annotations = annotations.filter(a => a.id !== threadId);
    if (activeAnnId === threadId) {
      activeAnnId = null;
      document.getElementById('ann-thread').classList.remove('open');
      history.replaceState(null, '', location.pathname + location.search);
    }
    applyHighlights();
    fetch('/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId }),
    }).catch(() => {
      if (removedAnn) {
        annotations.push(removedAnn);
        applyHighlights();
      }
    });
  }

  document.getElementById('ann-thread-close').addEventListener('click', closeThread);
  document.getElementById('ann-thread-resolve').addEventListener('click', () => {
    if (activeAnnId) resolveThread(activeAnnId);
  });
  document.getElementById('ann-overlay-btn').addEventListener('click', () => {
    document.getElementById('ann-overlay').classList.toggle('open');
  });
  document.getElementById('ann-overlay-close').addEventListener('click', () => {
    document.getElementById('ann-overlay').classList.remove('open');
  });
  document.getElementById('ann-compose-cancel').addEventListener('click', () => {
    document.getElementById('ann-compose-text').value = '';
    checkPendingReload();
  });
  document.getElementById('ann-compose-text').addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveComment();
    if (e.key === 'Escape') closeThread();
  });
  document.getElementById('ann-compose-save').addEventListener('click', saveComment);

  /* ── Save reviewer comment (always forwards to server — no AI-forward guard) ── */
  function saveComment() {
    const text = document.getElementById('ann-compose-text').value.trim();
    if (!text) return;
    const ann = annotations.find(a => a.id === activeAnnId);
    if (!ann) return;
    // Full ISO timestamp to match the server's stored format, so the displayed
    // date does not change when the page reloads after the server persists it.
    const comment = { id: 'r' + Date.now(), text, date: new Date().toISOString() };
    ann.comments.push(comment);
    document.getElementById('ann-compose-text').value = '';
    markDirty();
    renderThread();
    checkPendingReload();

    // Build history from all prior comments in this thread (role inferred by 🤖 prefix)
    const history = ann.comments
      .filter(c => c.id !== comment.id)
      .map(c => ({
        role: c.id.startsWith('ai_') ? 'assistant' : 'user',
        content: c.text,
      }));

    // Always POST to /comment — no AI-forward guard
    fetch('/comment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadId: ann.id,
        commentId: comment.id,
        anchor: ann.anchor,
        quote: ann.anchor?.quote ?? '',
        comment: text,
        history,
      }),
    }).catch(() => {});
  }

  /* ── Dirty / save bar ── */
  function markDirty() {
    dirty = true;
    document.getElementById('ann-save-bar').classList.add('visible');
    document.getElementById('ann-save-msg').style.display = 'none';
  }

  document.getElementById('ann-save-btn').addEventListener('click', () => {
    // POST to server to merge sidecar into HTML on disk
    fetch('/annotate', { method: 'POST' })
      .then(() => {
        dirty = false;
        document.getElementById('ann-save-msg').style.display = 'inline';
        setTimeout(() => {
          if (!dirty) document.getElementById('ann-save-bar').classList.remove('visible');
        }, 2000);
      })
      .catch(() => {});
  });

  /* ── Toast notifications ── */
  function showToast(msg) {
    const container = document.getElementById('ann-toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'ann-toast';
    toast.textContent = msg;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  /* ── LLM status banner state ── */
  let reloadPending = false;
  let llmStatusTimer = null;

  function checkPendingReload() {
    if (reloadPending && !document.getElementById('ann-thread').classList.contains('open')) {
      reloadPending = false;
      document.getElementById('ann-llm-status').classList.remove('reload-pending', 'visible');
      location.reload();
    }
  }

  /* ── SSE client: auto-reload, toasts, reload on reconnect ── */
  function connectSSE() {
    const es = new EventSource('/events');

    es.addEventListener('reload', () => {
      if (document.getElementById('ann-thread').classList.contains('open')) {
        reloadPending = true;
        document.getElementById('ann-llm-status').classList.add('reload-pending', 'visible');
      } else {
        location.reload();
      }
    });

    es.addEventListener('llm-status', e => {
      let data = {};
      try { data = JSON.parse(e.data); } catch { /* ignore */ }
      const banner = document.getElementById('ann-llm-status');
      if (data.working) {
        if (llmStatusTimer) { clearTimeout(llmStatusTimer); }
        banner.classList.add('visible');
        llmStatusTimer = setTimeout(() => {
          banner.classList.remove('visible', 'reload-pending');
          reloadPending = false;
          llmStatusTimer = null;
        }, 5 * 60 * 1000);
      } else {
        if (llmStatusTimer) { clearTimeout(llmStatusTimer); llmStatusTimer = null; }
        banner.classList.remove('visible');
        checkPendingReload();
      }
    });

    es.addEventListener('toast', e => {
      let msg = e.data;
      try { msg = JSON.parse(e.data).message ?? msg; } catch { /* use raw data on parse failure */ }
      showToast(msg);
    });

    // onerror fires on disconnection; the browser's native EventSource
    // will auto-reconnect with Last-Event-ID, and the server will emit
    // a reload event in response, which the reload handler above handles.
  }

  connectSSE();

  /* ── URL hash: open thread on #ann-<id> ── */
  function checkUrlHash() {
    const m = location.hash.match(/^#ann-(.+)$/);
    if (m) {
      const ann = annotations.find(a => a.id === m[1]);
      if (ann) openThread(m[1]);
    }
  }

  window.addEventListener('hashchange', checkUrlHash);

  /* ── Utilities ── */
  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ── Initialise ── */
  applyHighlights();
  checkUrlHash();
})();
