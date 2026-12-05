// Live reading: the Partner reads along as the writer drafts.
// One long-lived `claude` process (stream-json in/out, fast model) re-reads only the
// paragraph that changed and returns light marks + a one-line map of the argument.
// Live marks are annotations only: no edit authority, nothing changes in the draft.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const LIVE_KINDS = ['question', 'assumption', 'unclear', 'interesting', 'craft'];

export const LIVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['notes', 'claim', 'rests_on', 'open_question'],
  properties: {
    notes: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['span', 'kind', 'remark', 'practice_id'],
        properties: {
          span: { type: 'string' },
          kind: { type: 'string', enum: LIVE_KINDS },
          remark: { type: 'string' },
          practice_id: { type: 'string' },
        },
      },
    },
    claim: { type: 'string' },
    rests_on: { type: 'string' },
    open_question: { type: 'string' },
  },
};

export function liveSystemPrompt(config) {
  const lines = [
    'You read along beside a writer drafting idea-driven nonfiction, like a sharp editor glancing at the page.',
    'Each user message gives ONE paragraph (with its neighbours for context). Judge only the CURRENT paragraph text.',
    'Earlier messages in this session are earlier versions or other paragraphs; stay consistent but do not repeat a mark the writer has since fixed.',
    '',
    'Return:',
    '- notes: 0 to 2 marks, only where an editor would genuinely pause. Zero is a good answer. Never more than 2.',
    '    span: the SHORTEST exact phrase that carries the issue, 1–7 words, copied character-for-character from the current paragraph. Never a whole sentence.',
    '    kind: question (something only the writer knows), assumption (an unstated premise), unclear (meaning unresolved), interesting (a detail worth more), craft (a writing-craft observation).',
    '    remark: one short sentence, at most 16 words. Prefer a question. Never rewrite the text. Never invent facts about the writer.',
    '    practice_id: the id of an active practice below that directly shaped this mark, or "".',
    '- claim: what this paragraph actually asserts, as the writer would put it (first person, their words), at most 10 words. "" for a fragment or note.',
    '- rests_on: the evidence or assumption the claim depends on, at most 8 words, or "".',
    '- open_question: the single most important thing this paragraph leaves unresolved, at most 12 words, addressed to the writer ("you"), or "" if nothing important is open.',
    '  If the next paragraph already answers it, the question is no longer open: return "".',
    'Ignore typos and grammar unless they change the meaning. No praise. No filler.',
  ];
  if (config.instructions.length) {
    lines.push('', 'The writer\'s personal instructions (follow them):');
    for (const i of config.instructions) lines.push(`- ${i.text}`);
  }
  if (config.activeRecords.length) {
    lines.push('', 'Active practices you may draw on (id — title: what to notice/try):');
    for (const r of config.activeRecords) lines.push(`- ${r.id} — ${r.title}: ${r.notice || r.try || r.principle}`);
  }
  return lines.join('\n');
}

export function liveUserMessage({ text, prev, next }) {
  const parts = [];
  if (prev) parts.push(`(previous paragraph, context only) ${prev.slice(0, 400)}`);
  parts.push(`CURRENT PARAGRAPH:\n${text}`);
  if (next) parts.push(`(next paragraph, context only) ${next.slice(0, 400)}`);
  return parts.join('\n\n');
}

const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'writing-studio-live-'));

/**
 * A single warm `claude` process. Requests are serialised; for each passage only the
 * newest request is kept in the queue (older ones resolve as superseded). The process is
 * restarted when the configuration (instructions / practices) changes, after a number of
 * reads (to keep its context small), or if it dies.
 */
export class LiveReader {
  constructor({ bin = process.env.CLAUDE_BIN || 'claude', model = 'sonnet', effort = 'low', maxReads = 30, timeoutMs = 30000 } = {}) {
    this.bin = bin;
    this.model = model;
    this.effort = effort;
    this.maxReads = maxReads;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.configKey = null;
    this.reads = 0;
    this.queue = []; // {passageId, system, configKey, message, resolve, reject}
    this.current = null;
    this.buf = '';
  }

  read({ passageId, system, message, onPartial }) {
    const configKey = crypto.createHash('sha1').update(system).digest('hex').slice(0, 12);
    return new Promise((resolve, reject) => {
      for (const q of this.queue.filter((x) => x.passageId === passageId)) q.resolve({ superseded: true });
      this.queue = this.queue.filter((x) => x.passageId !== passageId);
      this.queue.push({ passageId, system, configKey, message, onPartial, resolve, reject, partial: '' });
      this.#pump();
    });
  }

  /** Start (or restart) the process ahead of the first read, so the writer never waits for start-up. */
  warm(system) {
    const configKey = crypto.createHash('sha1').update(system).digest('hex').slice(0, 12);
    if (this.current || this.queue.length || (this.proc && this.configKey === configKey)) return;
    // The CLI finishes initialising (and caches the prompt) on its first message, so send a throwaway one.
    this.queue.push({ passageId: '__warm__', system, configKey, message: 'CURRENT PARAGRAPH:\n(warm-up: no paragraph yet — return no notes and empty fields)', resolve: () => {}, reject: () => {} });
    this.#pump();
  }

  get load() { return (this.current ? 1 : 0) + this.queue.length; }
  handles(passageId) { return this.current?.passageId === passageId || this.queue.some((q) => q.passageId === passageId); }

