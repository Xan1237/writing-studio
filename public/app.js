// Writing Studio front end — one writing surface with the Partner working inside it.
// Primitives (doc 04): selection, conversation (threads beside the material), alternatives,
// annotations (highlights on exact words), proposed edits (track changes on the page), inspector.

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => 'p_' + Math.random().toString(16).slice(2, 12);
const short = (s, n = 140) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>').replace(/\n/g, '<br>');

let S = null;
let sel = null; // stored selection {passageIds, text, start?, end?}
let pending = null; // {threadId, anchorPassageId, message, selectionText, started}
let syncTimer = null;
let syncing = Promise.resolve();
let inspectorTab = 'understanding';
let focusRecordId = null;
const openWhy = new Set();
const expandedRecords = new Set();
const editing = { understanding: null, instruction: null, record: null, reference: null, policy: null, option: null };

// ---------------------------------------------------------------- API

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: 'Bad response from server' }));
  if (!res.ok) {
    if (data.state) applyState(data.state, { doc: true });
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code;
    throw err;
  }
  return data;
}

function applyState(state, { doc = false } = {}) {
  const first = !S;
  S = state;
  // Only server-side document changes (accept, undo, reset) rebuild the editable text.
  // A sync response never does, so words typed while it was in flight are never overwritten.
  if (first || doc) renderDoc();
  renderBelow();
  renderInspector();
  renderStatus();
}

async function act(method, url, body, doc = false) {
  try { applyState(await api(method, url, body), { doc }); } catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------- Document

const docEl = $('#doc');

function domPassages() {
  return [...docEl.querySelectorAll('.passage')].map((el) => ({ id: el.dataset.id, text: el.innerText.replace(/\n+$/, '') }));
}
const passageEl = (id) => docEl.querySelector(`.passage[data-id="${id}"]`);
const blockEl = (id) => docEl.querySelector(`.block[data-id="${id}"]`);

function renderDoc() {
  const activeId = document.activeElement?.classList?.contains('passage') ? document.activeElement.dataset.id : null;
  docEl.innerHTML = '';
  for (const p of S.doc.passages) docEl.appendChild(makeBlock(p));
  if (activeId) passageEl(activeId)?.focus();
  renderAllMargins();
}

function makeBlock(p) {
  const b = document.createElement('div');
  b.className = 'block';
  b.dataset.id = p.id;
  b.innerHTML = `<button class="keep" contenteditable="false" tabindex="-1"></button><div class="passage" data-id="${p.id}" spellcheck="true"></div><aside class="margin" contenteditable="false"></aside><div class="below" contenteditable="false"></div>`;
  const el = $('.passage', b);
  el.contentEditable = 'plaintext-only';
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
  el.textContent = p.text;
  $('.keep', b).addEventListener('mousedown', (e) => e.preventDefault());
  $('.keep', b).addEventListener('click', () => toggleKeep(p.id));
  return b;
}

function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 450); }
function syncNow() {
  clearTimeout(syncTimer);
  const passages = domPassages();
  syncing = syncing.then(async () => {
    try { applyState(await api('PUT', '/api/document', { passages })); } catch (e) { toast(e.message, true); }
  });
  return syncing;
}

function caretOffset(el) {
  const s = window.getSelection();
  if (!s.rangeCount) return 0;
  const r = s.getRangeAt(0);
  const pre = r.cloneRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}
function placeCaret(el, offset) {
  el.focus();
  const r = textRange(el, offset, offset) || (() => { const x = document.createRange(); x.selectNodeContents(el); x.collapse(false); return x; })();
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function textRange(el, start, end) {
  const range = document.createRange();
  let pos = 0, started = false;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n = w.nextNode();
  if (!n) { if (start === 0) { range.setStart(el, 0); range.setEnd(el, 0); return range; } return null; }
  while (n) {
    const len = n.length;
    if (!started && start <= pos + len) { range.setStart(n, start - pos); started = true; }
    if (started && end <= pos + len) { range.setEnd(n, end - pos); return range; }
    pos += len;
    n = w.nextNode();
  }
  return null;
}
function insertBlocksAfter(block, texts) {
  let last = block;
  const made = [];
  for (const t of texts) { const b = makeBlock({ id: rid(), text: t }); last.after(b); last = b; made.push(b); }
  return made;
}

docEl.addEventListener('input', (e) => {
  // Only the writing itself: typing in a thread reply or a variation editor is not a document edit.
  if (!e.target.closest?.('.passage')) return;
  scheduleSync();
  const pEl = e.target.closest?.('.passage');
  const id = pEl?.dataset.id;
  if (id) { scheduleLive(id); renderMargin(id); }
  // Writing an answer below a margin question re-reads the paragraph that asked, so the question can resolve.
  const asker = pEl?.dataset.answers;
  if (asker) { const st = ls(asker); clearTimeout(st.answerTimer); st.answerTimer = setTimeout(() => liveReadNow(asker, { force: true }), 1200); }
  paintHighlights();
  updateEmpty();
  hideTip();
});
docEl.addEventListener('keydown', (e) => {
  const el = e.target.closest?.('.passage');
  if (!el) return;
  const block = el.closest('.block');
  if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    const text = el.innerText.replace(/\n+$/, '');
    const off = caretOffset(el);
    el.textContent = text.slice(0, off);
    const [b] = insertBlocksAfter(block, [text.slice(off)]);
    placeCaret($('.passage', b), 0);
    scheduleSync();
    scheduleLive(el.dataset.id, 250); // a finished paragraph is read straight away
  } else if (e.key === 'Backspace' && caretOffset(el) === 0 && window.getSelection().isCollapsed) {
    const prev = block.previousElementSibling;
    if (!prev) return;
    e.preventDefault();
    const pEl = $('.passage', prev);
    const prevText = pEl.innerText.replace(/\n+$/, '');
    pEl.textContent = prevText + el.innerText.replace(/\n+$/, '');
    block.remove();
    placeCaret(pEl, prevText.length);
    scheduleSync();
  } else if (e.key === 'ArrowUp' && caretOffset(el) === 0) {
    const prev = block.previousElementSibling;
    if (prev) { e.preventDefault(); const pe = $('.passage', prev); placeCaret(pe, pe.textContent.length); }
  } else if (e.key === 'ArrowDown' && caretOffset(el) === el.textContent.length) {
    const next = block.nextElementSibling;
    if (next) { e.preventDefault(); placeCaret($('.passage', next), 0); }
  }
});
docEl.addEventListener('paste', (e) => {
  const el = e.target.closest?.('.passage');
  if (!el) return;
  e.preventDefault();
  const pasted = (e.clipboardData.getData('text/plain') || '').replace(/\r\n/g, '\n');
  const chunks = pasted.split(/\n\s*\n|\n/).map((s) => s.trim()).filter(Boolean);
  const s = window.getSelection();
  if (!s.isCollapsed) s.deleteFromDocument();
  const text = el.innerText.replace(/\n+$/, '');
  const off = caretOffset(el);
  const before = text.slice(0, off), after = text.slice(off);
  if (chunks.length <= 1) {
    const ins = chunks[0] ?? pasted;
    el.textContent = before + ins + after;
    placeCaret(el, (before + ins).length);
  } else {
    el.textContent = before + chunks[0];
    const rest = chunks.slice(1);
    rest[rest.length - 1] += after;
    const made = insertBlocksAfter(el.closest('.block'), rest);
    const last = $('.passage', made[made.length - 1]);
    placeCaret(last, last.textContent.length - after.length);
  }
  scheduleSync();
  updateEmpty();
});
docEl.addEventListener('click', (e) => {
  const el = e.target.closest?.('.passage');
  if (!el) return;
  const off = caretOffset(el);
  const note = annotations().find((a) => a.passageId === el.dataset.id && a.start <= off && off <= a.end);
  if (note) flash(document.querySelector(`[data-note="${note.id}"]`));
});

function updateEmpty() {
  const has = domPassages().some((p) => p.text.trim()) || (S && Object.keys(S.threads).length);
  $('#empty-hint').classList.toggle('hidden', !!has);
}

async function toggleKeep(id) {
  await syncNow();
  const p = S.doc.passages.find((x) => x.id === id);
  await act('POST', `/api/passages/${id}/keep`, { kept: !p?.kept });
}

// ---------------------------------------------------------------- Highlights (shared attention + annotations)

function annotations() {
  if (!S) return [];
  const out = [];
  for (const c of Object.values(S.contributions)) {
    if (c.type !== 'observation' || c.dismissed || !c.targetId || !c.anchorText) continue;
    const el = passageEl(c.targetId);
    if (!el) continue;
    const i = el.textContent.indexOf(c.anchorText);
    if (i < 0) continue; // stale: the words are gone — never point at unrelated text
    out.push({ id: c.id, passageId: c.targetId, start: i, end: i + c.anchorText.length });
  }
  return out;
}

function paintHighlights() {
  if (!window.CSS?.highlights || typeof Highlight === 'undefined') return;
  const notes = new Highlight();
  for (const a of annotations()) { const r = textRange(passageEl(a.passageId), a.start, a.end); if (r) notes.add(r); }
  CSS.highlights.set('ws-note', notes);
  const attn = new Highlight();
  const target = pending?.selection || (askOpen() ? sel : null);
  if (target && target.passageIds.length === 1 && Number.isInteger(target.start)) {
    const el = passageEl(target.passageIds[0]);
    if (el && el.textContent.slice(target.start, target.end) === target.text) { const r = textRange(el, target.start, target.end); if (r) attn.add(r); }
  }
  CSS.highlights.set('ws-attn', attn);
  const groups = { 'live-q': new Highlight(), 'live-i': new Highlight(), 'live-c': new Highlight() };
  if (liveOn) {
    for (const m of liveMarks()) {
      const r = textRange(passageEl(m.passageId), m.start, m.end);
      if (r) groups[m.kind === 'interesting' ? 'live-i' : m.kind === 'craft' ? 'live-c' : 'live-q'].add(r);
    }
  }
  for (const [k, h] of Object.entries(groups)) CSS.highlights.set(k, h);
}

// ---------------------------------------------------------------- Selection → ask

const askbar = $('#askbar');
const askOpen = () => !$('#ask-form').classList.contains('hidden') && !askbar.classList.contains('hidden');

function readSelection() {
  const s = window.getSelection();
  if (!s.rangeCount || s.isCollapsed) return null;
  const r = s.getRangeAt(0);
  if (!docEl.contains(r.commonAncestorContainer)) return null;
  const text = s.toString().trim();
  if (!text) return null;
  const ids = [...docEl.querySelectorAll('.passage')].filter((p) => s.containsNode(p, true)).map((p) => p.dataset.id);
  if (!ids.length) return null;
  const out = { passageIds: ids, text, rect: r.getBoundingClientRect() };
  if (ids.length === 1) {
    const el = passageEl(ids[0]);
    const pre = r.cloneRange(); pre.selectNodeContents(el); pre.setEnd(r.startContainer, r.startOffset);
    const raw = s.toString();
    const lead = raw.length - raw.trimStart().length;
    out.start = pre.toString().length + lead;
    out.end = out.start + text.length;
  }
  return out;
}

