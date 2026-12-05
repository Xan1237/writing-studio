// Writing Studio front end. Plain ES modules, no build step.

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => 'p_' + Math.random().toString(16).slice(2, 12);
const short = (s, n = 140) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

let S = null; // server state
let selection = null; // {passageIds, text}
let syncTimer = null;
let syncing = Promise.resolve();
let inspectorTab = 'understanding';
let focusRecordId = null;
const openWhy = new Set();
const expandedRecords = new Set();
const editing = { understanding: null, instruction: null, record: null, reference: null };

// ---------------------------------------------------------------- API

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: 'Bad response from server' }));
  if (!res.ok) {
    if (data.state) applyState(data.state, { canvas: true });
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code;
    throw err;
  }
  return data;
}

function applyState(state, { canvas = false } = {}) {
  // Only server-side document changes (accept, undo, reset) re-render the canvas.
  // A sync response never does, so words typed while it was in flight are never overwritten.
  const docChanged = !S || canvas;
  S = state;
  if (docChanged) renderCanvas();
  else renderAnnotations();
  renderConversation();
  renderInspector();
  renderMeta();
}

// ---------------------------------------------------------------- Canvas

const canvas = $('#canvas');

function domPassages() {
  return [...canvas.querySelectorAll('.passage')].map((el) => ({ id: el.dataset.id, text: el.innerText.replace(/\n+$/, '') }));
}

function renderCanvas() {
  const active = document.activeElement?.classList?.contains('passage') ? document.activeElement.dataset.id : null;
  canvas.innerHTML = '';
  for (const p of S.doc.passages) canvas.appendChild(passageBlock(p));
  renderAnnotations();
  if (active) canvas.querySelector(`.passage[data-id="${active}"]`)?.focus();
}

function passageBlock(p) {
  const wrap = document.createElement('div');
  wrap.className = 'passage-wrap';
  wrap.dataset.id = p.id;
  wrap.innerHTML = `
    <div class="gutter" contenteditable="false">
      <button class="keep-btn" title="Keep: protect this passage from Partner edits" aria-label="Keep passage"></button>
    </div>
    <div class="passage" data-id="${p.id}" spellcheck="true"></div>
    <div class="annotations" contenteditable="false"></div>`;
  const el = $('.passage', wrap);
  el.contentEditable = 'plaintext-only';
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
  el.textContent = p.text;
  el.dataset.placeholder = S.doc.passages.length === 1 ? 'Begin here…' : '';
  $('.keep-btn', wrap).addEventListener('click', () => toggleKeep(p.id));
  return wrap;
}

function renderAnnotations() {
  if (!S) return;
  const byId = Object.fromEntries(S.doc.passages.map((p) => [p.id, p]));
  for (const wrap of canvas.querySelectorAll('.passage-wrap')) {
    const id = wrap.dataset.id;
    const p = byId[id];
    wrap.classList.toggle('kept', !!p?.kept);
    const btn = $('.keep-btn', wrap);
    btn.textContent = p?.kept ? 'Kept' : 'Keep';
    btn.title = p?.kept ? 'Kept — Partner edits are blocked. Click to release.' : 'Keep: protect this passage from Partner edits';
    const ann = $('.annotations', wrap);
    const items = [];
    for (const pr of Object.values(S.proposals)) {
      if (pr.status !== 'pending' && pr.status !== 'stale' && pr.status !== 'blocked') continue;
      if (pr.targetId === id || pr.anchorId === id) items.push(proposalCard(pr, { inline: true }));
    }
    for (const c of Object.values(S.contributions)) {
      if (c.type === 'observation' && c.targetId === id && !c.dismissed) {
        items.push(`<div class="note observation"><span class="tag">Observation</span> ${esc(c.text)} ${whyButton(c)}</div>`);
      }
    }
    ann.innerHTML = items.join('');
    bindCardActions(ann);
  }
  // __start__ insertions
  const startProps = Object.values(S.proposals).filter((pr) => pr.anchorId === '__start__' && ['pending', 'stale'].includes(pr.status));
  let startBox = $('#start-annotations');
  if (!startBox) {
    startBox = document.createElement('div');
    startBox.id = 'start-annotations';
    startBox.className = 'annotations';
    canvas.before(startBox);
  }
  startBox.innerHTML = startProps.map((pr) => proposalCard(pr, { inline: true })).join('');
  bindCardActions(startBox);
  $('#canvas-hint').classList.toggle('hidden', S.doc.passages.some((p) => p.text.trim()));
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 500);
}

function syncNow() {
  clearTimeout(syncTimer);
  const passages = domPassages();
  syncing = syncing.then(async () => {
    try {
      const st = await api('PUT', '/api/document', { passages });
      applyState(st);
    } catch (e) { toast(e.message, true); }
  });
  return syncing;
}

function caretOffset(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  const pre = r.cloneRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

function placeCaret(el, offset) {
  el.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  let remaining = offset;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (remaining <= node.length) { range.setStart(node, remaining); range.collapse(true); sel.removeAllRanges(); sel.addRange(range); return; }
    remaining -= node.length;
    node = walker.nextNode();
  }
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function insertPassagesAfter(wrap, texts) {
  let last = wrap;
  const created = [];
  for (const t of texts) {
    const w = passageBlock({ id: rid(), text: t, kept: false });
    last.after(w);
    last = w;
    created.push(w);
  }
  return created;
}

canvas.addEventListener('input', () => { scheduleSync(); $('#canvas-hint').classList.add('hidden'); });

canvas.addEventListener('keydown', (e) => {
  const el = e.target.closest?.('.passage');
  if (!el) return;
  const wrap = el.closest('.passage-wrap');
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    const text = el.innerText.replace(/\n+$/, '');
    const off = caretOffset(el);
    el.textContent = text.slice(0, off);
    const [w] = insertPassagesAfter(wrap, [text.slice(off)]);
    placeCaret($('.passage', w), 0);
    scheduleSync();
  } else if (e.key === 'Backspace' && caretOffset(el) === 0 && window.getSelection().isCollapsed) {
    const prevWrap = wrap.previousElementSibling;
    if (!prevWrap) return;
    e.preventDefault();
    const prev = $('.passage', prevWrap);
    const prevText = prev.innerText.replace(/\n+$/, '');
    prev.textContent = prevText + el.innerText.replace(/\n+$/, '');
    wrap.remove();
    placeCaret(prev, prevText.length);
    scheduleSync();
  }
});

