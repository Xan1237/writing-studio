// Session state and the edit/authority guarantees (doc 05).
// Everything that protects the writer's control over the draft lives here, in code,
// never in the prompt.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { defaultLibrary } from './library.js';

export const POLICY_VERSION = 'collab-policy@1';

// Dials: friendly controls that write plain-language instructions the writer can read.
// The middle level of each dial is the default policy and sends no instruction.
export const DIALS = {
  challenge: { label: 'Challenge', levels: [
    ['gentle', 'Gentle', 'Be gentle: challenge only when something clearly does not hold, and say what works first.'],
    ['balanced', 'Balanced', null],
    ['hard', 'Push hard', 'Push hard: challenge weak claims every time, offer the strongest counterexample, and do not soften it.'],
  ] },
  initiative: { label: 'Initiative', levels: [
    ['wait', 'Wait to be asked', 'Wait to be asked: never draft or propose changes unless I ask; questions and marks only.'],
    ['suggest', 'Suggest', null],
    ['draft', 'Draft freely', 'Take initiative: when a rough version would help me think, put a draft on the page as a proposal.'],
  ] },
  teaching: { label: 'Teaching', levels: [
    ['do', 'Just do it', 'Just do it: when I ask for a change, make it without explaining the technique.'],
    ['explain', 'When useful', null],
    ['teach', 'Teach me', 'Teach me: name the technique behind a suggestion and show me how to try it myself.'],
  ] },
  marks: { label: 'Live marks', levels: [
    ['fewer', 'Fewer', 'When reading along, mark at most one thing per paragraph, and only something important.'],
    ['normal', 'Normal', null],
    ['more', 'More', 'When reading along, mark up to two things per paragraph, including smaller craft points.'],
  ] },
};

export const uid = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
const now = () => new Date().toISOString();
const clone = (x) => JSON.parse(JSON.stringify(x));

export class StudioError extends Error {
  constructor(message, code = 'rejected', status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function newSession() {
  return {
    id: uid('sess'),
    createdAt: now(),
    doc: { revision: 0, passages: [{ id: uid('p'), text: '', version: 0, kept: false }] },
    conversation: [], // {id, role: 'writer'|'partner'|'system', text, turnId?, time}
    understanding: [], // {id, category, text, basis, source:{turnId|null, by}, status, history[]}
    instructions: [], // {id, text, origin: 'writer'|'partner_approved', version, active}
    library: defaultLibrary(),
    references: [], // {id, title, url, description, text, role: 'material'|'guidance'|'both'}
    proposals: {}, // id -> proposal
    policySuggestions: {}, // id -> {id, turnId, text, reason, status}
    contributions: {}, // id -> rendered contribution (for UI)
    threads: {}, // id -> {id, anchorPassageId|null, selection|null, createdAt, collapsed}
    live: {}, // passageId -> latest live read {text, notes, claim, restsOn, openQuestion, ...}
    liveLog: [], // provenance for live reads (capped)
    records: [], // contribution records (provenance), newest last
  };
}

export class Store {
  constructor(file) {
    this.file = file;
    this.s = null;
    if (file && fs.existsSync(file)) {
      try { this.s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.s = null; }
    }
    if (!this.s) this.s = newSession();
    this.s.threads ||= {};
    this.s.live ||= {};
    this.s.liveLog ||= [];
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s, null, 2));
    fs.renameSync(tmp, this.file);
  }

  reset() { this.s = newSession(); this.save(); }

  // ---------- document ----------

  passage(id) { return this.s.doc.passages.find((p) => p.id === id); }

  /**
   * The writer's own edits. The client sends the full ordered passage list
   * [{id, text}]; ids are stable and generated client-side for new passages.
   * Any pending proposal whose target changed or disappeared becomes stale.
   */
  syncDocument(incoming) {
    if (!Array.isArray(incoming) || incoming.length === 0) throw new StudioError('Document must contain at least one passage.', 'invalid', 400);
    const seen = new Set();
    const next = [];
    let changed = false;
    for (const item of incoming) {
      if (!item || typeof item.id !== 'string' || typeof item.text !== 'string') throw new StudioError('Malformed passage.', 'invalid', 400);
      if (seen.has(item.id)) throw new StudioError(`Duplicate passage id ${item.id}.`, 'invalid', 400);
      seen.add(item.id);
      const prev = this.passage(item.id);
      if (!prev) {
        next.push({ id: item.id, text: item.text, version: 1, kept: false });
        changed = true;
      } else if (prev.text !== item.text) {
        next.push({ ...prev, text: item.text, version: prev.version + 1 });
        changed = true;
        this.#staleProposalsFor(prev.id, 'You edited the target passage while this proposal was pending.');
      } else {
        next.push(prev);
      }
    }
    for (const p of this.s.doc.passages) {
      if (!seen.has(p.id)) {
        changed = true;
        this.#staleProposalsFor(p.id, 'The target passage was removed.');
      }
    }
    const orderChanged = next.map((p) => p.id).join() !== this.s.doc.passages.map((p) => p.id).join();
    if (changed || orderChanged) {
      this.s.doc.passages = next;
      this.s.doc.revision += 1;
      this.save();
    }
    return this.s.doc;
  }