function showAskHint(s) {
  const page = $('#page');
  const pr = page.getBoundingClientRect();
  askbar.style.top = `${s.rect.bottom - pr.top + page.scrollTop + 8}px`;
  askbar.style.left = `${Math.max(16, Math.min(s.rect.left - pr.left, pr.width - 460))}px`;
  askbar.classList.remove('hidden');
  $('#ask-hint').classList.remove('hidden');
  $('#ask-form').classList.add('hidden');
}
function openAsk() {
  if (!sel) return;
  $('#ask-hint').classList.add('hidden');
  $('#ask-form').classList.remove('hidden');
  $('#ask-quote').textContent = `“${short(sel.text, 180)}”`;
  $('#ask-input').value = '';
  $('#ask-input').focus();
  paintHighlights();
}
function closeAsk() { askbar.classList.add('hidden'); $('#ask-form').classList.add('hidden'); paintHighlights(); }

document.addEventListener('mouseup', (e) => { if (!askbar.contains(e.target)) setTimeout(captureSelection, 0); });
document.addEventListener('keyup', (e) => { if (e.shiftKey && e.key.startsWith('Arrow')) captureSelection(); });
function captureSelection() {
  const s = readSelection();
  if (s) { sel = s; showAskHint(s); }
  else if (!askOpen()) { askbar.classList.add('hidden'); }
}
$('#ask-hint').addEventListener('mousedown', (e) => e.preventDefault());
$('#ask-hint').addEventListener('click', openAsk);
$('#ask-form').addEventListener('submit', (e) => { e.preventDefault(); const m = $('#ask-input').value.trim(); if (m) send(m, { selection: sel }); });
askbar.querySelectorAll('.pill').forEach((b) => b.addEventListener('click', () => send(b.dataset.q, { selection: sel })));

$('#dock').addEventListener('submit', (e) => { e.preventDefault(); const m = $('#dock-input').value.trim(); if (m) send(m, { selection: null }); });
$('#dock').querySelectorAll('.pill').forEach((b) => b.addEventListener('click', () => send(b.dataset.q, { selection: null })));

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const s = readSelection();
    if (s) { sel = s; showAskHint(s); openAsk(); }
    else $('#dock-input').focus();
  } else if (e.key === 'Escape') {
    if (askOpen() || !askbar.classList.contains('hidden')) closeAsk();
    if (!inspector.classList.contains('hidden')) closeInspector();
  }
});

// ---------------------------------------------------------------- Turns

let tick = null;
async function send(message, { selection, threadId = null }) {
  if (pending) return toast('The Partner is still working on your last request.', true);
  await syncNow();
  const s = selection ? { passageIds: selection.passageIds, text: selection.text, start: selection.start, end: selection.end } : null;
  const thread = threadId && S.threads[threadId];
  pending = { threadId, anchorPassageId: thread ? thread.anchorPassageId : s ? s.passageIds[s.passageIds.length - 1] : null, message, selection: s, selectionText: s?.text, started: Date.now() };
  closeAsk();
  $('#dock-input').value = '';
  window.getSelection().removeAllRanges();
  renderBelow();
  paintHighlights();
  $('.thread.is-pending')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  tick = setInterval(() => { const t = $('.thread.is-pending .elapsed'); if (t) t.textContent = `${Math.round((Date.now() - pending.started) / 1000)}s`; }, 500);
  try {
    const st = await api('POST', '/api/turn', { message, selection: s, threadId, passages: domPassages() });
    pending = null;
    applyState(st);
    const th = document.querySelector(`.thread[data-thread="${st.turn.threadId}"]`);
    th?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (e) {
    pending = null;
    renderBelow();
    toast(e.message, true);
  } finally {
    clearInterval(tick);
    paintHighlights();
  }
}

// ---------------------------------------------------------------- Below each passage: proposals on the page + threads

function renderBelow() {
  if (!S) return;
  const passages = Object.fromEntries(S.doc.passages.map((p) => [p.id, p]));
  const domIds = new Set(domPassages().map((p) => p.id));
  const slots = new Map(); // passageId|'__end__'|'__start__' -> html[]
  const push = (k, h) => { if (!slots.has(k)) slots.set(k, []); slots.get(k).push(h); };

  // proposals as track changes / draft paragraphs at their exact place
  for (const pr of Object.values(S.proposals)) {
    if (!['pending', 'stale', 'blocked'].includes(pr.status)) continue;
    if (pr.operation === 'replace' && domIds.has(pr.targetId)) push(pr.targetId, ghostReplace(pr, passages[pr.targetId]));
    else if (pr.operation === 'insert_after') push(pr.anchorId === '__start__' ? '__start__' : domIds.has(pr.anchorId) ? pr.anchorId : '__end__', ghostInsert(pr));
  }
  // threads beside the material they concern
  const threads = Object.values(S.threads).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const t of threads) push(t.anchorPassageId && domIds.has(t.anchorPassageId) ? t.anchorPassageId : '__end__', threadCard(t));
  if (pending && !pending.threadId) push(pending.anchorPassageId && domIds.has(pending.anchorPassageId) ? pending.anchorPassageId : '__end__', pendingCard());

  for (const block of docEl.querySelectorAll('.block')) {
    const id = block.dataset.id;
    const p = passages[id];
    block.classList.toggle('kept', !!p?.kept);
    block.classList.toggle('has-proposal', Object.values(S.proposals).some((x) => x.status === 'pending' && x.targetId === id));
    const k = $('.keep', block);
    k.textContent = p?.kept ? '🔒' : '🔓';
    k.title = p?.kept ? 'Kept — the Partner cannot change this passage. Click to release.' : 'Keep this passage (protect it from Partner edits)';
    const below = $('.below', block);
    below.innerHTML = (slots.get(id) || []).join('');
    bindActions(below);
  }
  $('#start-ghosts').innerHTML = (slots.get('__start__') || []).join('');
  bindActions($('#start-ghosts'));
  $('#end-threads').innerHTML = (slots.get('__end__') || []).join('');
  bindActions($('#end-threads'));
  updateEmpty();
  paintHighlights();
  requestAnimationFrame(layoutMargins);
  renderReviewBar();
  if (previewing && !document.contains(previewing)) previewing = null;
}

function ghostReplace(pr, p) {
  const text = p?.text ?? '';
  let body;
  const i = text.indexOf(pr.original);
  if (pr.status === 'pending' && i >= 0) {
    body = `${esc(text.slice(0, i))}${wordDiff(pr.original, pr.proposed)}${esc(text.slice(i + pr.original.length))}`;
  } else {
    body = wordDiff(pr.original, pr.proposed);
  }
  return `<div class="ghost replace s-${pr.status}" data-proposal="${pr.id}">
    <div class="ghost-text" data-proposed="${pr.id}">${body}</div>
    ${proposalBar(pr)}
  </div>`;
}
function ghostInsert(pr) {
  return `<div class="ghost insert s-${pr.status}" data-proposal="${pr.id}">
    <div class="ghost-text" data-proposed="${pr.id}"><ins>${esc(pr.proposed)}</ins></div>
    ${proposalBar(pr)}
  </div>`;
}
function proposalBar(pr) {
  const c = S.contributions[pr.contributionId];
  const label = pr.operation === 'insert_after' ? 'Partner draft' : 'Suggested change';
  if (pr.status === 'pending') {
    return `<div class="ghost-bar"><span class="spark">✦</span><span class="muted">${label}</span>
      <button class="btn accept" data-accept="${pr.id}">Accept</button><button class="btn" data-edit-accept="${pr.id}">Edit</button><button class="btn" data-reject="${pr.id}">Reject</button>
      ${c ? whyButton(c) : ''}</div>${c ? whyPanel(c) : ''}`;
  }
  return `<div class="ghost-bar warn"><span>${pr.status === 'stale' ? 'Out of date' : pr.status === 'blocked' ? 'Blocked' : pr.status}: ${esc(pr.statusReason)}</span>
    ${pr.status === 'stale' ? `<button class="btn" data-fresh="${pr.id}">Ask again</button>` : ''}<button class="btn" data-reject="${pr.id}">Dismiss</button></div>`;
}

function threadCard(t) {
  const msgs = S.conversation.filter((m) => m.threadId === t.id);
  const isPending = pending && pending.threadId === t.id;
  const asks = msgs.filter((m) => m.role === 'writer');
  if (t.collapsed && !isPending) {
    return `<div class="thread collapsed" data-thread="${t.id}"><button class="link" data-expand="${t.id}">✦ ${asks.length} exchange${asks.length === 1 ? '' : 's'} · “${esc(short(asks[0]?.text, 60))}”</button></div>`;
  }
  const parts = [];
  for (const m of msgs) {
    if (m.role === 'writer') {
      parts.push(`<div class="you">${m.selectionText && m === msgs[0] ? `<span class="q">“${esc(short(m.selectionText, 120))}”</span> ` : ''}${esc(m.text)}</div>`);
    } else if (m.role === 'system') {
      parts.push(`<div class="sys">${esc(m.text)}</div>`);
    } else {
      const rec = S.records.find((r) => r.id === m.recordId);
      if (rec?.mode === 'mock') parts.push('<div class="sys">MOCK reply — development only, not the live Partner.</div>');
      for (const id of m.contributionIds || []) parts.push(contribution(S.contributions[id], t));
    }
  }
  if (isPending) parts.push(`<div class="you">${esc(pending.message)}</div><div class="thinking">✦ <span>thinking</span> <span class="elapsed"></span></div>`);
  return `<div class="thread ${isPending ? 'is-pending' : ''}" data-thread="${t.id}">
    <button class="collapse" data-collapse="${t.id}" title="Fold this thread">–</button>
    ${parts.join('')}
    ${isPending ? '' : `<form class="reply" data-reply="${t.id}"><input placeholder="Reply…" autocomplete="off"></form>`}
  </div>`;
}
function pendingCard() {
  return `<div class="thread is-pending">${pending.selectionText ? `<div class="you"><span class="q">“${esc(short(pending.selectionText, 120))}”</span> ${esc(pending.message)}</div>` : `<div class="you">${esc(pending.message)}</div>`}
    <div class="thinking">✦ <span>thinking</span> <span class="elapsed"></span></div></div>`;
}