canvas.addEventListener('paste', (e) => {
  const el = e.target.closest?.('.passage');
  if (!el) return;
  e.preventDefault();
  const pasted = (e.clipboardData.getData('text/plain') || '').replace(/\r\n/g, '\n');
  const chunks = pasted.split(/\n\s*\n|\n/).map((s) => s.trim()).filter((s, i, a) => s || (i > 0 && i < a.length - 1));
  const sel = window.getSelection();
  if (!sel.isCollapsed) sel.deleteFromDocument();
  const text = el.innerText.replace(/\n+$/, '');
  const off = caretOffset(el);
  const before = text.slice(0, off);
  const after = text.slice(off);
  if (chunks.length <= 1) {
    el.textContent = before + (chunks[0] ?? pasted) + after;
    placeCaret(el, (before + (chunks[0] ?? pasted)).length);
  } else {
    el.textContent = before + chunks[0];
    const rest = chunks.slice(1);
    rest[rest.length - 1] += after;
    const created = insertPassagesAfter(el.closest('.passage-wrap'), rest);
    const lastEl = $('.passage', created[created.length - 1]);
    placeCaret(lastEl, lastEl.textContent.length - after.length);
  }
  scheduleSync();
});

document.addEventListener('selectionchange', () => {
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  if (!canvas.contains(r.commonAncestorContainer)) return;
  const text = sel.toString().trim();
  if (!text) return;
  const ids = [...canvas.querySelectorAll('.passage')].filter((p) => sel.containsNode(p, true)).map((p) => p.dataset.id);
  if (!ids.length) return;
  selection = { passageIds: ids, text };
  renderSelectionChip();
});

function renderSelectionChip() {
  $('#selection-chip').classList.toggle('hidden', !selection);
  $('#selection-text').textContent = selection ? `“${short(selection.text, 160)}”` : '';
}
$('#clear-selection').addEventListener('click', () => { selection = null; renderSelectionChip(); });

async function toggleKeep(id) {
  await syncNow();
  const p = S.doc.passages.find((x) => x.id === id);
  try { applyState(await api('POST', `/api/passages/${id}/keep`, { kept: !p?.kept })); } catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------- Conversation

const conv = $('#conversation');

function renderConversation() {
  const atBottom = conv.scrollHeight - conv.scrollTop - conv.clientHeight < 60;
  const html = [];
  if (!S.conversation.length) {
    html.push(`<div class="empty muted">Talk through an idea, paste notes, or select a passage and ask about it. The Partner proposes; you decide.</div>`);
  }
  for (const m of S.conversation) {
    if (m.role === 'writer') {
      html.push(`<div class="msg writer">${m.selectionText ? `<div class="quote">“${esc(short(m.selectionText, 220))}”</div>` : ''}<div>${esc(m.text)}</div></div>`);
    } else if (m.role === 'system') {
      html.push(`<div class="msg system">${esc(m.text)}</div>`);
    } else {
      const rec = S.records.find((r) => r.id === m.recordId);
      html.push(`<div class="msg partner">${rec?.mode === 'mock' ? '<div class="mock-flag">MOCK reply — development only</div>' : ''}${(m.contributionIds || []).map((id) => contributionCard(S.contributions[id])).join('')}</div>`);
    }
  }
  conv.innerHTML = html.join('');
  bindCardActions(conv);
  if (atBottom) conv.scrollTop = conv.scrollHeight;
}

function whyButton(c) {
  return `<button class="link why-btn" data-why="${c.id}">${openWhy.has(c.id) ? 'Hide why' : 'Why?'}</button>`;
}

function whyPanel(c) {
  if (!openWhy.has(c.id)) return '';
  const rec = S.records.find((r) => r.id === c.recordId);
  const lib = Object.fromEntries(S.library.map((r) => [r.id, r]));
  const supplied = rec?.request.activeRecords || [];
  const cited = c.cited.map((id) => {
    const at = supplied.find((s) => s.id === id);
    const r = lib[id];
    const src = r?.sources?.[0];
    return `<li><b>${esc(r?.title || id)}</b> <span class="muted">${esc(id)} v${at?.version ?? '?'}</span>${src ? ` · <a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.label)}</a>` : ''}${r && at && r.version !== at.version ? ' <span class="muted">(since edited)</span>' : ''}</li>`;
  }).join('');
  const entry = rec?.contributions.find((x) => x.contributionId === c.id);
  return `<div class="why">
    <div><span class="k">Stated reason</span> ${esc(c.reason) || '<span class="muted">(none given)</span>'}</div>
    <div><span class="k">Cited practices</span> ${cited ? `<ul>${cited}</ul>` : '<span class="muted">None cited. (A valid outcome.)</span>'}</div>
    ${c.suppressedCitations?.length ? `<div class="warn">Suppressed citation to unsupplied record(s): ${c.suppressedCitations.map(esc).join(', ')}</div>` : ''}
    <div><span class="k">What happened</span> ${esc(outcomeOf(c, entry))}</div>
    <div class="muted small">The stated reason is the Partner’s account at the time, not a trace of its internal reasoning. ${supplied.length} practice(s) were supplied on this turn.</div>
    <button class="link" data-open-record="${c.recordId}">Open contribution record</button>
  </div>`;
}

