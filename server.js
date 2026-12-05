// Writing Studio — Demo 01. Local server: static UI + JSON API.
// The Partner runs through the local `claude` CLI (your Claude Code login); no API key needed.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, StudioError, POLICY_VERSION, DIALS } from './src/state.js';
import { runTurn } from './src/harness.js';
import { LivePool, liveSystemPrompt, liveUserMessage, validateLive, partialNotes } from './src/live.js';
import { INFLUENCES } from './src/library.js';
import { toMarkdown, toText, toDocx, toReport, fileStem } from './src/export.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1';
const MODE = process.env.STUDIO_MOCK === '1' ? 'mock' : 'live';
const MODEL = process.env.STUDIO_MODEL || ''; // empty = the claude CLI's default model
const EFFORT = process.env.STUDIO_EFFORT || ''; // optional: low | medium | high | xhigh | max
const LIVE_MODEL = process.env.STUDIO_LIVE_MODEL || 'sonnet';
const LIVE_EFFORT = process.env.STUDIO_LIVE_EFFORT || 'low';
const LIVE_ENABLED = process.env.STUDIO_LIVE !== '0';
const DATA = process.env.STUDIO_DATA || path.join(here, 'data', 'session.json');

const store = new Store(DATA);
const live = MODE === 'live' && LIVE_ENABLED ? new LivePool({ size: 2, model: LIVE_MODEL, effort: LIVE_EFFORT }) : null;
const warmLive = () => live?.warm(liveSystemPrompt(store.configSnapshot()));
warmLive();
process.on('exit', () => live?.close());
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { live?.close(); process.exit(0); });

async function liveRead({ passageId, text, onMark }) {
  const p = store.passage(passageId);
  if (!p) throw new StudioError('That passage no longer exists.', 'missing_target', 404);
  if (p.text !== text) return { stale: true, passageId };
  if (!text.trim() || text.trim().length < 12) {
    const entry = { passageId, text, notes: [], claim: '', restsOn: '', openQuestion: '', ms: 0, model: '', time: new Date().toISOString(), supplied: [] };
    return { ...entry };
  }
  const config = store.configSnapshot();
  const idx = store.s.doc.passages.findIndex((x) => x.id === passageId);
  const prev = store.s.doc.passages.slice(0, idx).reverse().find((x) => x.text.trim())?.text;
  const next = store.s.doc.passages.slice(idx + 1).find((x) => x.text.trim())?.text;
  const supplied = config.activeRecords.map(({ id, version }) => ({ id, version }));
  let result;
  if (!live) {
    result = { output: { notes: [], claim: MODE === 'mock' ? '[MOCK] live reading is off in mock mode' : '', rests_on: '', open_question: '' }, ms: 0, model: MODE };
  } else {
    const suppliedIds = new Set(supplied.map((x) => x.id));
    let sent = '';
    const onPartial = onMark && ((partial, ms) => {
      // Stream marks to the page while the reply is still being written.
      const v = validateLive({ notes: partialNotes(partial) }, text, suppliedIds);
      const key = JSON.stringify(v.notes.map((n) => [n.span, n.remark]));
      if (v.notes.length && key !== sent) { sent = key; onMark({ notes: v.notes, ms }); }
    });
    result = await live.read({ passageId, system: liveSystemPrompt(config), message: liveUserMessage({ text, prev, next }), onPartial });
    if (result.superseded) return { superseded: true, passageId };
  }
  // If the writer kept typing, the read is still useful: its marks show wherever those words
  // still exist, and a newer read of the current text follows.
  const v = validateLive(result.output, text, new Set(supplied.map((x) => x.id)));
  const entry = { passageId, text, ...v, ms: result.ms, model: result.model, time: new Date().toISOString(), supplied };
  store.recordLiveRead(passageId, entry);
  return entry;
}
let turnInFlight = false;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 5_000_000) throw new StudioError('Request too large.', 'invalid', 413);
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new StudioError('Invalid JSON.', 'invalid', 400); }
}

function state() {
  const { liveLog, ...rest } = store.s;
  return {
    ...rest,
    liveReads: liveLog.length,
    meta: { dials: DIALS, live: !!live, liveModel: live ? LIVE_MODEL : null, mode: MODE, model: MODEL || 'claude CLI default', effort: EFFORT || 'default', policyVersion: POLICY_VERSION, turnInFlight, influences: INFLUENCES },
    nextRequest: store.configSnapshot(),
  };
}