function contribution(c, t) {
  if (!c) return '';
  const why = whyButton(c);
  switch (c.type) {
    case 'message':
      return `<div class="pc msg"><div class="ptext">${md(c.text)}</div><div class="meta">${why}</div>${whyPanel(c)}</div>`;
    case 'observation': {
      const el = c.targetId && passageEl(c.targetId);
      const stale = c.anchorText && (!el || !el.textContent.includes(c.anchorText));
      return `<div class="pc note ${stale ? 'stale' : ''} ${c.dismissed ? 'dismissed' : ''}" data-note="${c.id}">
        ${c.anchorText ? `<button class="anchor" data-goto-note="${c.id}">“${esc(short(c.anchorText, 80))}”</button>` : ''}
        <div class="ptext">${md(c.text)}</div>
        <div class="meta">${stale ? '<span class="tag">text changed since</span>' : ''}${c.dismissed ? '<span class="tag">dismissed</span>' : `<button class="link" data-dismiss="${c.id}">Dismiss</button>`}${why}</div>${whyPanel(c)}</div>`;
    }
    case 'options': {
      const targeted = !!(c.targetId && c.optionOriginal);
      const used = c.options.find((o) => o.proposalId && S.proposals[o.proposalId]?.status === 'accepted');
      return `<div class="pc options">${c.text ? `<div class="ptext">${md(c.text)}</div>` : ''}
        <div class="var-head"><span class="var-count">${c.options.length} variation${c.options.length === 1 ? '' : 's'}</span>${targeted ? '<span class="muted">hover to preview in your text · ← → to flip</span>' : ''}</div>
        <div class="alts ${targeted ? 'targeted' : ''}" data-variations="${c.id}" tabindex="${targeted ? 0 : -1}">${c.options.map((o, idx) => {
          const pr = o.proposalId && S.proposals[o.proposalId];
          const isUsed = pr?.status === 'accepted';
          const editingThis = editing.option === o.id;
          return `<div class="alt ${isUsed ? 'used' : ''} ${used && !isUsed ? 'dim' : ''}" data-var="${c.id}|${o.id}" data-idx="${idx}">
            <div class="alt-label">${esc(o.label)}${isUsed ? '<span class="in-draft">✓ in your draft</span>' : ''}</div>
            ${editingThis ? `<textarea class="alt-edit" data-alt-edit="${o.id}" rows="4">${esc(o.text)}</textarea>`
              : `<div class="alt-text">${targeted ? changedWords(c.optionOriginal, o.text) : esc(o.text)}</div>`}
            <div class="alt-actions">
              ${targeted
                ? (isUsed ? `<button class="btn" data-undo="${pr.id}">Undo</button>`
                  : editingThis ? `<button class="btn accept" data-use-option="${c.id}|${o.id}|edit">Use my version</button><button class="link" data-alt-cancel>Cancel</button>`
                  : `<button class="btn accept" data-use-option="${c.id}|${o.id}">Use this</button><button class="link" data-alt-editbtn="${o.id}">Edit</button>`)
                : `<button class="btn" data-develop="${t.id}|${esc(o.label)}">Develop this</button>`}
              <button class="link" data-copy="${esc(o.text)}">Copy</button>
            </div></div>`;
        }).join('')}</div>
        ${targeted ? `<div class="refine" data-refine="${t.id}|${c.id}">
          <span class="refine-label">More variations:</span>
          ${['Shorter', 'Bolder', 'Plainer', 'Closer to my voice', 'A different angle'].map((r) => `<button class="refine-chip" data-refine-q="${esc(r)}">${esc(r)}</button>`).join('')}
          <form class="refine-form" data-refine-form="${t.id}|${c.id}"><input placeholder="…or say how" autocomplete="off"></form>
        </div>` : ''}
        <div class="meta"><span class="muted">Your original stays as it is until you choose.</span>${why}</div>${whyPanel(c)}</div>`;
    }
    case 'proposal': {
      const pr = S.proposals[c.proposalId];
      const where = pr.targetId || pr.anchorId;
      const here = where === t.anchorPassageId;
      const state = { pending: here ? 'on the page above' : 'on the page', accepted: 'accepted', rejected: 'rejected', undone: 'accepted, then undone', stale: 'out of date', blocked: 'blocked', invalid: 'could not be placed' }[pr.status];
      return `<div class="pc prop"><div class="ptext">${c.text ? md(c.text) : ''} <span class="muted">— ${pr.operation === 'insert_after' ? 'drafted' : 'suggested a change'}, ${esc(state)}</span>
        ${pr.status === 'invalid' ? `<div class="sys">${esc(pr.statusReason)}</div>` : ''}</div>
        <div class="meta">${pr.status === 'pending' && where && where !== '__start__' ? `<button class="link" data-goto="${where}">Show</button>` : ''}${pr.status === 'accepted' ? `<button class="link" data-undo="${pr.id}">Undo</button>` : ''}${why}</div>${whyPanel(c)}</div>`;
    }
    case 'understanding_update': {
      const u = S.understanding.find((x) => x.id === c.understandingId);
      if (!u) return '';
      if (editing.understanding === u.id && !inspectorVisible()) {
        return `<div class="pc chip"><input class="inline-edit" data-u-inline="${u.id}" value="${esc(u.text)}"><button class="btn accept" data-u-inline-save="${u.id}">Save</button><button class="link" data-u-inline-cancel>Cancel</button></div>`;
      }
      return `<div class="pc chip ${u.status === 'removed' ? 'dismissed' : ''}"><span class="tag ${u.basis}">${u.basis === 'inferred' ? 'Partner infers' : 'You said'}</span> ${esc(u.text)}
        ${u.status === 'removed' ? '<span class="muted">removed</span>' : `<button class="link" data-u-correct="${u.id}">Correct</button><button class="link" data-remove-understanding="${u.id}">Remove</button>`}</div>`;
    }
    case 'policy_update': {
      const ps = S.policySuggestions[c.policySuggestionId];
      if (ps?.status === 'pending' && editing.policy === ps.id) {
        return `<div class="pc chip"><input class="inline-edit" data-pol-inline="${ps.id}" value="${esc(ps.text)}"><button class="btn accept" data-pol-inline-save="${ps.id}">Use it</button><button class="link" data-pol-inline-cancel>Cancel</button></div>`;
      }
      return `<div class="pc chip"><span class="tag policy">Suggested instruction</span> ${esc(c.text)}
        ${ps?.status === 'pending' ? `<button class="btn accept" data-policy="${ps.id}|approve">Use it</button><button class="link" data-policy="${ps.id}|edit">Edit</button><button class="link" data-policy="${ps.id}|decline">No</button>` : `<span class="muted">${esc(ps?.status)}</span>`}${why}${whyPanel(c)}</div>`;
    }
  }
  return '';
}

function whyButton(c) { return `<button class="link why" data-why="${c.id}">${openWhy.has(c.id) ? 'Hide why' : 'Why?'}</button>`; }

function whyPanel(c) {
  if (!openWhy.has(c.id)) return '';
  const rec = S.records.find((r) => r.id === c.recordId);
  const lib = Object.fromEntries(S.library.map((r) => [r.id, r]));
  const supplied = rec?.request.activeRecords || [];
  const cited = c.cited.map((id) => {
    const at = supplied.find((s) => s.id === id);
    const r = lib[id];
    const src = r?.sources?.[0];
    return `<li><b>${esc(r?.title || id)}</b> <span class="muted">${esc(id)} v${at?.version ?? '?'}</span>${src ? ` · <a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.label)}</a>` : ''}</li>`;
  }).join('');
  const entry = rec?.contributions.find((x) => x.contributionId === c.id);
  return `<div class="whybox">
    <div><span class="k">Reason given</span> ${esc(c.reason) || '<span class="muted">none</span>'}</div>
    <div><span class="k">Practices cited</span> ${cited ? `<ul>${cited}</ul>` : '<span class="muted">none (that’s allowed)</span>'}</div>
    ${c.suppressedCitations?.length ? `<div class="warn">Ignored citation to practice(s) not supplied on this turn: ${c.suppressedCitations.map(esc).join(', ')}</div>` : ''}
    <div><span class="k">What happened</span> ${esc(outcomeOf(c, entry))}</div>
    <div class="muted small">The reason is the Partner’s account at the time, not a trace of its internal reasoning. ${supplied.length} practices were available on this turn. ${rec ? `Served by ${esc(rec.servedModels.join(', ') || rec.requestedModel)}.` : ''}</div>
    <button class="link" data-open-record="${c.recordId}">Open the full record</button>
  </div>`;
}

function outcomeOf(c, entry) {
  if (c.proposalId) {
    const pr = S.proposals[c.proposalId];
    const map = { pending: 'Waiting on you — the writing is unchanged until you accept.', accepted: pr.applied?.writerModified ? 'You accepted it with your own changes.' : 'You accepted it.', rejected: 'You rejected it; the writing is unchanged.', undone: 'Accepted, then undone; the passage was restored.', stale: `Out of date: ${pr.statusReason}`, blocked: `Blocked: ${pr.statusReason}`, invalid: `Not placed: ${pr.statusReason}` };
    return map[pr.status] || pr.status;
  }
  if (c.policySuggestionId) {
    const ps = S.policySuggestions[c.policySuggestionId];
    return ps.status === 'pending' ? 'Suggested instruction, not active unless you approve it.' : ps.status === 'approved' ? 'You approved it; it is an active instruction.' : 'You declined it.';
  }
  if (c.dismissed) return 'You dismissed it; the writing is unchanged.';
  return entry?.outcome || 'The writing stayed unchanged.';
}

function bindActions(root) {
  const on = (q, fn) => root.querySelectorAll(q).forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); fn(el, e); }));
  on('[data-why]', (b) => { const id = b.dataset.why; openWhy.has(id) ? openWhy.delete(id) : openWhy.add(id); renderBelow(); });
  on('[data-accept]', (b) => accept(b.dataset.accept, b));
  on('[data-edit-accept]', (b) => editAccept(b.dataset.editAccept, b));
  on('[data-reject]', (b) => act('POST', `/api/proposals/${b.dataset.reject}/reject`));
  on('[data-undo]', async (b) => { await syncNow(); act('POST', `/api/proposals/${b.dataset.undo}/undo`, { passages: domPassages() }, true); });
  on('[data-fresh]', (b) => askFresh(b.dataset.fresh));
  on('[data-goto]', (b) => flash(blockEl(b.dataset.goto)));
  on('[data-goto-note]', (b) => gotoNote(b.dataset.gotoNote));
  on('[data-copy]', (b) => { navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); });
  on('[data-propose-option]', (b) => { const [cid, oid] = b.dataset.proposeOption.split('|'); act('POST', `/api/contributions/${cid}/options/${oid}/propose`); });
  on('[data-use-option]', (b) => { const [cid, oid, mode] = b.dataset.useOption.split('|'); useOption(cid, oid, mode === 'edit' ? document.querySelector(`[data-alt-edit="${oid}"]`)?.value : undefined, b); });
  on('[data-alt-editbtn]', (b) => {
    editing.option = b.dataset.altEditbtn; clearPreview(); renderBelow();
    const ta = document.querySelector(`[data-alt-edit="${b.dataset.altEditbtn}"]`);
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  });
  on('[data-alt-cancel]', () => { editing.option = null; renderBelow(); });
  on('[data-refine-q]', (b) => refineVariations(b.closest('[data-refine]').dataset.refine, b.dataset.refineQ));
  root.querySelectorAll('[data-refine-form]').forEach((f) => f.addEventListener('submit', (e) => { e.preventDefault(); const v = $('input', f).value.trim(); if (v) refineVariations(f.dataset.refineForm, v); }));
  root.querySelectorAll('.alts.targeted .alt').forEach((card) => {
    card.addEventListener('mouseenter', () => previewVariation(card));
    card.addEventListener('mouseleave', () => clearPreview());
    card.addEventListener('focusin', () => previewVariation(card));
  });
  root.querySelectorAll('.alts.targeted').forEach((box) => box.addEventListener('keydown', (e) => {
    const cards = [...box.querySelectorAll('.alt')];
    let i = cards.findIndex((c) => c.classList.contains('previewed'));
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      i = e.key === 'ArrowRight' ? (i + 1) % cards.length : (i - 1 + cards.length) % cards.length;
      previewVariation(cards[i]);
    } else if (e.key === 'Enter' && i >= 0) {
      e.preventDefault();
      cards[i].querySelector('[data-use-option]')?.click();
    } else if (e.key === 'Escape') clearPreview();
  }));
  on('[data-develop]', (b) => { const [tid, label] = b.dataset.develop.split('|'); send(`Develop this direction: ${label}`, { selection: null, threadId: tid }); });
  on('[data-dismiss]', (b) => act('POST', `/api/contributions/${b.dataset.dismiss}/dismiss`));
  on('[data-collapse]', (b) => act('PATCH', `/api/threads/${b.dataset.collapse}`, { collapsed: true }));
  on('[data-expand]', (b) => act('PATCH', `/api/threads/${b.dataset.expand}`, { collapsed: false }));
  on('[data-u-correct]', (b) => { editing.understanding = b.dataset.uCorrect; renderBelow(); root.querySelector?.(`[data-u-inline="${b.dataset.uCorrect}"]`)?.focus(); });
  on('[data-u-inline-save]', (b) => { const id = b.dataset.uInlineSave; const text = document.querySelector(`[data-u-inline="${id}"]`).value; editing.understanding = null; steer('PATCH', `/api/understanding/${id}`, { text }, 'Corrected — the Partner will use your version'); });
  on('[data-u-inline-cancel]', () => { editing.understanding = null; renderBelow(); });
  on('[data-remove-understanding]', (b) => act('DELETE', `/api/understanding/${b.dataset.removeUnderstanding}`));
  on('[data-policy]', (b) => decidePolicy(...b.dataset.policy.split('|')));
  on('[data-pol-inline-save]', (b) => { const id = b.dataset.polInlineSave; const text = document.querySelector(`[data-pol-inline="${id}"]`).value; editing.policy = null; steer('POST', `/api/policy-suggestions/${id}`, { approve: true, text }, 'Instruction added'); });
  on('[data-pol-inline-cancel]', () => { editing.policy = null; renderBelow(); });
  on('[data-open-record]', (b) => { focusRecordId = b.dataset.openRecord; expandedRecords.add(focusRecordId); openInspector('records'); });
  root.querySelectorAll('[data-reply]').forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('input', f).value.trim();
    if (v) send(v, { selection: null, threadId: f.dataset.reply });
  }));
}
const bindCardActions = bindActions; // used by the inspector