function outcomeOf(c, entry) {
  if (c.proposalId) {
    const pr = S.proposals[c.proposalId];
    const map = { pending: 'Proposal pending — the draft is unchanged until you accept.', accepted: pr.applied?.writerModified ? 'You accepted it with your own changes.' : 'You accepted it; the target passage changed.', rejected: 'You rejected it; the draft is unchanged.', undone: 'Accepted, then undone; the passage was restored.', stale: `Stale: ${pr.statusReason}`, blocked: `Blocked: ${pr.statusReason}`, invalid: `Invalid: ${pr.statusReason}` };
    return map[pr.status] || pr.status;
  }
  if (c.policySuggestionId) {
    const ps = S.policySuggestions[c.policySuggestionId];
    return ps.status === 'pending' ? 'Suggested instruction awaiting your approval; not active.' : ps.status === 'approved' ? 'You approved it; it is now an active instruction.' : 'You declined it.';
  }
  return entry?.outcome || 'Displayed; the draft stayed unchanged.';
}

function citeTags(c) {
  if (!c.cited.length) return '';
  const lib = Object.fromEntries(S.library.map((r) => [r.id, r]));
  return `<div class="cites">${c.cited.map((id) => `<span class="cite" title="${esc(id)}">${esc(lib[id]?.title || id)}</span>`).join('')}</div>`;
}

function contributionCard(c) {
  if (!c) return '';
  const head = (label) => `<div class="card-head"><span class="tag t-${c.type}">${label}</span>${whyButton(c)}</div>`;
  let body = '';
  switch (c.type) {
    case 'message':
      body = `${head('Partner')}<div class="text">${esc(c.text)}</div>`;
      break;
    case 'observation':
      body = `${head('Observation')}<div class="text">${esc(c.text)}</div>${c.targetId ? `<button class="link" data-goto="${c.targetId}">Show passage</button>` : ''}`;
      break;
    case 'options':
      body = `${head('Alternatives')}<div class="text">${esc(c.text)}</div>
        <div class="options">${c.options.map((o) => {
          const pr = o.proposalId && S.proposals[o.proposalId];
          return `<div class="option"><div class="opt-label">${esc(o.label)}</div><div class="opt-text">${esc(o.text)}</div>
            <div class="row">
              <button class="small" data-copy="${esc(o.text)}">Copy</button>
              ${c.targetId ? (pr ? `<span class="muted small">Proposed (${pr.status})</span>` : `<button class="small" data-propose-option="${c.id}|${o.id}">Use as proposal</button>`) : ''}
            </div></div>`;
        }).join('')}</div>
        <div class="muted small">Alternatives are temporary; your original stays intact until you choose.</div>`;
      break;
    case 'proposal':
      body = `${head('Proposal')}${c.text ? `<div class="text">${esc(c.text)}</div>` : ''}${proposalCard(S.proposals[c.proposalId], { inline: false })}`;
      break;
    case 'understanding_update': {
      const u = S.understanding.find((x) => x.id === c.understandingId);
      body = `${head('Understanding')}<div class="text">${esc(u?.text ?? c.text)}</div>
        <div class="row"><span class="basis b-${u?.basis}">${esc(u?.basis)}</span><span class="muted small">${esc(u?.category)}</span>
        ${u?.status === 'removed' ? '<span class="muted small">Removed</span>' : `<button class="small" data-edit-understanding="${u?.id}">Correct</button><button class="small" data-remove-understanding="${u?.id}">Remove</button>`}</div>`;
      break;
    }
    case 'policy_update': {
      const ps = S.policySuggestions[c.policySuggestionId];
      body = `${head('Suggested instruction')}<div class="text">${esc(c.text)}</div>
        ${ps?.status === 'pending' ? `<div class="row"><button class="small primary" data-policy="${ps.id}|approve">Approve</button><button class="small" data-policy="${ps.id}|edit">Edit &amp; approve</button><button class="small" data-policy="${ps.id}|decline">Decline</button></div><div class="muted small">Not active unless you approve.</div>` : `<div class="muted small">${esc(ps?.status)}</div>`}`;
      break;
    }
  }
  return `<div class="card c-${c.type}">${body}${citeTags(c)}${whyPanel(c)}</div>`;
}

function proposalCard(pr, { inline }) {
  if (!pr) return '';
  const p = S.doc.passages.find((x) => x.id === (pr.targetId || pr.applied?.passageId));
  const where = pr.operation === 'insert_after' ? (pr.anchorId === '__start__' ? 'Insert at the beginning' : 'Insert a new paragraph after this one') : 'Replace';
  const statusLine = pr.status === 'pending' ? '' : `<div class="status s-${pr.status}">${esc(pr.status)}${pr.statusReason ? ` — ${esc(pr.statusReason)}` : ''}</div>`;
  const diff = pr.operation === 'replace'
    ? `<div class="diff"><div class="del">${esc(pr.original)}</div><div class="ins" data-proposed="${pr.id}">${esc(pr.applied?.text ?? pr.proposed)}</div></div>`
    : `<div class="diff"><div class="ins" data-proposed="${pr.id}">${esc(pr.applied?.text ?? pr.proposed)}</div></div>`;
  let actions = '';
  if (pr.status === 'pending') {
    actions = `<div class="row"><button class="small primary" data-accept="${pr.id}">Accept</button><button class="small" data-edit-accept="${pr.id}">Edit</button><button class="small" data-reject="${pr.id}">Reject</button>${!inline && p ? `<button class="link" data-goto="${p.id}">Show in draft</button>` : ''}</div>`;
  } else if (pr.status === 'accepted') {
    actions = `<div class="row"><button class="small" data-undo="${pr.id}">Undo</button></div>`;
  } else if (pr.status === 'stale' || pr.status === 'blocked') {
    actions = `<div class="row"><button class="small" data-reject="${pr.id}">Dismiss</button>${pr.status === 'stale' ? `<button class="small" data-fresh="${pr.id}">Ask for a fresh revision</button>` : ''}</div>`;
  }
  return `<div class="proposal ${inline ? 'inline' : ''} p-${pr.status}"><div class="muted small">${where}${inline ? ' · Partner proposal' : ''}</div>${diff}${statusLine}${actions}</div>`;
}

