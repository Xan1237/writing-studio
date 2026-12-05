// Downloads: the writing as Markdown, plain text, Word (.docx) or a session report (HTML).
// No dependencies: the .docx is a minimal OOXML package zipped by hand (stored entries + CRC32).

import { influenceName } from './library.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function titleOf(s) {
  const first = s.doc.passages.map((p) => p.text.trim()).find(Boolean) || 'Untitled';
  const sentence = first.split(/(?<=[.?!])\s/)[0];
  return sentence.length > 70 ? `${sentence.slice(0, 67).trim()}…` : sentence;
}

export function fileStem(s) {
  const t = titleOf(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'writing';
  return `${t}-${new Date().toISOString().slice(0, 10)}`;
}

/** Notes worth carrying into an export: live margin questions and Partner annotations, per passage. */
function notesFor(s, passageId) {
  const out = [];
  const live = s.live?.[passageId];
  const p = s.doc.passages.find((x) => x.id === passageId);
  if (live && p && live.text === p.text) {
    for (const n of live.notes || []) out.push(`“${n.span}”: ${n.remark}`);
    if (live.openQuestion) out.push(`Open question: ${live.openQuestion}`);
  }
  for (const c of Object.values(s.contributions)) {
    if (c.type === 'observation' && c.targetId === passageId && !c.dismissed && (!c.anchorText || p?.text.includes(c.anchorText))) {
      out.push(c.anchorText ? `“${c.anchorText}”: ${c.text}` : c.text);
    }
  }
  return out;
}

const paragraphs = (s) => s.doc.passages.filter((p) => p.text.trim());

export function toMarkdown(s, { notes = false } = {}) {
  const lines = [];
  for (const p of paragraphs(s)) {
    lines.push(p.text.trim(), '');
    if (notes) for (const n of notesFor(s, p.id)) lines.push(`> ✦ ${n}`, '');
  }
  return lines.join('\n').trim() + '\n';
}

export function toText(s, { notes = false } = {}) {
  const lines = [];
  for (const p of paragraphs(s)) {
    lines.push(p.text.trim(), '');
    if (notes) for (const n of notesFor(s, p.id)) lines.push(`    [Partner] ${n}`, '');
  }
  return lines.join('\n').trim() + '\n';
}

// ---------------------------------------------------------------- .docx

const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function toDocx(s, { notes = false } = {}) {
  const run = (text, { italic = false, color = null, size = null, font = null } = {}) =>
    `<w:r><w:rPr>${font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>` : ''}${italic ? '<w:i/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
  const para = (inner, { after = 200, indent = 0, shade = null } = {}) =>
    `<w:p><w:pPr><w:spacing w:after="${after}" w:line="360" w:lineRule="auto"/>${indent ? `<w:ind w:left="${indent}"/>` : ''}${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : ''}</w:pPr>${inner}</w:p>`;
  const body = [];
  for (const p of paragraphs(s)) {
    body.push(para(run(p.text.trim(), { font: 'Georgia', size: 24 })));
    if (notes) for (const n of notesFor(s, p.id)) body.push(para(run(`✦ ${n}`, { italic: true, color: '5A4FCF', size: 19 }), { after: 120, indent: 360, shade: 'F2F0FF' }));
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEsc(titleOf(s))}</dc:title><dc:creator>Writing Studio</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`],
    ['word/document.xml', document],
  ];
  return zip(files.map(([name, data]) => [name, Buffer.from(data, 'utf8')]));
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Minimal ZIP writer (stored, no compression) — enough for an OOXML package. */
export function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---------------------------------------------------------------- session report

export function toReport(s) {
  const lib = Object.fromEntries(s.library.map((r) => [r.id, r]));
  const outcomeWord = { accepted: 'Accepted', rejected: 'Rejected', undone: 'Accepted, then undone', pending: 'Left pending', stale: 'Went out of date', blocked: 'Blocked (kept passage)', invalid: 'Could not be placed' };
  let accepted = 0, rejected = 0, asked = 0;
  const turns = s.records.map((rec, i) => {
    asked += 1;
    const items = rec.contributions.map((c) => {
      const con = c.contributionId && s.contributions[c.contributionId];
      let detail = '';
      if (con?.proposalId) {
        const pr = s.proposals[con.proposalId];
        if (pr.status === 'accepted' || pr.status === 'undone') accepted += 1;
        if (pr.status === 'rejected') rejected += 1;
        detail = `<div class="diff">${pr.original ? `<del>${esc(pr.original)}</del> ` : ''}<ins>${esc(pr.applied?.text ?? pr.proposed)}</ins></div><div class="outcome o-${pr.status}">${esc(outcomeWord[pr.status] || pr.status)}${pr.applied?.writerModified ? ' with your changes' : ''}</div>`;
      } else if (con?.type === 'options') {
        detail = `<ul class="opts">${con.options.map((o) => { const pr = o.proposalId && s.proposals[o.proposalId]; if (pr?.status === 'accepted') accepted += 1; return `<li><b>${esc(o.label)}</b> ${esc(o.text)}${pr ? ` <span class="outcome o-${pr.status}">${esc(outcomeWord[pr.status] || pr.status)}</span>` : ''}</li>`; }).join('')}</ul>`;
      }
      const label = { message: 'Said', options: 'Offered variations', proposal: 'Proposed an edit', observation: 'Noted', understanding_update: 'Learned', policy_update: 'Suggested an instruction' }[c.type] || c.type;
      const cites = c.cited.map((id) => `<span class="cite">${esc(lib[id]?.title || id)}${lib[id] ? ` <small>· ${esc(influenceName(lib[id].influence))}</small>` : ''}</span>`).join('');
      return `<li><div class="kind">${label}</div>${con?.text ? `<div class="said">${esc(con.text)}</div>` : ''}${detail}${cites ? `<div class="cites">${cites}</div>` : ''}${c.reason ? `<div class="reason">Why: ${esc(c.reason)}</div>` : ''}</li>`;
    }).join('');
    return `<section class="turn"><div class="turn-head"><span class="n">${i + 1}</span><div><div class="ask">“${esc(rec.request.message)}”</div>${rec.request.selection ? `<div class="on">on “${esc(rec.request.selection.text)}”</div>` : ''}<div class="meta">${esc(new Date(rec.time).toLocaleString())} · ${esc(rec.servedModels.join(', ') || rec.requestedModel)} · ${rec.request.activeRecords.length} practices · ${rec.request.instructions.length} instructions</div></div></div><ul class="contribs">${items || '<li class="muted">No contributions (request failed).</li>'}</ul></section>`;
  }).join('');
  const writing = paragraphs(s).map((p) => `<p>${esc(p.text)}</p>`).join('');
  const instructions = s.instructions.filter((i) => i.active).map((i) => `<li>${esc(i.text)}</li>`).join('') || '<li class="muted">Default collaboration policy</li>';
  const understanding = s.understanding.filter((u) => u.status === 'active').map((u) => `<li><span class="tag ${u.basis}">${u.basis === 'inferred' ? 'guess' : 'you said'}</span> ${esc(u.text)}</li>`).join('') || '<li class="muted">Nothing recorded</li>';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(titleOf(s))} — session report</title><style>
body{font:15px/1.55 -apple-system,Inter,system-ui,sans-serif;color:#1d1b18;background:#fbfaf7;margin:0}
main{max-width:760px;margin:0 auto;padding:48px 28px 80px}
h1{font:600 26px Georgia,serif;margin:0 0 4px}.sub{color:#8a847a;margin-bottom:28px}
h2{font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:#5a4fcf;margin:36px 0 12px}
.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{background:#fff;border:1px solid #ebe7df;border-radius:12px;padding:10px 16px}.stat b{display:block;font-size:22px;color:#5a4fcf}
.writing{background:#fff;border:1px solid #ebe7df;border-radius:14px;padding:22px 28px;font:18px/1.7 Georgia,serif}
.turn{background:#fff;border:1px solid #ebe7df;border-radius:14px;padding:16px 20px;margin:12px 0}
.turn-head{display:flex;gap:12px}.n{width:26px;height:26px;border-radius:50%;background:#f0eeff;color:#5a4fcf;display:grid;place-items:center;font-weight:600;font-size:13px;flex:none}
.ask{font-weight:600}.on{font:italic 14px Georgia,serif;color:#8a847a}.meta{font-size:12px;color:#8a847a}
.contribs{list-style:none;padding:0;margin:12px 0 0 38px;display:grid;gap:12px}.kind{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8a847a;font-weight:600}
.said{margin-top:2px}.diff{font:16px/1.6 Georgia,serif;margin-top:6px}del{color:#a33a3a;background:#fbe9e7}ins{color:#1f7a44;background:#e3f4e9;text-decoration:none}
.outcome{display:inline-block;font-size:12px;border-radius:99px;padding:1px 9px;background:#f1eee8;margin-top:4px}.o-accepted{background:#e3f4e9;color:#1f7a44}.o-rejected{background:#fbe9e7;color:#a33a3a}
.opts{margin:6px 0 0;padding-left:18px}.cites{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap}.cite{font-size:12px;background:#f0eeff;color:#5a4fcf;border-radius:99px;padding:1px 9px}
.reason{font-size:13px;color:#8a847a;margin-top:4px}.tag{font-size:11px;border-radius:99px;padding:1px 7px}.tag.inferred{background:#fff2dc;color:#9a5b00}.tag.stated{background:#e3f4e9;color:#1f7a44}
ul.plain{padding-left:18px}.muted{color:#8a847a}
@media print{body{background:#fff}.turn,.writing,.stat{break-inside:avoid}}
</style></head><body><main>
<h1>${esc(titleOf(s))}</h1><div class="sub">Writing Studio session report · ${esc(new Date().toLocaleString())}</div>
<div class="stats"><div class="stat"><b>${paragraphs(s).length}</b>paragraphs</div><div class="stat"><b>${asked}</b>requests to the Partner</div><div class="stat"><b>${accepted}</b>suggestions accepted</div><div class="stat"><b>${rejected}</b>rejected</div><div class="stat"><b>${s.liveLog?.length || 0}</b>live reads</div></div>
<h2>The writing</h2><div class="writing">${writing || '<p class="muted">Empty</p>'}</div>
<h2>How the Partner was set up</h2><ul class="plain">${instructions}</ul><div class="muted">${s.library.filter((r) => r.active).length} craft practices active.</div>
<h2>What it understood</h2><ul class="plain">${understanding}</ul>
<h2>Every exchange</h2>${turns || '<p class="muted">No requests yet.</p>'}
<p class="muted" style="margin-top:40px">Stated reasons are the Partner’s account at the time, not a trace of its internal reasoning. Citations were checked against the practices actually supplied on each turn.</p>
</main></body></html>`;
}