async function accept(id, btn, editedText) {
  if (btn) btn.disabled = true; // one request per click; the server is idempotent as well
  await syncNow();
  try {
    const st = await api('POST', `/api/proposals/${id}/accept`, { passages: domPassages(), editedText });
    applyState(st, { doc: true });
    const pr = st.proposals[id];
    flash(blockEl(pr.applied?.passageId));
    if (pr.applied?.passageId) scheduleLive(pr.applied.passageId, 200);
    toast(st.alreadyApplied ? 'Already applied — nothing changed.' : 'Accepted.', false, st.alreadyApplied ? null : { label: 'Undo', fn: () => act('POST', `/api/proposals/${id}/undo`, { passages: domPassages() }, true) });
  } catch (e) { toast(e.message, true); }
}

function editAccept(id, btn) {
  const box = document.querySelector(`[data-proposed="${id}"]`);
  if (!box) return;
  const pr = S.proposals[id];
  box.innerHTML = `<textarea class="edit-proposal" rows="3">${esc(pr.proposed)}</textarea><div class="row"><button class="btn accept" data-confirm>Accept my version</button><button class="link" data-cancel>Cancel</button></div>`;
  const ta = $('textarea', box);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  $('[data-confirm]', box).addEventListener('click', (e) => accept(id, e.target, ta.value));
  $('[data-cancel]', box).addEventListener('click', () => renderBelow());
  btn.disabled = true;
}

function askFresh(id) {
  const pr = S.proposals[id];
  const p = S.doc.passages.find((x) => x.id === pr.targetId);
  if (!p) return toast('That passage is gone.', true);
  send('I changed this passage since your suggestion. Suggest a fresh revision of it as it stands now.', { selection: { passageIds: [p.id], text: p.text, start: 0, end: p.text.length }, threadId: null });
}

async function decidePolicy(id, action) {
  if (action === 'edit') { editing.policy = id; renderBelow(); document.querySelector(`[data-pol-inline="${id}"]`)?.focus(); return; }
  return steer('POST', `/api/policy-suggestions/${id}`, { approve: action === 'approve' }, action === 'approve' ? 'Instruction added' : 'Declined');
}

function flash(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}
function gotoNote(id) {
  const a = annotations().find((x) => x.id === id);
  if (!a) return toast('Those words are no longer in the draft.', true);
  flash(blockEl(a.passageId));
  const r = textRange(passageEl(a.passageId), a.start, a.end);
  if (r) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
}

// ---------------------------------------------------------------- Inspector ("My Partner")

const inspector = $('#inspector');
const TABS = [
  ['helps', 'How it helps'],
  ['knows', 'What it knows'],
  ['craft', 'Craft'],
  ['references', 'References'],
  ['activity', 'Activity'],
];
const TAB_ALIAS = { understanding: 'knows', instructions: 'helps', library: 'craft', records: 'activity' };
let craftQuery = '';
const openInfluences = new Set();
let lastActivePassage = null;
docEl.addEventListener('focusin', (e) => { const id = e.target.closest?.('.passage')?.dataset.id; if (id) lastActivePassage = id; });