  #start(system, configKey) {
    this.#kill();
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', this.model, '--json-schema', JSON.stringify(LIVE_SCHEMA), '--system-prompt', system,
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'];
    if (this.effort) args.push('--effort', this.effort);
    const proc = spawn(this.bin, args, { cwd: WORKDIR, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    this.configKey = configKey;
    this.reads = 0;
    this.buf = '';
    proc.stdout.on('data', (d) => this.#onData(proc, d));
    proc.stderr.on('data', () => {});
    proc.stdin.on('error', () => {}); // EPIPE if the process died; handled by 'close'
    proc.on('error', (e) => this.#fail(proc, new Error(e.code === 'ENOENT' ? `"${this.bin}" not found` : e.message)));
    proc.on('close', () => this.#fail(proc, new Error('live reader process exited')));
  }

  #kill() {
    if (this.proc) { const p = this.proc; this.proc = null; try { p.stdin.end(); p.kill('SIGTERM'); } catch { /* already gone */ } }
  }

  #fail(proc, err) {
    if (proc !== this.proc && this.current?.proc !== proc) return;
    if (proc === this.proc) this.proc = null;
    const cur = this.current;
    if (cur && cur.proc === proc) { clearTimeout(cur.timer); this.current = null; cur.reject(err); }
    this.#pump();
  }

  #pump() {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift();
    if (!this.proc || this.configKey !== job.configKey || this.reads >= this.maxReads) this.#start(job.system, job.configKey);
    const proc = this.proc;
    const started = Date.now();
    job.proc = proc;
    job.started = started;
    job.timer = setTimeout(() => { this.#kill(); this.#fail(proc, new Error('live read timed out')); }, this.timeoutMs);
    this.current = job;
    this.reads += 1;
    proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: job.message } }) + '\n');
  }

  #onData(proc, chunk) {
    if (proc !== this.proc) return;
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'stream_event' && this.current) {
        const e = ev.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'input_json_delta') {
          this.current.partial += e.delta.partial_json;
          try { this.current.onPartial?.(this.current.partial, Date.now() - this.current.started); } catch { /* display only */ }
        }
        continue;
      }
      if (ev.type !== 'result' || !this.current) continue;
      const job = this.current;
      this.current = null;
      clearTimeout(job.timer);
      if (ev.is_error || ev.subtype !== 'success' || !ev.structured_output) job.reject(new Error(`live read failed: ${ev.subtype || 'no output'}`));
      else job.resolve({ output: ev.structured_output, ms: Date.now() - job.started, model: Object.keys(ev.modelUsage || {})[0] || this.model });
      this.#pump();
    }
  }

  close() { this.#kill(); }
}

/**
 * Pull marks out of a partial JSON reply as it streams: complete note objects, plus the
 * note still being written once its span and kind are known (its remark may be incomplete).
 */
export function partialNotes(partial) {
  const out = [];
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < partial.length; i++) {
    const ch = partial[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') { depth += 1; if (depth === 3 && ch === '{') start = i; }
    else if (ch === '}' || ch === ']') {
      if (depth === 3 && ch === '}' && start >= 0) { try { out.push({ ...JSON.parse(partial.slice(start, i + 1)), complete: true }); } catch { /* ignore */ } start = -1; }
      depth -= 1;
    }
  }
  if (start >= 0) {
    const frag = partial.slice(start);
    const str = (k) => { const m = frag.match(new RegExp(`"${k}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`)); if (!m) return null; try { return JSON.parse(`"${m[1]}"`); } catch { return null; } };
    const span = str('span'), kind = str('kind');
    if (span && kind) {
      const rm = frag.match(/"remark"\s*:\s*"((?:\\.|[^"\\])*)/);
      let remark = '';
      if (rm) { try { remark = JSON.parse(`"${rm[1].replace(/\\$/, '')}"`); } catch { remark = ''; } }
      out.push({ span, kind, remark, practice_id: str('practice_id') || '', complete: false });
    }
  }
  return out;
}

/** A small pool of warm readers so one paragraph's read never waits behind another's. */
export class LivePool {
  constructor({ size = 2, ...opts } = {}) { this.readers = Array.from({ length: size }, () => new LiveReader(opts)); }
  warm(system) { for (const r of this.readers) r.warm(system); }
  read(job) {
    const r = this.readers.find((x) => x.handles(job.passageId)) || [...this.readers].sort((a, b) => a.load - b.load)[0];
    return r.read(job);
  }
  close() { for (const r of this.readers) r.close(); }
}

/** Keep only marks that point at real words in the current text and practices that were supplied. */
export function validateLive(output, text, suppliedIds) {
  const notes = [];
  const seen = new Set();
  for (const n of output?.notes || []) {
    const span = typeof n.span === 'string' ? n.span.trim() : '';
    if (!span || span.length > 140 || !text.includes(span) || seen.has(span)) continue;
    seen.add(span);
    const practice = suppliedIds.has(n.practice_id) ? n.practice_id : '';
    notes.push({
      id: crypto.createHash('sha1').update(span + n.remark).digest('hex').slice(0, 10),
      span,
      kind: LIVE_KINDS.includes(n.kind) ? n.kind : 'question',
      remark: String(n.remark || '').slice(0, 240),
      practiceId: practice,
      suppressedPractice: n.practice_id && !practice ? n.practice_id : '',
    });
    if (notes.length === 2) break;
  }
  const s = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  return { notes, claim: s(output?.claim, 160), restsOn: s(output?.rests_on, 160), openQuestion: s(output?.open_question, 180) };
}