function bindCardActions(root) {
  root.querySelectorAll('[data-why]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.why;
    openWhy.has(id) ? openWhy.delete(id) : openWhy.add(id);
    renderConversation();
    renderAnnotations();
  }));
  root.querySelectorAll('[data-accept]').forEach((b) => b.addEventListener('click', () => accept(b.dataset.accept, b)));
  root.querySelectorAll('[data-edit-accept]').forEach((b) => b.addEventListener('click', () => editAccept(b.dataset.editAccept, b)));
  root.querySelectorAll('[data-reject]').forEach((b) => b.addEventListener('click', () => act('POST', `/api/proposals/${b.dataset.reject}/reject`)));
  root.querySelectorAll('[data-undo]').forEach((b) => b.addEventListener('click', async () => { await syncNow(); act('POST', `/api/proposals/${b.dataset.undo}/undo`, { passages: domPassages() }, true); }));
  root.querySelectorAll('[data-fresh]').forEach((b) => b.addEventListener('click', () => freshRevision(b.dataset.fresh)));
  root.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => gotoPassage(b.dataset.goto)));
  root.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => { navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); }));
  root.querySelectorAll('[data-propose-option]').forEach((b) => b.addEventListener('click', () => { const [cid, oid] = b.dataset.proposeOption.split('|'); act('POST', `/api/contributions/${cid}/options/${oid}/propose`); }));
  root.querySelectorAll('[data-edit-understanding]').forEach((b) => b.addEventListener('click', () => { editing.understanding = b.dataset.editUnderstanding; openInspector('understanding'); }));
  root.querySelectorAll('[data-remove-understanding]').forEach((b) => b.addEventListener('click', () => act('DELETE', `/api/understanding/${b.dataset.removeUnderstanding}`)));
  root.querySelectorAll('[data-policy]').forEach((b) => b.addEventListener('click', () => decidePolicy(...b.dataset.policy.split('|'))));
  root.querySelectorAll('[data-open-record]').forEach((b) => b.addEventListener('click', () => { focusRecordId = b.dataset.openRecord; expandedRecords.add(focusRecordId); openInspector('records'); }));
}

async function act(method, url, body, canvasRender = false) {
  try { applyState(await api(method, url, body), { canvas: canvasRender }); } catch (e) { toast(e.message, true); }
}

async function accept(id, btn, editedText) {
  if (btn) btn.disabled = true; // a double-click sends one request; the server is idempotent anyway
  await syncNow();
  try {
    const st = await api('POST', `/api/proposals/${id}/accept`, { passages: domPassages(), editedText });
    applyState(st, { canvas: true });
    toast(st.alreadyApplied ? 'Already applied — nothing changed.' : 'Accepted. Undo is on the proposal.');
  } catch (e) { toast(e.message, true); }
}

function editAccept(id, btn) {
  const box = document.querySelector(`[data-proposed="${id}"]`);
  if (!box) return;
  const pr = S.proposals[id];
  box.innerHTML = `<textarea class="edit-proposal" rows="4">${esc(pr.proposed)}</textarea><div class="row"><button class="small primary" data-confirm>Accept my version</button><button class="small" data-cancel>Cancel</button></div>`;
  const ta = $('textarea', box);
  ta.focus();
  $('[data-confirm]', box).addEventListener('click', (e) => accept(id, e.target, ta.value));
  $('[data-cancel]', box).addEventListener('click', () => { renderConversation(); renderAnnotations(); });
  btn.disabled = true;
}

function freshRevision(id) {
  const pr = S.proposals[id];
  const p = S.doc.passages.find((x) => x.id === pr.targetId);
  if (!p) return toast('That passage is gone.', true);
  selection = { passageIds: [p.id], text: p.text };
  renderSelectionChip();
  $('#message').value = 'I changed this passage. Please propose a fresh revision of it as it stands now.';
  $('#message').focus();
}

async function decidePolicy(id, action) {
  if (action === 'edit') {
    const ps = S.policySuggestions[id];
    const text = prompt('Edit the instruction before approving it:', ps.text);
    if (text == null) return;
    return act('POST', `/api/policy-suggestions/${id}`, { approve: true, text });
  }
  return act('POST', `/api/policy-suggestions/${id}`, { approve: action === 'approve' });
}

function gotoPassage(id) {
  const el = canvas.querySelector(`.passage-wrap[data-id="${id}"]`);
  if (!el) return toast('That passage is no longer in the draft.', true);
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1400);
}

// ---------------------------------------------------------------- Composer

let thinkingTimer = null;
$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const message = $('#message').value.trim();
  if (!message) return;
  const send = $('#send');
  send.disabled = true;
  const started = Date.now();
  $('#thinking').classList.remove('hidden');
  thinkingTimer = setInterval(() => { $('#elapsed').textContent = `${Math.round((Date.now() - started) / 1000)}s`; }, 500);
  await syncNow();
  const sel = selection;
  try {
    const st = await api('POST', '/api/turn', { message, selection: sel, passages: domPassages() });
    $('#message').value = '';
    selection = null;
    renderSelectionChip();
    applyState(st);
    conv.scrollTop = conv.scrollHeight;
  } catch (err) {
    toast(err.message, true);
  } finally {
    clearInterval(thinkingTimer);
    $('#thinking').classList.add('hidden');
    $('#elapsed').textContent = '';
    send.disabled = false;
  }
});
$('#message').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('#composer').requestSubmit();
});
document.querySelectorAll('#quick-chips .chip').forEach((b) => b.addEventListener('click', () => { $('#message').value = b.dataset.q; $('#message').focus(); }));