const routes = [
  ['GET', /^\/api\/state$/, () => state()],


  ['PUT', /^\/api\/document$/, (b) => { store.syncDocument(b.passages); return state(); }],
  ['POST', /^\/api\/document$/, (b) => { store.syncDocument(b.passages); return { ok: true }; }], // unload beacon
  ['POST', /^\/api\/passages\/([^/]+)\/keep$/, (b, [id]) => { store.setKept(id, b.kept); return state(); }],

  ['POST', /^\/api\/turn$/, async (b) => {
    if (turnInFlight) throw new StudioError('The Partner is still answering the previous request.', 'busy', 409);
    turnInFlight = true;
    try {
      if (Array.isArray(b.passages)) store.syncDocument(b.passages); // flush the writer's latest words first
      const result = await runTurn(store, { message: b.message, selection: b.selection, threadId: b.threadId }, { mode: MODE, model: MODEL, effort: EFFORT });
      return { ...state(), turn: result };
    } finally {
      turnInFlight = false;
    }
  }],

  ['POST', /^\/api\/proposals\/([^/]+)\/accept$/, (b, [id]) => {
    if (Array.isArray(b.passages)) store.syncDocument(b.passages);
    const r = store.acceptProposal(id, { editedText: b.editedText });
    return { ...state(), alreadyApplied: r.alreadyApplied };
  }],
  ['POST', /^\/api\/proposals\/([^/]+)\/reject$/, (b, [id]) => { store.rejectProposal(id); return state(); }],
  ['POST', /^\/api\/proposals\/([^/]+)\/undo$/, (b, [id]) => {
    if (Array.isArray(b.passages)) store.syncDocument(b.passages);
    store.undoProposal(id);
    return state();
  }],

  // Turn one of a set of temporary alternatives into a pending proposal (the writer's choice).
  ['POST', /^\/api\/contributions\/([^/]+)\/options\/([^/]+)\/propose$/, (b, [cid, oid]) => {
    const c = store.s.contributions[cid];
    if (!c || c.type !== 'options') throw new StudioError('No such options contribution.', 'missing', 404);
    const opt = c.options.find((o) => o.id === oid);
    if (!opt) throw new StudioError('No such option.', 'missing', 404);
    if (!c.targetId || !c.optionOriginal) throw new StudioError('These alternatives are not tied to a passage. Copy the one you want into the draft yourself.', 'no_target', 409);
    const pr = store.addProposal({ turnId: c.turnId, recordId: c.recordId, contributionId: c.id, operation: 'replace', targetId: c.targetId, original: c.optionOriginal, proposed: opt.text, reason: `Chosen from alternatives: ${opt.label}`, cited: c.cited });
    opt.proposalId = pr.id;
    store.save();
    return state();
  }],

  ['PATCH', /^\/api\/threads\/([^/]+)$/, (b, [id]) => { store.setThread(id, b); return state(); }],
  ['POST', /^\/api\/contributions\/([^/]+)\/dismiss$/, (b, [id]) => { store.dismissContribution(id); return state(); }],

  ['POST', /^\/api\/understanding$/, (b) => { store.addUnderstanding({ category: b.category || 'work', text: b.text, basis: 'stated', turnId: null, by: 'writer' }); return state(); }],
  ['PATCH', /^\/api\/understanding\/([^/]+)$/, (b, [id]) => { store.correctUnderstanding(id, b); return state(); }],
  ['DELETE', /^\/api\/understanding\/([^/]+)$/, (b, [id]) => { store.removeUnderstanding(id); return state(); }],

  ['POST', /^\/api\/instructions$/, (b) => { store.addInstruction(b.text, 'writer'); return state(); }],
  ['PATCH', /^\/api\/instructions\/([^/]+)$/, (b, [id]) => { store.updateInstruction(id, b); return state(); }],
  ['DELETE', /^\/api\/instructions\/([^/]+)$/, (b, [id]) => { store.deleteInstruction(id); return state(); }],
  ['POST', /^\/api\/policy-suggestions\/([^/]+)$/, (b, [id]) => { store.decidePolicySuggestion(id, !!b.approve, b.text); return state(); }],

  ['POST', /^\/api\/dials$/, (b) => { store.setDial(b.dial, b.level); return state(); }],
  ['POST', /^\/api\/library\/bulk$/, (b) => { store.setRecordsActive(Array.isArray(b.ids) ? b.ids : [], !!b.active); return state(); }],
  ['POST', /^\/api\/library$/, (b) => { store.addPersonalRecord(b); return state(); }],
  ['PATCH', /^\/api\/library\/([^/]+)$/, (b, [id]) => {
    if (typeof b.active === 'boolean') store.setRecordActive(id, b.active);
    if (['title', 'principle', 'notice', 'try', 'conditions'].some((k) => typeof b[k] === 'string')) store.editRecord(id, b);
    return state();
  }],

  ['POST', /^\/api\/references$/, (b) => { store.addReference(b); return state(); }],
  ['PATCH', /^\/api\/references\/([^/]+)$/, (b, [id]) => { store.updateReference(id, b); return state(); }],
  ['DELETE', /^\/api\/references\/([^/]+)$/, (b, [id]) => { store.deleteReference(id); return state(); }],

  ['POST', /^\/api\/reset$/, () => { store.reset(); return state(); }],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/export' && req.method === 'GET') {
      const format = url.searchParams.get('format') || 'md';
      const notes = url.searchParams.get('notes') === '1';
      const stem = fileStem(store.s);
      const out = {
        md: () => [toMarkdown(store.s, { notes }), 'text/markdown; charset=utf-8', `${stem}.md`],
        txt: () => [toText(store.s, { notes }), 'text/plain; charset=utf-8', `${stem}.txt`],
        docx: () => [toDocx(store.s, { notes }), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', `${stem}.docx`],
        report: () => [toReport(store.s), 'text/html; charset=utf-8', `${stem}-session-report.html`],
      }[format];
      if (!out) return send(res, 400, { error: 'Unknown format' });
      const [body, type, name] = out();
      const inline = url.searchParams.get('inline') === '1' && format === 'report';
      res.writeHead(200, { 'content-type': type, 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`, 'cache-control': 'no-store' });
      return res.end(body);
    }
    if (url.pathname === '/api/live' && req.method === 'POST') {
      // Newline-delimited JSON: {type:'marks'} as the reply streams, then {type:'done'}.
      const b = await readBody(req);
      if (Array.isArray(b.passages)) store.syncDocument(b.passages);
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      const write = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch { /* client went away */ } };
      try {
        const entry = await liveRead({ passageId: b.passageId, text: b.text, onMark: (m) => write({ type: 'marks', ...m }) });
        write({ type: 'done', ...entry });
      } catch (e) {
        write({ type: 'error', error: e.message });
      }
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) {
      for (const [method, re, handler] of routes) {
        if (req.method !== method) continue;
        const m = url.pathname.match(re);
        if (!m) continue;
        const body = req.method === 'GET' ? {} : await readBody(req);
        const out = await handler(body, m.slice(1).map(decodeURIComponent));
        if (req.method !== 'GET' && /^\/api\/(instructions|dials|library|references|policy-suggestions|understanding|reset)/.test(url.pathname)) warmLive();
        return send(res, 200, out);
      }
      return send(res, 404, { error: 'Not found' });
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(here, 'public', path.normalize(file));
    if (!full.startsWith(path.join(here, 'public'))) return send(res, 403, { error: 'Forbidden' });
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (e) {
    const status = e instanceof StudioError ? e.status : 500;
    if (!(e instanceof StudioError)) console.error(e);
    send(res, status, { error: e.message, code: e.code || 'error', state: state() });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Writing Studio running at http://${HOST}:${PORT}`);
  console.log(`Partner: ${MODE === 'mock' ? 'MOCK (development only — not a live demo)' : `live via the local claude CLI (model: ${MODEL || 'CLI default'})`}`);
  console.log(`Live reading: ${live ? `on (${LIVE_MODEL}, effort ${LIVE_EFFORT}, warm claude process)` : 'off'}`);
  console.log(`Session file: ${DATA}`);
});