function openInspector(tab) {
  if (tab) inspectorTab = TAB_ALIAS[tab] || tab;
  if (!TABS.some(([k]) => k === inspectorTab)) inspectorTab = 'helps';
  inspector.classList.remove('hidden');
  document.body.classList.add('inspecting');
  $('#partner-btn').setAttribute('aria-expanded', 'true');
  renderInspector();
  if (focusRecordId) setTimeout(() => document.getElementById(`rec-${focusRecordId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
}
function closeInspector() {
  inspector.classList.add('hidden');
  document.body.classList.remove('inspecting');
  $('#partner-btn').setAttribute('aria-expanded', 'false');
}
$('#partner-btn').addEventListener('click', () => (inspector.classList.contains('hidden') ? openInspector() : closeInspector()));
$('#close-inspector').addEventListener('click', closeInspector);

// A settings change reaches the next request; show it by re-reading the paragraph you are on.
async function steer(method, url, body, msg = 'Saved — the Partner will use this from now on') {
  try {
    applyState(await api(method, url, body));
    toast(msg);
    flashSummary();
    const ids = [lastActivePassage, ...domPassages().filter((p) => p.text.trim()).map((p) => p.id).reverse()].filter(Boolean);
    const target = ids.find((id) => passageEl(id)?.textContent.trim());
    if (target && liveOn && liveAvailable()) setTimeout(() => liveReadNow(target, { force: true }), 600);
  } catch (e) { toast(e.message, true); }
}
function flashSummary() { const el = $('.pp-summary'); if (el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); } }

function renderInspector() {
  if (!S || inspector.classList.contains('hidden')) return;
  const body = $('#inspector-body');
  const scroll = body.scrollTop;
  const activeIns = S.instructions.filter((i) => i.active).length;
  const activeRec = S.library.filter((r) => r.active).length;
  const known = S.understanding.filter((u) => u.status === 'active').length;
  const pending = Object.values(S.policySuggestions).filter((p) => p.status === 'pending').length;
  $('#inspector-head-body').innerHTML = `
    <div class="pp-card">
      <div class="pp-avatar">✦</div>
      <div class="pp-meta">
        <div class="pp-name">Your Partner</div>
        <div class="pp-summary">Follows <b>${activeIns}</b> instruction${activeIns === 1 ? '' : 's'} · draws on <b>${activeRec}</b> practices · knows <b>${known}</b> thing${known === 1 ? '' : 's'} about you</div>
        <div class="pp-status">${S.meta.live && liveOn ? `<span class="dot on"></span>Reading along (${esc(S.meta.liveModel)})` : '<span class="dot"></span>Live reading off'} · answers with ${esc(S.meta.model === 'claude CLI default' ? 'your Claude' : S.meta.model)}</div>
      </div>
    </div>
    <nav class="pp-tabs" role="tablist">${TABS.map(([k, label]) => `<button role="tab" class="pp-tab ${k === inspectorTab ? 'active' : ''}" data-tab="${k}">${label}${k === 'helps' && pending ? `<span class="badge-dot">${pending}</span>` : ''}</button>`).join('')}</nav>`;
  $('#inspector-head-body').querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { inspectorTab = b.dataset.tab; focusRecordId = null; renderInspector(); $('#inspector-body').scrollTop = 0; }));
  const render = { helps: renderHelps, knows: renderKnows, craft: renderCraft, references: renderReferences, activity: renderActivity }[inspectorTab];
  body.innerHTML = render();
  bindInspector(body);
  body.scrollTop = scroll;
}

// ---- How it helps
const SUGGESTED = [
  'Ask me for a counterexample when I overgeneralise.',
  'Never rewrite my sentences unless I ask; ask me a question instead.',
  'Point out clichés and stock phrases.',
  'Keep remarks to one short line.',
  'Show me a competing explanation before offering a rewrite.',
  'Treat this as a first draft: care about ideas, not polish.',
];
function renderHelps() {
  const dials = S.meta.dials;
  const pend = Object.values(S.policySuggestions).filter((p) => p.status === 'pending');
  const mine = S.instructions.filter((i) => i.origin !== 'dial');
  const has = new Set(S.instructions.map((i) => i.text.trim().toLowerCase()));
  const dialRow = ([key, d]) => {
    const cur = S.instructions.find((i) => i.dial === key);
    const level = cur?.level || d.levels.find(([, , t]) => !t)[0];
    const sends = d.levels.find(([k]) => k === level)[2];
    return `<div class="dial">
      <div class="dial-label">${esc(d.label)}</div>
      <div class="seg" role="radiogroup" aria-label="${esc(d.label)}">${d.levels.map(([k, label]) => `<button role="radio" aria-checked="${k === level}" class="${k === level ? 'on' : ''}" data-dial="${key}|${k}">${esc(label)}</button>`).join('')}</div>
      <div class="dial-sends">${sends ? `Sends: “${esc(sends)}”` : 'Default behaviour'}</div>
    </div>`;
  };
  return `
    ${pend.length ? `<section class="pp-section suggest">
      <h3>The Partner suggests</h3>
      ${pend.map((p) => editing.policy === p.id
        ? `<div class="card"><textarea class="pp-input" data-pol-text="${p.id}" rows="2">${esc(p.text)}</textarea><div class="row"><button class="btn accept" data-pol-save="${p.id}">Use this</button><button class="link" data-pol-cancel>Cancel</button></div></div>`
        : `<div class="card suggestion"><div class="card-text">“${esc(p.text)}”</div>${p.reason ? `<div class="card-sub">${esc(p.reason)}</div>` : ''}
          <div class="row"><button class="btn accept" data-policy="${p.id}|approve">Use it</button><button class="btn" data-pol-edit="${p.id}">Edit first</button><button class="link muted" data-policy="${p.id}|decline">No thanks</button></div></div>`).join('')}
    </section>` : ''}
    <section class="pp-section">
      <h3>Style</h3>
      <p class="pp-help">Each dial becomes a plain-language instruction the Partner follows on its very next read.</p>
      <div class="dials">${Object.entries(dials).map(dialRow).join('')}</div>
    </section>
    <section class="pp-section">
      <h3>Your instructions</h3>
      ${mine.map((i) => editing.instruction === i.id
        ? `<div class="card"><textarea class="pp-input" data-i-text="${i.id}" rows="2">${esc(i.text)}</textarea><div class="row"><button class="btn accept" data-i-save="${i.id}">Save</button><button class="link" data-i-cancel>Cancel</button></div></div>`
        : `<div class="card instr ${i.active ? '' : 'off'}">
            <label class="switch-ui" title="${i.active ? 'On' : 'Off'}"><input type="checkbox" data-i-toggle="${i.id}" ${i.active ? 'checked' : ''}><span></span></label>
            <div class="card-text editable" data-i-edit="${i.id}" title="Click to edit">${esc(i.text)}</div>
            ${i.origin === 'partner_approved' ? '<span class="pill-tag">suggested by Partner</span>' : ''}
            <button class="icon-btn" data-i-del="${i.id}" title="Remove">×</button>
          </div>`).join('') || '<div class="empty-card">No instructions yet. Add one, or pick a suggestion below.</div>'}
      <form class="add-row" id="i-form"><input class="pp-input" id="i-new" placeholder="Tell the Partner how to help, in your own words…" autocomplete="off"><button class="btn accept" id="i-add">Add</button></form>
      <div class="quick">${SUGGESTED.filter((t) => !has.has(t.toLowerCase())).map((t) => `<button class="quick-chip" data-quick="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>
    </section>`;
}

// ---- What it knows
const CATS = [['undertaking', 'The piece', 'What you are trying to find out or say'], ['person', 'You', 'What you know and how you like to work'], ['work', 'The draft', 'Choices and open questions in the writing'], ['relationship', 'Working together', 'Help you welcomed, rejected or corrected']];
function renderKnows() {
  const active = S.understanding.filter((u) => u.status === 'active');
  const turnIndex = Object.fromEntries(S.conversation.filter((m) => m.role === 'writer').map((m) => [m.turnId, m.text]));
  const card = (u) => editing.understanding === u.id
    ? `<div class="card"><textarea class="pp-input" data-u-text="${u.id}" rows="2">${esc(u.text)}</textarea>
        <div class="row"><select class="pp-select" data-u-cat="${u.id}">${CATS.map(([c, l]) => `<option value="${c}" ${c === u.category ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn accept" data-u-save="${u.id}">Save correction</button><button class="link" data-u-cancel>Cancel</button></div></div>`
    : `<div class="card know">
        <span class="basis-tag ${u.basis}">${u.basis === 'inferred' ? 'Guess' : 'You said'}</span>
        <div class="card-text editable" data-u-edit="${u.id}" title="Click to correct">${esc(u.text)}</div>
        <button class="icon-btn" data-u-remove="${u.id}" title="Forget this">×</button>
        ${u.source.turnId && turnIndex[u.source.turnId] ? `<div class="card-sub">from “${esc(short(turnIndex[u.source.turnId], 50))}”</div>` : ''}
      </div>`;
  return `<p class="pp-help">What the Partner believes about you and the work. Guesses are marked. Click any line to correct it, and the next request uses your version.</p>
    ${CATS.map(([c, label, sub]) => {
      const items = active.filter((u) => u.category === c);
      return `<section class="pp-section"><h3>${label} <span class="h-sub">${sub}</span></h3>${items.map(card).join('') || '<div class="empty-card small">Nothing yet. It learns as you work.</div>'}</section>`;
    }).join('')}
    <form class="add-row" id="u-form"><select class="pp-select" id="u-new-cat">${CATS.map(([c, l]) => `<option value="${c}">${l}</option>`).join('')}</select><input class="pp-input" id="u-new-text" placeholder="Tell it something it should know…" autocomplete="off"><button class="btn accept">Add</button></form>`;
}

// ---- Craft
function renderCraft() {
  const infl = S.meta.influences;
  const q = craftQuery.trim().toLowerCase();
  const match = (r) => !q || [r.title, r.principle, r.notice, r.try].join(' ').toLowerCase().includes(q);
  const groups = [...infl.map((i) => ({ ...i, records: S.library.filter((r) => r.influence === i.id) })), { id: 'personal', name: 'Your own practices', source: null, records: S.library.filter((r) => r.influence === 'personal') }]
    .filter((g) => g.records.length);
  const active = S.library.filter((r) => r.active).length;
  const initials = (n) => n.split(/\s+/).map((w) => w[0]).filter((c) => /[A-Z]/i.test(c)).slice(0, 2).join('').toUpperCase();
  const practice = (r) => editing.record === r.id
    ? `<div class="practice-edit">
        ${[['title', 'Name'], ['principle', 'The idea'], ['notice', 'What to notice'], ['try', 'What to try'], ['conditions', 'When not to']].map(([k, label]) => `<label class="field"><span>${label}</span><textarea class="pp-input" data-r-field="${k}" rows="${k === 'title' ? 1 : 2}">${esc(r[k])}</textarea></label>`).join('')}
        <div class="row"><button class="btn accept" data-r-save="${r.id}">Save my version</button><button class="link" data-r-cancel>Cancel</button><span class="muted small">The original source stays attached.</span></div>
      </div>`
    : `<div class="practice ${r.active ? '' : 'off'}">
        <label class="switch-ui"><input type="checkbox" data-r-toggle="${r.id}" ${r.active ? 'checked' : ''}><span></span></label>
        <div class="practice-body">
          <div class="practice-title">${esc(r.title)}${r.adaptedByWriter ? '<span class="pill-tag">your version</span>' : ''}</div>
          <div class="practice-text">${esc(r.notice ? `${r.notice} ${r.try && r.try !== r.principle ? '→ ' + r.try : ''}` : r.try || r.principle)}</div>
          <div class="practice-foot">${(r.sources || []).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label.split('—')[0].trim())} ↗</a>`).join(' ')}<button class="link" data-r-edit="${r.id}">Adapt</button><span class="tech" title="Record id and version, as sent to the model">${esc(r.id)} · v${r.version}</span></div>
        </div>
      </div>`;
  return `<p class="pp-help">What the Partner notices and tries comes from these practices. Switch them on and off, or adapt one in your own words. <b>${active}</b> are on.</p>
    <input class="pp-input search" id="craft-q" placeholder="Search practices…" value="${esc(craftQuery)}" autocomplete="off">
    ${groups.map((g) => {
      const rs = g.records.filter(match);
      if (!rs.length) return '';
      const on = g.records.filter((r) => r.active).length;
      const open = q || openInfluences.has(g.id);
      return `<div class="influence ${open ? 'open' : ''}">
        <div class="inf-head" data-inf="${g.id}">
          <div class="inf-avatar">${g.id === 'personal' ? '★' : g.id === 'inf-studio' ? '✦' : initials(g.name)}</div>
          <div class="inf-name">${esc(g.name)}${g.source ? ` <a href="${esc(g.source.url)}" target="_blank" rel="noopener" class="inf-src" title="${esc(g.source.label)}">source ↗</a>` : ''}<div class="inf-count">${on} of ${g.records.length} on</div></div>
          <label class="switch-ui" title="All on/off"><input type="checkbox" data-inf-all="${g.id}" ${on === g.records.length ? 'checked' : ''}><span class="${on && on < g.records.length ? 'some' : ''}"></span></label>
          <span class="chev">${open ? '▾' : '▸'}</span>
        </div>
        ${open ? `<div class="inf-body">${rs.map(practice).join('')}</div>` : ''}
      </div>`;
    }).join('')}
    <section class="pp-section">
      <h3>Add your own practice</h3>
      <form id="r-form" class="stack">
        <input class="pp-input" id="r-new-title" placeholder="Name it — e.g. “Find the strongest objection”" autocomplete="off">
        <textarea class="pp-input" id="r-new-principle" rows="2" placeholder="What should the Partner notice or try?"></textarea>
        <div class="row"><button class="btn accept">Add practice</button></div>
      </form>
    </section>`;
}

// ---- References
function renderReferences() {
  const roles = [['material', 'Material', 'Content for your writing'], ['guidance', 'Guidance', 'Shapes how the Partner helps'], ['both', 'Both', '']];
  return `<p class="pp-help">Sources for this piece. A reference only changes how the Partner behaves if you set it to <b>Guidance</b>.</p>
    ${S.references.map((r) => `<div class="card ref">
      <div class="ref-head"><div class="ref-icon">❝</div><div class="ref-title">${esc(r.title)}${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https?:\/\//, '').slice(0, 48))} ↗</a>` : ''}</div><button class="icon-btn" data-ref-del="${r.id}" title="Remove">×</button></div>
      ${r.description ? `<div class="card-sub">${esc(r.description)}</div>` : ''}
      <div class="seg small">${roles.map(([k, label]) => `<button class="${r.role === k ? 'on' : ''}" data-ref-role="${r.id}|${k}" title="${esc(roles.find((x) => x[0] === k)[2])}">${label}</button>`).join('')}</div>
    </div>`).join('') || '<div class="empty-card">No references yet.</div>'}
    <section class="pp-section">
      <h3>Add a reference</h3>
      <form id="ref-form" class="stack">
        <input class="pp-input" id="ref-title" placeholder="Title" autocomplete="off">
        <input class="pp-input" id="ref-url" placeholder="Link (optional)" autocomplete="off">
        <textarea class="pp-input" id="ref-desc" rows="2" placeholder="What is it, and why does it matter here?"></textarea>
        <textarea class="pp-input" id="ref-text" rows="3" placeholder="Paste text from it (optional)"></textarea>
        <div class="row"><div class="seg small" id="ref-role">${roles.map(([k, label], i) => `<button type="button" class="${i === 0 ? 'on' : ''}" data-new-role="${k}">${label}</button>`).join('')}</div><button class="btn accept">Add reference</button></div>
      </form>
    </section>`;
}

// ---- Activity
function renderActivity() {
  const icon = (o) => (/accept/.test(o) ? '✓' : /reject|dismiss/.test(o) ? '✕' : /undone/.test(o) ? '↺' : /waiting|pending|awaiting/i.test(o) ? '…' : /stale|blocked|invalid|not placed/i.test(o) ? '!' : '•');
  const diff = (rec, i) => {
    const p = S.records[i - 1];
    if (!p) return '';
    const a = new Map(p.request.activeRecords.map((r) => [r.id, r])), b = new Map(rec.request.activeRecords.map((r) => [r.id, r]));
    const title = (id) => S.library.find((x) => x.id === id)?.title || id;
    const chips = [];
    for (const [id] of b) if (!a.has(id)) chips.push(`<span class="chg add">+ ${esc(title(id))}</span>`);
    for (const [id] of a) if (!b.has(id)) chips.push(`<span class="chg rem">− ${esc(title(id))}</span>`);
    const ia = new Set(p.request.instructions.map((x) => x.text)), ib = new Set(rec.request.instructions.map((x) => x.text));
    for (const t of ib) if (!ia.has(t)) chips.push(`<span class="chg add">+ “${esc(short(t, 48))}”</span>`);
    for (const t of ia) if (!ib.has(t)) chips.push(`<span class="chg rem">− “${esc(short(t, 48))}”</span>`);
    if (p.request.understanding.map((u) => u.text + u.basis).join() !== rec.request.understanding.map((u) => u.text + u.basis).join()) chips.push('<span class="chg">understanding updated</span>');
    return chips.length ? `<div class="chgs"><span class="chg-label">Changed since last turn</span>${chips.join('')}</div>` : '';
  };
  const items = S.records.map((rec, i) => ({ rec, i })).reverse().map(({ rec, i }) => {
    const open = expandedRecords.has(rec.id);
    const contribs = rec.contributions.map((c) => {
      const out = c.contributionId && S.contributions[c.contributionId] ? outcomeOf(S.contributions[c.contributionId], c) : c.outcome;
      const lib = c.cited.map((id) => S.library.find((x) => x.id === id)?.title || id);
      return `<li><span class="o-icon">${icon(out)}</span><div><b>${esc({ message: 'Said', options: 'Offered alternatives', proposal: 'Proposed an edit', observation: 'Noted', understanding_update: 'Learned', policy_update: 'Suggested an instruction' }[c.type] || c.type)}</b> <span class="muted">— ${esc(out)}</span>
        ${lib.length ? `<div class="cites">${lib.map((t) => `<span class="cite">${esc(t)}</span>`).join('')}</div>` : ''}
        ${c.suppressedCitations.length ? `<div class="warn small">Ignored a citation to something it wasn’t given: ${c.suppressedCitations.map(esc).join(', ')}</div>` : ''}</div></li>`;
    }).join('');
    return `<div class="tl-item ${rec.id === focusRecordId ? 'focus' : ''}" id="rec-${rec.id}">
      <div class="tl-dot ${rec.status}"></div>
      <div class="tl-body">
        <div class="tl-head"><span class="tl-ask">“${esc(short(rec.request.message, 90))}”</span><span class="tl-time">${time(rec.time)}</span></div>
        ${rec.request.selection ? `<div class="tl-sel">on “${esc(short(rec.request.selection.text, 70))}”</div>` : ''}
        ${diff(rec, i)}
        ${rec.error ? `<div class="warn small">${esc(rec.error)}</div>` : `<ul class="tl-out">${contribs}</ul>`}
        <div class="tl-foot"><span class="model-chip">${esc(rec.mode === 'mock' ? 'MOCK' : rec.servedModels.join(', ') || rec.requestedModel)}</span><span>${rec.request.activeRecords.length} practices · ${rec.request.instructions.length} instructions available</span>${rec.response?.durationMs ? `<span>${(rec.response.durationMs / 1000).toFixed(1)}s</span>` : ''}
          <button class="link" data-rec-toggle="${rec.id}">${open ? 'Hide request' : 'Show exact request'}</button></div>
        ${open ? `<pre class="raw">${esc(rec.request.systemPrompt)}\n\n────────\n\n${esc(rec.request.userPrompt)}</pre>` : ''}
      </div></div>`;
  }).join('');
  return `<p class="pp-help">Every time you asked: what the Partner had available, what it did and cited, and what happened to your writing. Live reads: ${S.liveReads || 0} so far.</p>
    <div class="timeline">${items || '<div class="empty-card">Nothing yet. Press ⌘K to ask the Partner something.</div>'}</div>`;
}

function bindInspector(root) {
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, (e) => fn(el, e)));
  // dials & instructions
  on('[data-dial]', 'click', (b) => { const [dial, level] = b.dataset.dial.split('|'); steer('POST', '/api/dials', { dial, level }, `${S.meta.dials[dial].label}: ${b.textContent}`); });
  on('#i-form', 'submit', (f, e) => { e.preventDefault(); const t = $('#i-new', root).value.trim(); if (t) steer('POST', '/api/instructions', { text: t }, 'Instruction added — watch the next read'); });
  on('[data-quick]', 'click', (b) => steer('POST', '/api/instructions', { text: b.dataset.quick }, 'Instruction added — watch the next read'));
  on('[data-i-toggle]', 'change', (c) => steer('PATCH', `/api/instructions/${c.dataset.iToggle}`, { active: c.checked }, c.checked ? 'Instruction on' : 'Instruction off'));
  on('[data-i-edit]', 'click', (el) => { editing.instruction = el.dataset.iEdit; renderInspector(); $(`[data-i-text="${el.dataset.iEdit}"]`)?.focus(); });
  on('[data-i-cancel]', 'click', () => { editing.instruction = null; renderInspector(); });
  on('[data-i-save]', 'click', (b) => { const id = b.dataset.iSave; const text = $(`[data-i-text="${id}"]`, root).value; editing.instruction = null; steer('PATCH', `/api/instructions/${id}`, { text }); });
  on('[data-i-del]', 'click', (b) => steer('DELETE', `/api/instructions/${b.dataset.iDel}`, null, 'Instruction removed'));
  on('[data-policy]', 'click', (b) => { const [id, action] = b.dataset.policy.split('|'); steer('POST', `/api/policy-suggestions/${id}`, { approve: action === 'approve' }, action === 'approve' ? 'Instruction added' : 'Declined'); });
  on('[data-pol-edit]', 'click', (b) => { editing.policy = b.dataset.polEdit; renderInspector(); });
  on('[data-pol-cancel]', 'click', () => { editing.policy = null; renderInspector(); });
  on('[data-pol-save]', 'click', (b) => { const id = b.dataset.polSave; const text = $(`[data-pol-text="${id}"]`, root).value; editing.policy = null; steer('POST', `/api/policy-suggestions/${id}`, { approve: true, text }, 'Instruction added'); });
  // understanding
  on('[data-u-edit]', 'click', (el) => { editing.understanding = el.dataset.uEdit; renderInspector(); $(`[data-u-text="${el.dataset.uEdit}"]`)?.focus(); });
  on('[data-u-cancel]', 'click', () => { editing.understanding = null; renderInspector(); });
  on('[data-u-save]', 'click', (b) => { const id = b.dataset.uSave; const text = $(`[data-u-text="${id}"]`, root).value; const category = $(`[data-u-cat="${id}"]`, root).value; editing.understanding = null; steer('PATCH', `/api/understanding/${id}`, { text, category }, 'Corrected — the Partner will use your version'); });
  on('[data-u-remove]', 'click', (b) => steer('DELETE', `/api/understanding/${b.dataset.uRemove}`, null, 'Forgotten'));
  on('#u-form', 'submit', (f, e) => { e.preventDefault(); const text = $('#u-new-text', root).value.trim(); if (text) steer('POST', '/api/understanding', { text, category: $('#u-new-cat', root).value }, 'Added'); });
  // craft
  on('#craft-q', 'input', (i) => { craftQuery = i.value; const pos = i.selectionStart; renderInspector(); const n = $('#craft-q'); n.focus(); n.setSelectionRange(pos, pos); });
  on('[data-inf]', 'click', (h, e) => { if (e.target.closest('input,label,a')) return; const id = h.dataset.inf; openInfluences.has(id) ? openInfluences.delete(id) : openInfluences.add(id); renderInspector(); });
  on('[data-inf-all]', 'change', (c) => { const ids = S.library.filter((r) => r.influence === c.dataset.infAll).map((r) => r.id); steer('POST', '/api/library/bulk', { ids, active: c.checked }, c.checked ? 'All on' : 'All off'); });
  on('[data-r-toggle]', 'change', (c) => { const r = S.library.find((x) => x.id === c.dataset.rToggle); steer('PATCH', `/api/library/${c.dataset.rToggle}`, { active: c.checked }, `${c.checked ? 'On' : 'Off'}: ${r?.title}`); });
  on('[data-r-edit]', 'click', (b) => { editing.record = b.dataset.rEdit; renderInspector(); });
  on('[data-r-cancel]', 'click', () => { editing.record = null; renderInspector(); });
  on('[data-r-save]', 'click', (b) => {
    const box = b.closest('.practice-edit');
    const fields = Object.fromEntries([...box.querySelectorAll('[data-r-field]')].map((t) => [t.dataset.rField, t.value]));
    editing.record = null;
    steer('PATCH', `/api/library/${b.dataset.rSave}`, fields, 'Saved your version of this practice');
  });
  on('#r-form', 'submit', (f, e) => { e.preventDefault(); const title = $('#r-new-title', root).value.trim(); const principle = $('#r-new-principle', root).value.trim(); if (title && principle) { openInfluences.add('personal'); steer('POST', '/api/library', { title, principle }, 'Practice added and switched on'); } });
  // references
  on('[data-new-role]', 'click', (b) => { b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
  on('#ref-form', 'submit', (f, e) => {
    e.preventDefault();
    const role = $('#ref-role .on', root)?.dataset.newRole || 'material';
    const title = $('#ref-title', root).value.trim();
    if (title) steer('POST', '/api/references', { title, url: $('#ref-url', root).value, description: $('#ref-desc', root).value, text: $('#ref-text', root).value, role }, 'Reference added');
  });
  on('[data-ref-role]', 'click', (b) => { const [id, role] = b.dataset.refRole.split('|'); steer('PATCH', `/api/references/${id}`, { role }, role === 'material' ? 'Material only — it won’t change how the Partner helps' : 'Now shapes how the Partner helps'); });
  on('[data-ref-del]', 'click', (b) => steer('DELETE', `/api/references/${b.dataset.refDel}`, null, 'Reference removed'));
  // activity
  on('[data-rec-toggle]', 'click', (b) => { const id = b.dataset.recToggle; expandedRecords.has(id) ? expandedRecords.delete(id) : expandedRecords.add(id); renderInspector(); });
}

// ---------------------------------------------------------------- Word-level changes

function tokens(s) { return s.match(/\s+|[\w’'-]+|[^\s\w]/g) || []; }
function diffTokens(a, b) {
  const A = tokens(a), B = tokens(b);
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push(['=', A[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', A[i++]]);
    else ops.push(['+', B[j++]]);
  }
  while (i < n) ops.push(['-', A[i++]]);
  while (j < m) ops.push(['+', B[j++]]);
  // merge runs; let whitespace between two changes join the change
  const out = [];
  for (const [op, t] of ops) { const last = out[out.length - 1]; if (last && last[0] === op) last[1] += t; else out.push([op, t]); }
  return out;
}
/** Share of the original's words that survive in the new version. */
function keptShare(ops, a) {
  const kept = ops.filter(([op]) => op === '=').map(([, t]) => t).join('').replace(/\s+/g, '').length;
  return kept / Math.max(1, a.replace(/\s+/g, '').length);
}
/** Group changes into readable chunks: a short unchanged gap between two changes joins the change. */
function chunks(ops) {
  const out = [];
  for (let k = 0; k < ops.length; k++) {
    const [op, t] = ops[k];
    const prev = out[out.length - 1];
    const nextChange = ops[k + 1] && ops[k + 1][0] !== '=';
    if (op === '=' && prev && prev.change && nextChange && t.replace(/\s+/g, '').length <= 3) { prev.del += t; prev.ins += t; continue; }
    if (op === '=') { out.push({ change: false, text: t }); continue; }
    if (!prev || !prev.change) out.push({ change: true, del: '', ins: '' });
    const cur = out[out.length - 1];
    if (op === '-') cur.del += t; else cur.ins += t;
  }
  return out;
}
/** Track changes: word by word for small edits, whole span when most of it is rewritten. */
function wordDiff(a, b) {
  if ((a.length + b.length) > 4000) return `<del>${esc(a)}</del> <ins>${esc(b)}</ins>`;
  const ops = diffTokens(a, b);
  if (keptShare(ops, a) < 0.5) return `<del>${esc(a)}</del> <ins>${esc(b)}</ins>`;
  return chunks(ops).map((c) => (!c.change ? esc(c.text) : `${c.del.trim() ? `<del>${esc(c.del.trimEnd())}</del>` : ''}${c.del.trim() && c.ins.trim() ? ' ' : ''}${c.ins.trim() ? `<ins>${esc(c.ins.trimEnd())}</ins>` : ''}${/\s$/.test(c.ins || c.del) ? ' ' : ''}`)).join('');
}
/** The new version with the words it changes highlighted (only when the change is local). */
function changedWords(a, b) {
  if ((a.length + b.length) > 4000) return esc(b);
  const ops = diffTokens(a, b);
  if (keptShare(ops, a) < 0.4) return esc(b);
  return chunks(ops).map((c) => (!c.change ? esc(c.text) : c.ins.trim() ? `<mark>${esc(c.ins.trimEnd())}</mark>${/\s$/.test(c.ins) ? ' ' : ''}` : '')).join('');
}

// ---------------------------------------------------------------- Variations: preview in place, use, refine

let previewing = null;
function previewVariation(card) {
  const [cid, oid] = card.dataset.var.split('|');
  const c = S.contributions[cid];
  const o = c?.options.find((x) => x.id === oid);
  const block = c && blockEl(c.targetId);
  if (!o || !block || editing.option) return;
  const el = passageEl(c.targetId);
  const text = el.innerText.replace(/\n+$/, '');
  const i = text.indexOf(c.optionOriginal);
  if (i < 0) return;
  card.closest('.alts').querySelectorAll('.alt').forEach((x) => x.classList.toggle('previewed', x === card));
  let pv = $('.preview-text', block);
  if (!pv) { pv = document.createElement('div'); pv.className = 'preview-text'; pv.contentEditable = 'false'; el.after(pv); }
  pv.innerHTML = `<span class="pv-badge">Preview · ${esc(o.label)}</span>${esc(text.slice(0, i))}${wordDiff(c.optionOriginal, o.text)}${esc(text.slice(i + c.optionOriginal.length))}`;
  block.classList.add('previewing');
  previewing = block;
  hideTip();
}
function clearPreview() {
  if (!previewing) return;
  previewing.classList.remove('previewing');
  $('.preview-text', previewing)?.remove();
  document.querySelectorAll('.alt.previewed').forEach((x) => x.classList.remove('previewed'));
  previewing = null;
}

async function useOption(cid, oid, editedText, btn) {
  if (btn) btn.disabled = true;
  clearPreview();
  editing.option = null;
  await syncNow();
  try {
    let st = await api('POST', `/api/contributions/${cid}/options/${oid}/propose`, {});
    const o = st.contributions[cid].options.find((x) => x.id === oid);
    st = await api('POST', `/api/proposals/${o.proposalId}/accept`, { passages: domPassages(), editedText });
    applyState(st, { doc: true });
    const pr = st.proposals[o.proposalId];
    flash(blockEl(pr.applied?.passageId));
    scheduleLive(pr.applied?.passageId, 200);
    toast(`Used “${o.label}”.`, false, { label: 'Undo', fn: () => act('POST', `/api/proposals/${pr.id}/undo`, { passages: domPassages() }, true) });
  } catch (e) { toast(e.message, true); renderBelow(); }
}

function refineVariations(key, how) {
  const [tid, cid] = key.split('|');
  const c = S.contributions[cid];
  const ask = /^(shorter|bolder|plainer|closer to my voice|a different angle)$/i.test(how) ? how.toLowerCase() : how;
  send(`Give me a fresh set of variations of “${c.optionOriginal}” — ${ask}. Keep my meaning unless I said otherwise.`, { selection: null, threadId: tid });
}

// ---------------------------------------------------------------- Review bar for suggestions on the page

let reviewIdx = 0;
function pendingProposals() {
  const order = new Map(domPassages().map((p, i) => [p.id, i]));
  return Object.values(S?.proposals || {}).filter((p) => p.status === 'pending')
    .sort((a, b) => (order.get(a.targetId || a.anchorId) ?? -1) - (order.get(b.targetId || b.anchorId) ?? -1));
}
function renderReviewBar() {
  const bar = $('#review');
  const list = pendingProposals();
  if (!list.length) { bar.classList.add('hidden'); return; }
  reviewIdx = Math.min(reviewIdx, list.length - 1);
  bar.classList.remove('hidden');
  bar.innerHTML = `<span class="rv-spark">✦</span><span class="rv-count">${list.length} suggestion${list.length === 1 ? '' : 's'} on the page</span>
    <button class="rv-btn" data-rv="prev" title="Previous">↑</button><button class="rv-btn" data-rv="next" title="Next">↓</button>
    <span class="rv-sep"></span>
    <button class="rv-btn strong" data-rv="accept" title="Accept this one (⌘↵)">Accept</button><button class="rv-btn" data-rv="reject" title="Reject this one">Reject</button>
    ${list.length > 1 ? '<span class="rv-sep"></span><button class="rv-btn" data-rv="accept-all">Accept all</button><button class="rv-btn" data-rv="reject-all">Reject all</button>' : ''}`;
  bar.querySelectorAll('[data-rv]').forEach((b) => b.addEventListener('click', () => reviewAction(b.dataset.rv)));
}
function focusReview(i) {
  const list = pendingProposals();
  if (!list.length) return;
  reviewIdx = (i + list.length) % list.length;
  const el = document.querySelector(`.ghost[data-proposal="${list[reviewIdx].id}"]`);
  document.querySelectorAll('.ghost.current').forEach((g) => g.classList.remove('current'));
  if (el) { el.classList.add('current'); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}
async function reviewAction(kind) {
  const list = pendingProposals();
  if (!list.length) return;
  const cur = list[Math.min(reviewIdx, list.length - 1)];
  if (kind === 'next') return focusReview(reviewIdx + 1);
  if (kind === 'prev') return focusReview(reviewIdx - 1);
  if (kind === 'accept') return accept(cur.id);
  if (kind === 'reject') return act('POST', `/api/proposals/${cur.id}/reject`);
  if (kind === 'accept-all' || kind === 'reject-all') {
    await syncNow();
    let ok = 0, failed = 0, st = null;
    for (const p of list) {
      try {
        st = kind === 'accept-all' ? await api('POST', `/api/proposals/${p.id}/accept`, { passages: domPassages() }) : await api('POST', `/api/proposals/${p.id}/reject`);
        ok++;
        if (kind === 'accept-all') { applyState(st, { doc: true }); }
      } catch { failed++; }
    }
    if (st) applyState(st, { doc: kind === 'accept-all' });
    toast(`${kind === 'accept-all' ? 'Accepted' : 'Rejected'} ${ok}${failed ? ` · ${failed} could not be applied (the text had changed)` : ''}`);
  }
}
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && pendingProposals().length && !e.target.closest?.('form')) { e.preventDefault(); reviewAction('accept'); }
});

// ---------------------------------------------------------------- Downloads

function renderExportMenu() {
  const m = $('#export-menu');
  m.innerHTML = `
    <div class="em-title">Download your writing</div>
    <a class="em-item" data-fmt="docx"><span class="em-ico">W</span><span><b>Word document</b><small>.docx — opens in Word, Pages, Google Docs</small></span></a>
    <a class="em-item" data-fmt="md"><span class="em-ico">M↓</span><span><b>Markdown</b><small>.md — for Notion, Obsidian, GitHub, blogs</small></span></a>
    <a class="em-item" data-fmt="txt"><span class="em-ico">Tt</span><span><b>Plain text</b><small>.txt</small></span></a>
    <button class="em-item" data-print><span class="em-ico">⎙</span><span><b>Print or save as PDF</b><small>Clean pages, no interface</small></span></button>
    <label class="em-check"><input type="checkbox" id="em-notes"> Include the Partner’s notes and open questions</label>
    <div class="em-sep"></div>
    <a class="em-item" data-fmt="report"><span class="em-ico">✦</span><span><b>Session report</b><small>Your writing plus every exchange: what was suggested, cited, accepted or rejected</small></span></a>
    <a class="em-item sub" href="/api/export?format=report&inline=1" target="_blank" rel="noopener"><span class="em-ico">↗</span><span><b>Open the report in a new tab</b></span></a>
    <button class="em-item" data-copy-all><span class="em-ico">⧉</span><span><b>Copy text</b><small>To the clipboard</small></span></button>`;
  m.querySelectorAll('[data-fmt]').forEach((a) => a.addEventListener('click', async () => {
    await syncNow();
    const notes = $('#em-notes').checked && a.dataset.fmt !== 'report' ? '&notes=1' : '';
    const link = document.createElement('a');
    link.href = `/api/export?format=${a.dataset.fmt}${notes}`;
    document.body.appendChild(link); link.click(); link.remove();
    toggleExport(false);
    toast({ docx: 'Downloading Word document', md: 'Downloading Markdown', txt: 'Downloading text', report: 'Downloading session report' }[a.dataset.fmt]);
  }));
  $('[data-print]', m).addEventListener('click', () => { toggleExport(false); document.body.classList.toggle('print-notes', $('#em-notes').checked); setTimeout(() => window.print(), 50); });
  $('[data-copy-all]', m).addEventListener('click', async () => { await navigator.clipboard.writeText(domPassages().map((p) => p.text).filter((t) => t.trim()).join('\n\n')); toggleExport(false); toast('Writing copied'); });
}
function toggleExport(force) {
  const m = $('#export-menu');
  const open = force ?? m.classList.contains('hidden');
  if (open) { renderExportMenu(); m.classList.remove('hidden'); } else m.classList.add('hidden');
}
$('#copy-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleExport(); });
document.addEventListener('click', (e) => { if (!e.target.closest?.('#export-menu, #copy-btn')) $('#export-menu')?.classList.add('hidden'); });

// ---------------------------------------------------------------- Live reading

let liveOn = localStorage.getItem('ws-live') !== 'off';
const liveSt = {}; // passageId -> {entry, inflight, timer, dismissed:Set, resolved:{q, at}}
const ls = (id) => (liveSt[id] ||= { entry: null, inflight: null, timer: null, dismissed: new Set(), resolved: null });
const liveAvailable = () => S?.meta?.live;

function scheduleLive(id, delay) {
  if (!liveOn || !liveAvailable()) return;
  const st = ls(id);
  if (delay == null) {
    // Read at the end of each sentence without waiting for a pause; otherwise shortly after typing stops,
    // and at least every few seconds during continuous typing.
    const text = passageEl(id)?.innerText.replace(/\n+$/, '') || '';
    delay = /[.?!:;]["”’)]?\s?$/.test(text) ? 150 : 700;
    if (!st.firstDirty) st.firstDirty = Date.now();
    if (Date.now() - st.firstDirty > 4000) delay = 0;
  }
  clearTimeout(st.timer);
  st.timer = setTimeout(() => { st.firstDirty = 0; liveReadNow(id); }, delay);
}

async function liveReadNow(id, { force = false } = {}) {
  const el = passageEl(id);
  if (!el || !liveOn) return;
  const text = el.innerText.replace(/\n+$/, '');
  const st = ls(id);
  if (!force && (st.entry?.text === text || st.inflight === text)) return;
  const seq = (st.seq = (st.seq || 0) + 1);
  st.inflight = text;
  renderMargin(id);
  try {
    const res = await fetch('/api/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passageId: id, text, passages: domPassages() }) });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (seq < (st.applied || 0)) continue; // a newer read has already landed
        if (ev.type === 'marks') {
          // Marks arrive while the Partner is still writing: underline first, remark fills in.
          st.streaming = { text, notes: ev.notes };
          paintHighlights();
        } else if (ev.type === 'done' && Array.isArray(ev.notes)) {
          st.applied = seq;
          st.streaming = null;
          const before = st.entry?.openQuestion;
          if (before && before !== ev.openQuestion && (force || st.entry.text !== ev.text)) st.resolved = { q: before, at: Date.now(), answered: !ev.openQuestion };
          st.entry = ev;
        }
      }
    }
  } catch { /* live reading is best-effort and never blocks writing */ }
  finally {
    if (st.inflight === text) st.inflight = null;
    renderMargin(id);
    paintHighlights();
  }
}

function liveMarks() {
  const out = [];
  for (const [id, st] of Object.entries(liveSt)) {
    const notes = st.streaming ? [...st.streaming.notes, ...(st.entry?.notes || []).filter((n) => !st.streaming.notes.some((x) => x.span === n.span))] : st.entry?.notes;
    if (!notes?.length) continue;
    const el = passageEl(id);
    if (!el) continue;
    const text = el.textContent;
    for (const n of notes) {
      if (st.dismissed.has(n.id)) continue;
      const i = text.indexOf(n.span);
      if (i < 0) continue; // the writer changed those words: the mark disappears with them
      out.push({ ...n, passageId: id, start: i, end: i + n.span.length });
    }
  }
  return out;
}

function renderAllMargins() { for (const b of docEl.querySelectorAll('.block')) renderMargin(b.dataset.id); }

function renderMargin(id) {
  const block = blockEl(id);
  if (!block) return;
  const m = $('.margin', block);
  const st = liveSt[id];
  const el = passageEl(id);
  if (!liveOn || !st || !el || !el.textContent.trim()) { m.innerHTML = st?.inflight ? '<div class="m-reading"></div>' : ''; return; }
  const e = st.entry;
  const current = e && e.text === el.innerText.replace(/\n+$/, '');
  const parts = [];
  if (st.inflight) parts.push('<div class="m-reading" title="Reading…"></div>');
  if (st.resolved && Date.now() - st.resolved.at < 9000) {
    parts.push(`<div class="m-resolved">${st.resolved.answered ? '✓' : '↻'} <s>${esc(st.resolved.q)}</s></div>`);
    setTimeout(() => renderMargin(id), 9100);
  }
  if (e && (e.claim || e.restsOn || e.openQuestion)) {
    parts.push(`<div class="m-map ${current ? '' : 'dim'}">
      ${e.claim ? `<div class="m-claim">${esc(e.claim)}</div>` : ''}
      ${e.restsOn ? `<div class="m-rests"><span>rests on</span> ${esc(e.restsOn)}</div>` : ''}
      ${e.openQuestion ? `<button class="m-open" data-answer="${id}" title="Answer it on the page">? ${esc(e.openQuestion)}</button>` : ''}
    </div>`);
  }
  m.innerHTML = parts.join('');
  const ans = $('[data-answer]', m);
  if (ans) ans.addEventListener('click', () => answerHere(id, e.openQuestion));
  requestAnimationFrame(layoutMargins);
}

// Margin notes sit beside their paragraph, pushed down just enough never to overlap.
function layoutMargins() {
  let bottom = -Infinity;
  for (const b of docEl.querySelectorAll('.block')) {
    const m = $('.margin', b);
    if (!m || !m.innerHTML) continue;
    const want = b.offsetTop + 7;
    const top = Math.max(want, bottom + 14);
    m.style.top = `${top - b.offsetTop}px`;
    bottom = top + m.offsetHeight;
  }
}
window.addEventListener('resize', () => requestAnimationFrame(layoutMargins));

// Answer the Partner's open question by writing — in the essay, right below the paragraph.
function answerHere(id, q) {
  const block = blockEl(id);
  let next = block.nextElementSibling;
  if (!next || $('.passage', next).textContent.trim()) {
    [next] = insertBlocksAfter(block, ['']);
    scheduleSync();
  }
  const p = $('.passage', next);
  p.dataset.q = q;
  p.dataset.answers = id;
  placeCaret(p, 0);
}

// Hover card for a live mark
const tip = $('#livetip');
let tipTimer = null;
let tipMark = null;
function hideTip() { clearTimeout(tipTimer); tip.classList.add('hidden'); tipMark = null; }
function caretAt(x, y) {
  if (document.caretPositionFromPoint) { const c = document.caretPositionFromPoint(x, y); return c && { node: c.offsetNode, offset: c.offset }; }
  if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r && { node: r.startContainer, offset: r.startOffset }; }
  return null;
}
docEl.addEventListener('mousemove', (e) => {
  if (!liveOn) return;
  // Never get in the way of selecting or asking.
  if (e.buttons || !window.getSelection().isCollapsed || !askbar.classList.contains('hidden')) { if (tipMark) hideTip(); return; }
  const pEl = e.target.closest?.('.passage');
  const away = () => { if (tipMark) { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 250); } };
  if (!pEl) return away();
  const c = caretAt(e.clientX, e.clientY);
  if (!c || !pEl.contains(c.node)) return away();
  const pre = document.createRange();
  pre.selectNodeContents(pEl);
  try { pre.setEnd(c.node, c.offset); } catch { return; }
  const off = pre.toString().length;
  const mark = liveMarks().find((m) => m.passageId === pEl.dataset.id && m.start <= off && off < m.end);
  if (!mark) { if (tipMark) { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 250); } return; }
  clearTimeout(tipTimer);
  if (tipMark?.id === mark.id && !tip.classList.contains('hidden')) return;
  tipMark = mark;
  const r = textRange(pEl, mark.start, mark.end)?.getBoundingClientRect();
  const practice = mark.practiceId && S.library.find((x) => x.id === mark.practiceId);
  const label = { question: 'Question', assumption: 'Assumption', unclear: 'Unclear', interesting: 'Worth more', craft: 'Craft' }[mark.kind];
  tip.innerHTML = `<div class="lt-kind k-${mark.kind}">${label}</div><div class="lt-remark">${esc(mark.remark)}</div>
    ${practice ? `<div class="lt-practice">${esc(practice.title)}</div>` : ''}
    <div class="lt-actions"><button class="btn" data-lt="talk">Talk about this</button><button class="link" data-lt="dismiss">Dismiss</button></div>`;
  tip.style.left = `${Math.min(window.innerWidth - 320, Math.max(12, (r?.left ?? e.clientX)))}px`;
  tip.style.top = `${(r?.bottom ?? e.clientY) + 6}px`;
  tip.classList.remove('hidden');
  $('[data-lt="dismiss"]', tip).onclick = () => { ls(mark.passageId).dismissed.add(mark.id); hideTip(); paintHighlights(); };
  $('[data-lt="talk"]', tip).onclick = () => {
    const rr = textRange(passageEl(mark.passageId), mark.start, mark.end);
    sel = { passageIds: [mark.passageId], text: mark.span, start: mark.start, end: mark.end, rect: rr.getBoundingClientRect() };
    hideTip();
    showAskHint(sel);
    openAsk();
    $('#ask-input').value = '';
    $('#ask-input').placeholder = `You marked this: “${mark.remark}” — reply, or ask…`;
  };
});
tip.addEventListener('mouseenter', () => clearTimeout(tipTimer));
$('#page').addEventListener('scroll', hideTip, { passive: true });
document.addEventListener('keydown', () => { if (tipMark) hideTip(); }, true);
document.addEventListener('mousedown', (e) => { if (!tip.contains(e.target)) hideTip(); }, true);
tip.addEventListener('mouseleave', () => { tipTimer = setTimeout(hideTip, 250); });
docEl.addEventListener('mouseleave', () => { if (tipMark) { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 300); } });

function renderLiveToggle() {
  const b = $('#live-btn');
  if (!liveAvailable()) { b.classList.add('hidden'); return; }
  b.classList.toggle('on', liveOn);
  b.textContent = liveOn ? 'Live reading' : 'Live reading off';
  document.body.classList.toggle('live-off', !liveOn);
}
$('#live-btn').addEventListener('click', () => {
  liveOn = !liveOn;
  localStorage.setItem('ws-live', liveOn ? 'on' : 'off');
  renderLiveToggle();
  renderAllMargins();
  paintHighlights();
  if (liveOn) primeLive();
});

function primeLive() {
  if (!liveAvailable() || !liveOn) return;
  let i = 0;
  for (const p of domPassages()) {
    if (!p.text.trim()) continue;
    const st = ls(p.id);
    if (!st.entry && S.live?.[p.id]) st.entry = S.live[p.id];
    if (st.entry?.text !== p.text) scheduleLive(p.id, 300 + 400 * i++);
  }
  renderAllMargins();
  paintHighlights();
}

// ---------------------------------------------------------------- Misc

const inspectorVisible = () => !inspector.classList.contains('hidden');

function renderStatus() {
  const el = $('#status');
  const served = [...S.records].reverse().find((r) => r.status === 'ok')?.servedModels?.join(', ');
  if (S.meta.mode === 'mock') { el.textContent = 'MOCK Partner — not live'; el.className = 'status-dot mock'; return; }
  el.textContent = served ? `Partner live · ${served}` : 'Partner live';
  el.className = 'status-dot live';
  el.title = `Runs through your local claude CLI (model: ${S.meta.model})`;
}



$('#reset-btn').addEventListener('click', async () => {
  if (!confirm('Start a new session? The draft, threads and records will be cleared.')) return;
  sel = null;
  for (const k of Object.keys(liveSt)) delete liveSt[k];
  closeInspector();
  act('POST', '/api/reset', null, true);
});

let toastTimer;
function toast(msg, isError = false, action = null) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="link light">${esc(action.label)}</button>` : ''}`;
  t.className = `toast ${isError ? 'error' : ''}`;
  if (action) $('button', t).addEventListener('click', () => { t.classList.add('hidden'); action.fn(); });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 6000 : action ? 6000 : 2200);
}

window.addEventListener('beforeunload', () => {
  navigator.sendBeacon?.('/api/document', new Blob([JSON.stringify({ passages: domPassages() })], { type: 'application/json' }));
});

api('GET', '/api/state').then((st) => {
  applyState(st, { doc: true });
  renderLiveToggle();
  primeLive();
  if (!domPassages().some((p) => p.text.trim())) passageEl(S.doc.passages[0].id)?.focus();
}).catch((e) => toast(e.message, true));