// ---------------------------------------------------------------- Inspector

const inspector = $('#inspector');
function openInspector(tab) {
  if (tab) inspectorTab = tab;
  inspector.classList.remove('hidden');
  $('#partner-btn').setAttribute('aria-expanded', 'true');
  renderInspector();
  if (focusRecordId) setTimeout(() => document.getElementById(`rec-${focusRecordId}`)?.scrollIntoView({ block: 'start' }), 0);
}
$('#partner-btn').addEventListener('click', () => (inspector.classList.contains('hidden') ? openInspector() : closeInspector()));
$('#close-inspector').addEventListener('click', closeInspector);
function closeInspector() { inspector.classList.add('hidden'); $('#partner-btn').setAttribute('aria-expanded', 'false'); }
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => { inspectorTab = t.dataset.tab; focusRecordId = null; renderInspector(); }));

function renderInspector() {
  if (!S || inspector.classList.contains('hidden')) return;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === inspectorTab));
  const body = $('#inspector-body');
  const scroll = body.scrollTop;
  const render = { understanding: renderUnderstanding, instructions: renderInstructions, library: renderLibrary, references: renderReferences, records: renderRecords }[inspectorTab];
  body.innerHTML = render();
  bindInspector(body);
  bindCardActions(body);
  body.scrollTop = scroll;
}