  setKept(passageId, kept) {
    const p = this.passage(passageId);
    if (!p) throw new StudioError('That passage no longer exists.', 'missing_target', 404);
    p.kept = !!kept;
    this.save();
    return p;
  }

  #staleProposalsFor(passageId, reason) {
    for (const pr of Object.values(this.s.proposals)) {
      if (pr.status !== 'pending') continue;
      if (pr.targetId === passageId || pr.anchorId === passageId) {
        pr.status = 'stale';
        pr.statusReason = reason;
        this.#event(pr, 'stale', { reason });
      }
    }
  }

  // ---------- proposals ----------

  /**
   * Register a model (or option-derived) proposal. Validation happens here so that
   * an invalid target is visible as invalid, never silently converted.
   */
  addProposal({ turnId, recordId, contributionId, operation, targetId, anchorId, original, proposed, reason, cited }) {
    const pr = {
      id: uid('prop'), turnId, recordId, contributionId, operation,
      targetId: operation === 'replace' ? targetId : null,
      anchorId: operation === 'insert_after' ? anchorId : null,
      original: operation === 'replace' ? original : '',
      proposed, reason, cited: cited || [],
      baseRevision: this.s.doc.revision, baseVersion: null,
      status: 'pending', statusReason: '', applied: null, createdAt: now(),
    };
    const problem = this.#checkProposal(pr, { initial: true });
    if (problem) {
      pr.status = problem.status;
      pr.statusReason = problem.reason;
    } else if (operation === 'replace') {
      pr.baseVersion = this.passage(targetId).version;
    } else if (anchorId !== '__start__') {
      pr.baseVersion = this.passage(anchorId).version;
    }
    this.s.proposals[pr.id] = pr;
    this.#event(pr, 'proposed', { status: pr.status, reason: pr.statusReason });
    return pr;
  }

  #checkProposal(pr, { initial = false } = {}) {
    if (!pr.proposed || typeof pr.proposed !== 'string') return { status: 'invalid', reason: 'The proposal has no proposed text.' };
    if (pr.operation === 'replace') {
      const p = pr.targetId && this.passage(pr.targetId);
      if (!p) return { status: initial ? 'invalid' : 'stale', reason: 'The target passage does not exist. A missing target is never turned into an insertion.' };
      if (p.kept) return { status: 'blocked', reason: 'The target passage is kept (protected from Partner edits).' };
      if (!pr.original) return { status: 'invalid', reason: 'The proposal does not say which text it replaces.' };
      if (!initial && p.version !== pr.baseVersion) return { status: 'stale', reason: 'The passage changed after this proposal was made.' };
      const count = occurrences(p.text, pr.original);
      if (count === 0) return { status: initial ? 'invalid' : 'stale', reason: 'The text this proposal replaces is not in the target passage.' };
      if (count > 1) return { status: 'invalid', reason: 'The text this proposal replaces appears more than once in the passage, so the target is ambiguous.' };
      return null;
    }
    if (pr.operation === 'insert_after') {
      if (pr.anchorId === '__start__') return null;
      const a = pr.anchorId && this.passage(pr.anchorId);
      if (!a) return { status: initial ? 'invalid' : 'stale', reason: 'The insertion anchor does not exist. Nothing will be appended without an explicit anchor.' };
      if (!initial && a.version !== pr.baseVersion) return { status: 'stale', reason: 'The anchor passage changed after this proposal was made.' };
      return null;
    }
    return { status: 'invalid', reason: `Unknown operation "${pr.operation}".` };
  }

  /** Accept exactly once. A retry or double-click returns the earlier result. */
  acceptProposal(id, { editedText } = {}) {
    const pr = this.s.proposals[id];
    if (!pr) throw new StudioError('No such proposal.', 'missing', 404);
    if (pr.status === 'accepted') return { proposal: pr, alreadyApplied: true };
    if (pr.status !== 'pending') throw new StudioError(`This proposal is ${pr.status}${pr.statusReason ? `: ${pr.statusReason}` : '.'}`, pr.status);

    const problem = this.#checkProposal(pr);
    if (problem) {
      pr.status = problem.status;
      pr.statusReason = problem.reason;
      this.#event(pr, problem.status, { reason: problem.reason });
      this.save();
      throw new StudioError(problem.reason, problem.status);
    }

    const text = typeof editedText === 'string' && editedText.length ? editedText : pr.proposed;
    const writerModified = text !== pr.proposed;

    if (pr.operation === 'replace') {
      const p = this.passage(pr.targetId);
      const before = p.text;
      const after = before.replace(pr.original, () => text); // exactly one occurrence, checked above
      p.text = after;
      p.version += 1;
      pr.applied = { passageId: p.id, before, after, inserted: false, text, writerModified };
    } else {
      const newP = { id: uid('p'), text, version: 1, kept: false };
      const idx = pr.anchorId === '__start__' ? 0 : this.s.doc.passages.findIndex((x) => x.id === pr.anchorId) + 1;
      this.s.doc.passages.splice(idx, 0, newP);
      pr.applied = { passageId: newP.id, before: null, after: text, inserted: true, text, writerModified };
    }
    this.s.doc.revision += 1;
    pr.status = 'accepted';
    pr.statusReason = writerModified ? 'Accepted with your changes.' : '';
    this.#event(pr, 'accepted', { before: pr.applied.before, after: pr.applied.after, writerModified });
    // Other pending proposals on the same passage now refer to an old version.
    for (const other of Object.values(this.s.proposals)) {
      if (other.id !== pr.id && other.status === 'pending' && (other.targetId === pr.applied.passageId || other.anchorId === pr.applied.passageId)) {
        other.status = 'stale';
        other.statusReason = 'Another accepted change altered this passage.';
        this.#event(other, 'stale', { reason: other.statusReason });
      }
    }
    this.save();
    return { proposal: pr, alreadyApplied: false };
  }

  rejectProposal(id) {
    const pr = this.s.proposals[id];
    if (!pr) throw new StudioError('No such proposal.', 'missing', 404);
    if (pr.status === 'rejected') return pr;
    if (pr.status === 'accepted') throw new StudioError('Already accepted; use Undo instead.', 'accepted');
    const prior = pr.status;
    pr.status = 'rejected';
    pr.statusReason = prior !== 'pending' ? `Dismissed (was ${prior}).` : '';
    this.#event(pr, 'rejected', {});
    this.save();
    return pr;
  }

  undoProposal(id) {
    const pr = this.s.proposals[id];
    if (!pr) throw new StudioError('No such proposal.', 'missing', 404);
    if (pr.status === 'undone') return pr;
    if (pr.status !== 'accepted') throw new StudioError('Only an accepted change can be undone.', pr.status);
    const p = this.passage(pr.applied.passageId);
    if (pr.applied.inserted) {
      if (!p) throw new StudioError('The inserted passage is already gone.', 'missing_target');
      if (p.text !== pr.applied.after) throw new StudioError('You have edited the inserted passage since; undo would discard your words. Edit it directly instead.', 'diverged');
      this.s.doc.passages = this.s.doc.passages.filter((x) => x.id !== p.id);
      if (this.s.doc.passages.length === 0) this.s.doc.passages.push({ id: uid('p'), text: '', version: 1, kept: false });
    } else {
      if (!p) throw new StudioError('The passage this change applied to no longer exists.', 'missing_target');
      if (p.text !== pr.applied.after) throw new StudioError('You have edited this passage since the change; undo would discard your words. Edit it directly instead.', 'diverged');
      p.text = pr.applied.before;
      p.version += 1;
    }
    this.s.doc.revision += 1;
    pr.status = 'undone';
    this.#event(pr, 'undone', { restored: pr.applied.before });
    this.save();
    return pr;
  }

  #event(pr, type, detail) {
    const rec = pr.recordId && this.s.records.find((r) => r.id === pr.recordId);
    if (!rec) return;
    rec.events.push({ time: now(), proposalId: pr.id, contributionId: pr.contributionId, type, ...detail });
  }

  // ---------- threads (conversation kept beside the material it concerns) ----------

  setThread(id, { collapsed }) {
    const t = this.s.threads[id];
    if (!t) throw new StudioError('No such thread.', 'missing', 404);
    if (typeof collapsed === 'boolean') t.collapsed = collapsed;
    this.save();
    return t;
  }

  dismissContribution(id) {
    const c = this.s.contributions[id];
    if (!c) throw new StudioError('No such contribution.', 'missing', 404);
    c.dismissed = true;
    const rec = this.s.records.find((r) => r.id === c.recordId);
    if (rec) rec.events.push({ time: now(), type: 'dismissed', contributionId: id });
    this.save();
    return c;
  }

  // ---------- live reading ----------

  recordLiveRead(passageId, entry) {
    this.s.live[passageId] = entry;
    this.s.liveLog.push({ time: entry.time, passageId, text: entry.text, model: entry.model, ms: entry.ms, supplied: entry.supplied, notes: entry.notes.map(({ span, kind, practiceId, suppressedPractice }) => ({ span, kind, practiceId, suppressedPractice })), claim: entry.claim, openQuestion: entry.openQuestion });
    if (this.s.liveLog.length > 300) this.s.liveLog.splice(0, this.s.liveLog.length - 300);
    // Drop reads for passages that no longer exist.
    for (const id of Object.keys(this.s.live)) if (!this.passage(id)) delete this.s.live[id];
    this.save();
  }

  // ---------- understanding ----------

  addUnderstanding({ category, text, basis, turnId, by }) {
    const u = { id: uid('u'), category, text, basis, source: { turnId: turnId || null, by }, status: 'active', history: [], createdAt: now() };
    this.s.understanding.push(u);
    this.save();
    return u;
  }

  correctUnderstanding(id, { text, category, basis }) {
    const u = this.s.understanding.find((x) => x.id === id);
    if (!u) throw new StudioError('No such understanding entry.', 'missing', 404);
    u.history.push({ time: now(), text: u.text, category: u.category, basis: u.basis });
    if (typeof text === 'string' && text.trim()) u.text = text.trim();
    if (category) u.category = category;
    // A writer's correction makes the statement theirs.
    u.basis = basis || 'stated';
    u.source = { ...u.source, by: 'writer_correction' };
    this.save();
    return u;
  }

  removeUnderstanding(id) {
    const u = this.s.understanding.find((x) => x.id === id);
    if (!u) throw new StudioError('No such understanding entry.', 'missing', 404);
    u.status = 'removed';
    u.history.push({ time: now(), removed: true });
    this.save();
    return u;
  }

  // ---------- instructions ----------

  addInstruction(text, origin = 'writer') {
    if (!text || !text.trim()) throw new StudioError('Instruction is empty.', 'invalid', 400);
    const ins = { id: uid('ins'), text: text.trim(), origin, version: 1, active: true, createdAt: now() };
    this.s.instructions.push(ins);
    this.save();
    return ins;
  }

  updateInstruction(id, { text, active }) {
    const ins = this.s.instructions.find((x) => x.id === id);
    if (!ins) throw new StudioError('No such instruction.', 'missing', 404);
    if (typeof text === 'string' && text.trim() && text.trim() !== ins.text) { ins.text = text.trim(); ins.version += 1; }
    if (typeof active === 'boolean') ins.active = active;
    this.save();
    return ins;
  }

  setDial(dial, level) {
    const d = DIALS[dial];
    const lv = d?.levels.find(([k]) => k === level);
    if (!lv) throw new StudioError('Unknown setting.', 'invalid', 400);
    const existing = this.s.instructions.find((i) => i.dial === dial);
    if (!lv[2]) {
      if (existing) this.s.instructions = this.s.instructions.filter((i) => i !== existing);
    } else if (existing) {
      if (existing.text !== lv[2]) { existing.text = lv[2]; existing.version += 1; }
      existing.level = level;
      existing.active = true;
    } else {
      this.s.instructions.push({ id: uid('ins'), text: lv[2], origin: 'dial', dial, level, version: 1, active: true, createdAt: now() });
    }
    this.save();
  }

  setRecordsActive(ids, active) {
    for (const r of this.s.library) if (ids.includes(r.id)) r.active = !!active;
    this.save();
  }

  deleteInstruction(id) {
    this.s.instructions = this.s.instructions.filter((x) => x.id !== id);
    this.save();
  }

  addPolicySuggestion({ turnId, recordId, contributionId, text, reason }) {
    const ps = { id: uid('pol'), turnId, recordId, contributionId, text, reason, status: 'pending', createdAt: now() };
    this.s.policySuggestions[ps.id] = ps;
    return ps;
  }

  decidePolicySuggestion(id, approve, editedText) {
    const ps = this.s.policySuggestions[id];
    if (!ps) throw new StudioError('No such suggestion.', 'missing', 404);
    if (ps.status !== 'pending') return { suggestion: ps };
    let instruction = null;
    if (approve) {
      instruction = this.addInstruction(editedText?.trim() || ps.text, 'partner_approved');
      ps.status = 'approved';
      ps.instructionId = instruction.id;
    } else {
      ps.status = 'declined';
    }
    const rec = this.s.records.find((r) => r.id === ps.recordId);
    if (rec) rec.events.push({ time: now(), type: approve ? 'instruction_approved' : 'instruction_declined', contributionId: ps.contributionId, text: instruction?.text ?? ps.text });
    this.save();
    return { suggestion: ps, instruction };
  }

  // ---------- library ----------

  setRecordActive(id, active) {
    const r = this.s.library.find((x) => x.id === id);
    if (!r) throw new StudioError('No such practice.', 'missing', 404);
    r.active = !!active;
    this.save();
    return r;
  }

  /** Writer's adaptation: keep attribution, bump version, remember what it was adapted from. */
  editRecord(id, fields) {
    const r = this.s.library.find((x) => x.id === id);
    if (!r) throw new StudioError('No such practice.', 'missing', 404);
    const editable = ['title', 'principle', 'notice', 'try', 'conditions'];
    let changed = false;
    const prior = { version: r.version, ...Object.fromEntries(editable.map((k) => [k, r[k]])) };
    for (const k of editable) {
      if (typeof fields[k] === 'string' && fields[k] !== r[k]) { r[k] = fields[k]; changed = true; }
    }
    if (changed) {
      if (!r.personal && !r.adaptedFrom) r.adaptedFrom = prior;
      r.version += 1;
      r.adaptedByWriter = true;
    }
    this.save();
    return r;
  }

  addPersonalRecord({ title, principle, notice, try: tryIt, conditions }) {
    if (!title?.trim() || !(principle?.trim() || tryIt?.trim())) throw new StudioError('A personal practice needs a title and a principle or something to try.', 'invalid', 400);
    const r = {
      id: uid('my'), version: 1, type: 'personal', title: title.trim(), influence: 'personal', sources: [],
      principle: (principle || '').trim(), notice: (notice || '').trim(), try: (tryIt || principle || '').trim(), conditions: (conditions || '').trim(),
      active: true, adaptedFrom: null, personal: true,
    };
    this.s.library.push(r);
    this.save();
    return r;
  }

  // ---------- references ----------

  addReference({ title, url, description, text, role }) {
    if (!title?.trim()) throw new StudioError('A reference needs a title.', 'invalid', 400);
    const ref = { id: uid('ref'), title: title.trim(), url: (url || '').trim(), description: (description || '').trim(), text: (text || '').trim(), role: ['material', 'guidance', 'both'].includes(role) ? role : 'material', version: 1, createdAt: now() };
    this.s.references.push(ref);
    this.save();
    return ref;
  }

  updateReference(id, fields) {
    const ref = this.s.references.find((x) => x.id === id);
    if (!ref) throw new StudioError('No such reference.', 'missing', 404);
    for (const k of ['title', 'url', 'description', 'text']) if (typeof fields[k] === 'string') ref[k] = fields[k];
    if (['material', 'guidance', 'both'].includes(fields.role)) ref.role = fields.role;
    ref.version += 1;
    this.save();
    return ref;
  }

  deleteReference(id) {
    this.s.references = this.s.references.filter((x) => x.id !== id);
    this.save();
  }

  // ---------- configuration snapshot (what the next request will receive) ----------

  configSnapshot() {
    return clone({
      policyVersion: POLICY_VERSION,
      instructions: this.s.instructions.filter((i) => i.active).map(({ id, text, version, origin }) => ({ id, text, version, origin })),
      activeRecords: this.s.library.filter((r) => r.active).map(({ id, version, type, title, influence, principle, notice, try: t, conditions, sources }) => ({ id, version, type, title, influence, principle, notice, try: t, conditions, sources })),
      understanding: this.s.understanding.filter((u) => u.status === 'active').map(({ id, category, text, basis }) => ({ id, category, text, basis })),
      references: this.s.references.map(({ id, title, url, description, text, role, version }) => ({ id, title, url, description, text, role, version })),
    });
  }
}

export function occurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) { count += 1; i = haystack.indexOf(needle, i + needle.length); }
  return count;
}
