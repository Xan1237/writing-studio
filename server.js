// Writing Studio — Demo 01. Local server: static UI + JSON API.
// The Partner runs through the local `claude` CLI (your Claude Code login); no API key needed.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, StudioError, POLICY_VERSION } from './src/state.js';
import { runTurn } from './src/harness.js';
import { INFLUENCES } from './src/library.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1';
const MODE = process.env.STUDIO_MOCK === '1' ? 'mock' : 'live';
const MODEL = process.env.STUDIO_MODEL || ''; // empty = the claude CLI's default model
const EFFORT = process.env.STUDIO_EFFORT || ''; // optional: low | medium | high | xhigh | max
const DATA = process.env.STUDIO_DATA || path.join(here, 'data', 'session.json');

const store = new Store(DATA);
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
  return {
    ...store.s,
    meta: { mode: MODE, model: MODEL || 'claude CLI default', effort: EFFORT || 'default', policyVersion: POLICY_VERSION, turnInFlight, influences: INFLUENCES },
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
    if (url.pathname.startsWith('/api/')) {
      for (const [method, re, handler] of routes) {
        if (req.method !== method) continue;
        const m = url.pathname.match(re);
        if (!m) continue;
        const body = req.method === 'GET' ? {} : await readBody(req);
        const out = await handler(body, m.slice(1).map(decodeURIComponent));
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
  console.log(`Session file: ${DATA}`);
});