const CATS = ['person', 'undertaking', 'work', 'relationship'];
function renderUnderstanding() {
  const active = S.understanding.filter((u) => u.status === 'active');
  const removed = S.understanding.filter((u) => u.status === 'removed');
  const turnIndex = Object.fromEntries(S.conversation.filter((m) => m.role === 'writer').map((m, i) => [m.turnId, { i: i + 1, text: m.text }]));
  const entry = (u) => editing.understanding === u.id
    ? `<div class="entry editing"><textarea data-u-text="${u.id}" rows="2">${esc(u.text)}</textarea>
        <div class="row"><select data-u-cat="${u.id}">${CATS.map((c) => `<option ${c === u.category ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <button class="small primary" data-u-save="${u.id}">Save correction</button><button class="small" data-u-cancel>Cancel</button></div></div>`
    : `<div class="entry"><div>${esc(u.text)}</div>
        <div class="row"><span class="basis b-${u.basis}">${u.basis}</span>
        <span class="muted small">${u.source.by === 'writer' ? 'added by you' : u.source.by === 'writer_correction' ? 'corrected by you' : `from exchange ${turnIndex[u.source.turnId]?.i ?? '?'}: “${esc(short(turnIndex[u.source.turnId]?.text, 60))}”`}</span>
        <button class="small" data-u-edit="${u.id}">Correct</button><button class="small" data-u-remove="${u.id}">Remove</button></div></div>`;
  return `<p class="muted small">What the Partner knows (stated) or infers about you and the work. Corrections reach the next request.</p>
    ${CATS.map((c) => `<h3>${c[0].toUpperCase() + c.slice(1)}</h3>${active.filter((u) => u.category === c).map(entry).join('') || '<div class="muted small">Nothing yet.</div>'}`).join('')}
    <h3>Add something the Partner should know</h3>
    <div class="row"><select id="u-new-cat">${CATS.map((c) => `<option>${c}</option>`).join('')}</select><input id="u-new-text" placeholder="e.g. I'm writing for a general reader"><button class="small" id="u-add">Add</button></div>
    ${removed.length ? `<details><summary class="muted small">${removed.length} removed</summary>${removed.map((u) => `<div class="entry muted"><s>${esc(u.text)}</s></div>`).join('')}</details>` : ''}`;
}

function renderInstructions() {
  const pending = Object.values(S.policySuggestions).filter((p) => p.status === 'pending');
  return `<p class="muted small">Plain-language directions about how the Partner helps: challenge, exploration, teaching or delegation. Your edits take effect on the next request.</p>
    ${S.instructions.map((i) => editing.instruction === i.id
      ? `<div class="entry editing"><textarea data-i-text="${i.id}" rows="2">${esc(i.text)}</textarea><div class="row"><button class="small primary" data-i-save="${i.id}">Save</button><button class="small" data-i-cancel>Cancel</button></div></div>`
      : `<div class="entry ${i.active ? '' : 'inactive'}"><div>${esc(i.text)}</div><div class="row">
          <label class="switch"><input type="checkbox" data-i-toggle="${i.id}" ${i.active ? 'checked' : ''}> active</label>
          <span class="muted small">v${i.version} · ${i.origin === 'writer' ? 'yours' : 'Partner-suggested, approved by you'}</span>
          <button class="small" data-i-edit="${i.id}">Edit</button><button class="small" data-i-del="${i.id}">Delete</button></div></div>`).join('') || '<div class="muted small">No instructions yet. The default collaboration policy applies.</div>'}
    <h3>Add an instruction</h3>
    <textarea id="i-new" rows="2" placeholder="e.g. Ask me for a counterexample when I overgeneralise."></textarea>
    <div class="row"><button class="small primary" id="i-add">Add instruction</button></div>
    ${pending.length ? `<h3>Suggested by the Partner</h3>${pending.map((p) => `<div class="entry"><div>${esc(p.text)}</div><div class="muted small">${esc(p.reason)}</div><div class="row"><button class="small primary" data-policy="${p.id}|approve">Approve</button><button class="small" data-policy="${p.id}|edit">Edit &amp; approve</button><button class="small" data-policy="${p.id}|decline">Decline</button></div></div>`).join('')}` : ''}`;
}

let libFilter = 'all';
function renderLibrary() {
  const infl = Object.fromEntries(S.meta.influences.map((i) => [i.id, i]));
  const types = { all: 'All', writing_craft: 'Writing craft', intellectual_craft: 'Intellectual craft', structure: 'Structures', personal: 'Mine' };
  const records = S.library.filter((r) => libFilter === 'all' || r.type === libFilter);
  const groups = {};
  for (const r of records) (groups[r.influence] ||= []).push(r);
  const activeCount = S.library.filter((r) => r.active).length;
  const rec = (r) => editing.record === r.id
    ? `<div class="entry editing">${['title', 'principle', 'notice', 'try', 'conditions'].map((k) => `<label class="field">${k}<textarea data-r-field="${k}" rows="${k === 'title' ? 1 : 2}">${esc(r[k])}</textarea></label>`).join('')}
        <div class="row"><button class="small primary" data-r-save="${r.id}">Save adaptation</button><button class="small" data-r-cancel>Cancel</button></div></div>`
    : `<div class="entry practice ${r.active ? '' : 'inactive'}">
        <div class="row space"><b>${esc(r.title)}</b><label class="switch"><input type="checkbox" data-r-toggle="${r.id}" ${r.active ? 'checked' : ''}> active</label></div>
        <div class="muted small">${esc(r.id)} · v${r.version} · ${esc(types[r.type] || r.type)}${r.adaptedByWriter ? ' · <b>adapted by you</b>' : ''}</div>
        ${r.principle ? `<div class="small"><span class="k">Principle</span> ${esc(r.principle)}</div>` : ''}
        ${r.notice ? `<div class="small"><span class="k">Notice</span> ${esc(r.notice)}</div>` : ''}
        ${r.try && r.try !== r.principle ? `<div class="small"><span class="k">Try</span> ${esc(r.try)}</div>` : ''}
        ${r.conditions ? `<div class="small"><span class="k">Conditions</span> ${esc(r.conditions)}</div>` : ''}
        ${r.adaptedFrom ? `<details class="small"><summary>Original (v${r.adaptedFrom.version})</summary>${['principle', 'notice', 'try', 'conditions'].filter((k) => r.adaptedFrom[k]).map((k) => `<div><span class="k">${k}</span> ${esc(r.adaptedFrom[k])}</div>`).join('')}</details>` : ''}
        <div class="row">${(r.sources || []).map((s) => `<a class="small" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(' · ')}<button class="small" data-r-edit="${r.id}">Edit</button></div>
      </div>`;
  return `<p class="muted small">Source-linked practices supplied to the Partner. ${activeCount} active will be sent on the next request. Adapting a practice keeps its attribution.</p>
    <div class="row filters">${Object.entries(types).map(([k, v]) => `<button class="chip ${libFilter === k ? 'on' : ''}" data-lib-filter="${k}">${v}</button>`).join('')}</div>
    ${Object.entries(groups).map(([inf, rs]) => `<h3>${esc(infl[inf]?.name || 'Personal')}${infl[inf]?.source ? ` <a class="small" href="${esc(infl[inf].source.url)}" target="_blank" rel="noopener">source</a>` : ''}</h3>${rs.map(rec).join('')}`).join('')}
    <h3>Add a personal practice</h3>
    <input id="r-new-title" placeholder="Title, e.g. Ask for the counterexample">
    <textarea id="r-new-principle" rows="2" placeholder="Principle or what to try, in plain language"></textarea>
    <input id="r-new-conditions" placeholder="Conditions or exceptions (optional)">
    <div class="row"><button class="small primary" id="r-add">Add practice</button></div>`;
}

function renderReferences() {
  const roleLabel = { material: 'Material for the writing', guidance: 'Shapes how the Partner helps', both: 'Both' };
  return `<p class="muted small">Material available to this work. A reference only shapes the Partner’s behaviour if you explicitly adopt it as guidance. Automatic URL extraction is not available; add a description or paste text.</p>
    ${S.references.map((r) => `<div class="entry"><div class="row space"><b>${esc(r.title)}</b><button class="small" data-ref-del="${r.id}">Remove</button></div>
      ${r.url ? `<a class="small" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>` : ''}
      ${r.description ? `<div class="small">${esc(r.description)}</div>` : ''}
      ${r.text ? `<details class="small"><summary>Text (${r.text.length} chars)</summary><pre>${esc(r.text)}</pre></details>` : ''}
      <div class="row"><label class="small">Role <select data-ref-role="${r.id}">${Object.entries(roleLabel).map(([k, v]) => `<option value="${k}" ${r.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div></div>`).join('') || '<div class="muted small">No references yet.</div>'}
    <h3>Add a reference</h3>
    <input id="ref-title" placeholder="Title">
    <input id="ref-url" placeholder="Source link (optional)">
    <textarea id="ref-desc" rows="2" placeholder="Description — what it is and why it matters"></textarea>
    <textarea id="ref-text" rows="3" placeholder="Pasted text (optional)"></textarea>
    <div class="row"><label class="small">Role <select id="ref-role"><option value="material">Material for the writing</option><option value="guidance">Shapes how the Partner helps</option><option value="both">Both</option></select></label>
    <button class="small primary" id="ref-add">Add reference</button></div>`;
}

function renderRecords() {
  const next = S.nextRequest;
  const nextBox = `<div class="entry next"><b>Next request will include</b>
    <div class="small">Policy <code>${esc(S.meta.policyVersion)}</code> · model <code>${esc(S.meta.model)}</code> · ${S.meta.mode === 'mock' ? '<b class="warn">MOCK mode</b>' : 'live via local claude CLI'}</div>
    <div class="small"><span class="k">Instructions</span> ${next.instructions.length ? next.instructions.map((i) => `“${esc(i.text)}” <span class="muted">v${i.version}</span>`).join('; ') : '<span class="muted">none</span>'}</div>
    <div class="small"><span class="k">Active practices</span> ${next.activeRecords.length}: <span class="muted">${next.activeRecords.map((r) => `${esc(r.id)}@v${r.version}`).join(', ')}</span></div>
    <div class="small"><span class="k">Understanding</span> ${next.understanding.length ? next.understanding.map((u) => `${esc(u.text)} <span class="muted">(${u.basis})</span>`).join('; ') : '<span class="muted">none</span>'}</div>
    <div class="small"><span class="k">References</span> ${next.references.length ? next.references.map((r) => `${esc(r.title)} <span class="muted">(${r.role})</span>`).join('; ') : '<span class="muted">none</span>'}</div></div>`;
  const prev = (i) => S.records[i - 1];
  const diffCfg = (rec, i) => {
    const p = prev(i);
    if (!p) return '';
    const a = new Set(p.request.activeRecords.map((r) => `${r.id}@${r.version}`));
    const b = new Set(rec.request.activeRecords.map((r) => `${r.id}@${r.version}`));
    const added = [...b].filter((x) => !a.has(x));
    const removed = [...a].filter((x) => !b.has(x));
    const insA = p.request.instructions.map((x) => `${x.text}`).join('|');
    const insB = rec.request.instructions.map((x) => `${x.text}`).join('|');
    const uA = p.request.understanding.map((x) => x.text + x.basis).join('|');
    const uB = rec.request.understanding.map((x) => x.text + x.basis).join('|');
    const parts = [];
    if (added.length) parts.push(`+ practices ${added.join(', ')}`);
    if (removed.length) parts.push(`− practices ${removed.join(', ')}`);
    if (insA !== insB) parts.push('instructions changed');
    if (uA !== uB) parts.push('understanding changed');
    return parts.length ? `<div class="small changed">Changed since previous request: ${esc(parts.join(' · '))}</div>` : '<div class="small muted">Same settings as the previous request.</div>';
  };
  const list = S.records.map((rec, i) => ({ rec, i })).reverse().map(({ rec, i }) => {
    const open = expandedRecords.has(rec.id);
    const contrib = rec.contributions.map((c) => `<li><b>${esc(c.type)}</b> — ${esc(short(c.reason, 200)) || '<span class="muted">no reason</span>'}
        <div class="small">cited: ${c.cited.length ? c.cited.map(esc).join(', ') : '<span class="muted">none</span>'}${c.suppressedCitations.length ? ` · <span class="warn">suppressed: ${c.suppressedCitations.map(esc).join(', ')}</span>` : ''}</div>
        <div class="small muted">outcome: ${esc(c.contributionId && S.contributions[c.contributionId] ? outcomeOf(S.contributions[c.contributionId], c) : c.outcome)}</div></li>`).join('');
    const events = rec.events.map((e) => `<li class="small"><span class="muted">${time(e.time)}</span> <b>${esc(e.type)}</b>${e.reason ? ` — ${esc(e.reason)}` : ''}${e.before != null || e.after != null ? `<div class="diff small">${e.before != null ? `<div class="del">${esc(short(e.before, 300))}</div>` : ''}${e.after != null ? `<div class="ins">${esc(short(e.after, 300))}</div>` : ''}</div>` : ''}${e.ids ? ` ${esc(e.ids.join(', '))}` : ''}</li>`).join('');
    return `<div class="entry record ${rec.id === focusRecordId ? 'focus' : ''}" id="rec-${rec.id}">
      <div class="row space"><b>Turn ${i + 1}</b><span class="small">${time(rec.time)} · ${rec.mode === 'mock' ? '<span class="warn">MOCK</span>' : esc(rec.servedModels.join(', ') || rec.requestedModel)} · <span class="status s-${rec.status}">${esc(rec.status)}</span></span></div>
      <div class="small">“${esc(short(rec.request.message, 120))}”${rec.request.selection ? ` <span class="muted">on “${esc(short(rec.request.selection.text, 60))}”</span>` : ''}</div>
      ${diffCfg(rec, i)}
      ${rec.error ? `<div class="warn small">${esc(rec.error)}</div>` : ''}
      <button class="link" data-rec-toggle="${rec.id}">${open ? 'Hide details' : 'Supplied · Invoked · Observed'}</button>
      ${open ? `<div class="rec-details">
        <h4>Supplied</h4>
        <div class="small">Policy <code>${esc(rec.request.policyVersion)}</code> · doc revision ${rec.request.docRevision} · requested model <code>${esc(rec.requestedModel)}</code>${rec.servedModels.length ? ` · served by <code>${esc(rec.servedModels.join(', '))}</code>` : ''}${rec.response?.durationMs ? ` · ${(rec.response.durationMs / 1000).toFixed(1)}s` : ''}</div>
        <div class="small"><span class="k">Instructions</span> ${rec.request.instructions.length ? rec.request.instructions.map((x) => `“${esc(x.text)}” v${x.version}`).join('; ') : '<span class="muted">none</span>'}</div>
        <div class="small"><span class="k">Practices (${rec.request.activeRecords.length})</span> <span class="muted">${rec.request.activeRecords.map((r) => `${esc(r.id)}@v${r.version}`).join(', ')}</span></div>
        <div class="small"><span class="k">Understanding</span> ${rec.request.understanding.length ? rec.request.understanding.map((u) => `${esc(u.text)} (${u.basis})`).join('; ') : '<span class="muted">none</span>'}</div>
        <details class="small"><summary>Full request (system prompt + user prompt)</summary><pre>${esc(rec.request.systemPrompt)}\n\n────────\n\n${esc(rec.request.userPrompt)}</pre></details>
        <h4>Invoked</h4><ol class="small">${contrib || '<li class="muted">No contributions</li>'}</ol>
        ${rec.response?.raw ? `<details class="small"><summary>Raw reply</summary><pre>${esc(JSON.stringify(rec.response.raw, null, 2))}</pre></details>` : ''}
        <h4>Observed</h4><ul>${events || '<li class="small muted">No application events yet (nothing was proposed, or no decision made).</li>'}</ul>
      </div>` : ''}
    </div>`;
  }).join('');
  return `${nextBox}<h3>Records</h3>${list || '<div class="muted small">No turns yet.</div>'}`;
}

function bindInspector(root) {
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, fn));
  // understanding
  on('[data-u-edit]', 'click', (e) => { editing.understanding = e.target.dataset.uEdit; renderInspector(); });
  on('[data-u-cancel]', 'click', () => { editing.understanding = null; renderInspector(); });
  on('[data-u-save]', 'click', (e) => { const id = e.target.dataset.uSave; const text = $(`[data-u-text="${id}"]`, root).value; const category = $(`[data-u-cat="${id}"]`, root).value; editing.understanding = null; act('PATCH', `/api/understanding/${id}`, { text, category }); });
  on('[data-u-remove]', 'click', (e) => act('DELETE', `/api/understanding/${e.target.dataset.uRemove}`));
  on('#u-add', 'click', () => { const text = $('#u-new-text', root).value.trim(); if (text) act('POST', '/api/understanding', { text, category: $('#u-new-cat', root).value }); });
  // instructions
  on('#i-add', 'click', () => { const text = $('#i-new', root).value.trim(); if (text) act('POST', '/api/instructions', { text }); });
  on('[data-i-toggle]', 'change', (e) => act('PATCH', `/api/instructions/${e.target.dataset.iToggle}`, { active: e.target.checked }));
  on('[data-i-edit]', 'click', (e) => { editing.instruction = e.target.dataset.iEdit; renderInspector(); });
  on('[data-i-cancel]', 'click', () => { editing.instruction = null; renderInspector(); });
  on('[data-i-save]', 'click', (e) => { const id = e.target.dataset.iSave; editing.instruction = null; act('PATCH', `/api/instructions/${id}`, { text: $(`[data-i-text="${id}"]`, root).value }); });
  on('[data-i-del]', 'click', (e) => act('DELETE', `/api/instructions/${e.target.dataset.iDel}`));
  // library
  on('[data-lib-filter]', 'click', (e) => { libFilter = e.target.dataset.libFilter; renderInspector(); });
  on('[data-r-toggle]', 'change', (e) => act('PATCH', `/api/library/${e.target.dataset.rToggle}`, { active: e.target.checked }));
  on('[data-r-edit]', 'click', (e) => { editing.record = e.target.dataset.rEdit; renderInspector(); });
  on('[data-r-cancel]', 'click', () => { editing.record = null; renderInspector(); });
  on('[data-r-save]', 'click', (e) => {
    const id = e.target.dataset.rSave;
    const box = e.target.closest('.entry');
    const fields = Object.fromEntries([...box.querySelectorAll('[data-r-field]')].map((t) => [t.dataset.rField, t.value]));
    editing.record = null;
    act('PATCH', `/api/library/${id}`, fields);
  });
  on('#r-add', 'click', () => act('POST', '/api/library', { title: $('#r-new-title', root).value, principle: $('#r-new-principle', root).value, conditions: $('#r-new-conditions', root).value }));
  // references
  on('#ref-add', 'click', () => act('POST', '/api/references', { title: $('#ref-title', root).value, url: $('#ref-url', root).value, description: $('#ref-desc', root).value, text: $('#ref-text', root).value, role: $('#ref-role', root).value }));
  on('[data-ref-role]', 'change', (e) => act('PATCH', `/api/references/${e.target.dataset.refRole}`, { role: e.target.value }));
  on('[data-ref-del]', 'click', (e) => act('DELETE', `/api/references/${e.target.dataset.refDel}`));
  // records
  on('[data-rec-toggle]', 'click', (e) => { const id = e.target.dataset.recToggle; expandedRecords.has(id) ? expandedRecords.delete(id) : expandedRecords.add(id); renderInspector(); });
}

// ---------------------------------------------------------------- Misc

function renderMeta() {
  const b = $('#mode-badge');
  const served = [...S.records].reverse().find((r) => r.status === 'ok')?.servedModels?.join(', ');
  b.textContent = S.meta.mode === 'mock' ? 'MOCK Partner — not live' : `Live · ${served ? `last reply: ${served}` : S.meta.model}`;
  b.className = `badge ${S.meta.mode === 'mock' ? 'warn-bg' : 'ok-bg'}`;
}

$('#copy-btn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(domPassages().map((p) => p.text).filter((t) => t.trim()).join('\n\n'));
  toast('Writing copied to clipboard');
});

$('#reset-btn').addEventListener('click', async () => {
  if (!confirm('Start a new session? The current draft, conversation and records will be cleared.')) return;
  selection = null;
  renderSelectionChip();
  act('POST', '/api/reset', null, true);
});

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${isError ? 'error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 6000 : 2500);
}

window.addEventListener('beforeunload', () => {
  const passages = domPassages();
  navigator.sendBeacon?.('/api/document', new Blob([JSON.stringify({ passages })], { type: 'application/json' }));
});

api('GET', '/api/state').then((st) => applyState(st, { canvas: true })).catch((e) => toast(e.message, true));
