# Writing Studio — Shreni Demo 01

A shared writing instrument with an intelligence inside it. There is no chat sidebar: the
Partner works on the page with you. Built to the Linear spec *Shreni — Writing Studio · Demo 01*
(docs 00–06).

The Partner runs through your local **Claude Code CLI** (`claude -p`), using your existing
Claude login. No API key and no npm dependencies.

## Run

Requirements: Node 20+ and Claude Code installed and logged in (`claude` on your PATH).

```bash
npm start
```

Open http://127.0.0.1:4321. A demo of a real session (variations, inline edits and downloads) is in [`demo.mp4`](demo.mp4).

## Live reading

The Partner reads along as you write. Nothing has to be asked or pasted.

- **Underlines on your words.** About 1–2 seconds after you finish a sentence, even while you keep
  typing, the Partner may underline up to two phrases. Wavy means a question, an assumption or something
  unclear; dotted green means worth more; dashed means craft. Hover over one for the remark and the practice
  behind it, then *Talk about this* or *Dismiss*. If you change those words, the mark goes with them.
- **A live map of your argument in the margin.** Beside each paragraph: what it claims, in your
  words, what it rests on (hover to see it) and the one thing still open.
- **Answer it on the page.** Click a margin question to get a new line right below, and write your
  answer into the essay. The paragraph that asked is re-read, and the question ticks itself off (✓).
- **Live reading** in the top bar turns it on and off.

How it stays fast: two `claude` processes stay running (stream-json in and out, warmed at startup and
re-warmed when your instructions or practices change). Only the paragraph you changed is re-read. The
reply streams, so an underline appears as soon as the Partner has written its span, and a read is still
used after you've typed on. The live layer uses `sonnet` at `low` effort by default (measured at about
2.3–2.5s for a whole read, with the first mark much sooner). ⌘K requests still use the main model.
Live marks are annotations only: they never change the draft.

## Downloads

**Download ▾** in the top bar:

- **Word (.docx)**, **Markdown** or **plain text**, optionally with the Partner's notes and open questions
  (shaded callouts in Word, quotes in Markdown).
- **Print / Save as PDF**: clean pages with just the writing (or with the notes).
- **Session report** (HTML): your writing, how the Partner was set up, what it understood, and every exchange.
  For each one it shows what was suggested, the practices cited, and whether you accepted, rejected or edited it.
- **Copy text**.

![Variations previewed in place](screenshot-variations.png)

## My Partner

Open **My Partner** (top right) to see and change how the Partner helps. The writing stays visible
beside the panel. When you change a setting, the paragraph you were working on is re-read at once,
so you can see the difference.

- **How it helps:** four dials (Challenge, Initiative, Teaching, Live marks). Each shows the exact
  plain-language instruction it sends. Your own instructions are cards with on/off switches and
  click-to-edit text. One-click suggestions. Partner-suggested instructions can be approved inline.
- **What it knows:** what the Partner believes about you and the piece, with guesses marked.
  Click to correct it, or × to forget it.
- **Craft:** influences (Paul Graham, Pullum, Pattison, …) with every practice behind them.
  Search, switch practices on or off (one at a time or a whole influence), or *Adapt* one in your own words.
  The source link stays attached.
- **References:** sources for the piece. Material, Guidance or Both decides whether a source can
  change how the Partner behaves.
- **Activity:** a timeline of requests. Each shows what changed since the last one (+/− practices
  and instructions), what the Partner did and cited, what happened to your writing, and the exact request.

![My Partner](screenshot-partner.png)

## Working with the Partner

| Primitive | How it works on the page |
| -- | -- |
| **Selection** | Select any words and a ✦ Ask prompt appears next to them (or press ⌘K / Ctrl-K). The selection stays highlighted while the Partner works on it. |
| **Conversation** | The exchange appears as a thread right under the passage it concerns. Reply in place, and the reply keeps the same target. Fold a thread with –. With nothing selected, ⌘K or the bar at the bottom talks about the whole piece. |
| **Variations** | Different versions appear side by side, with the words each one changes highlighted. **Hover over a card, or use ← →, to preview it in your paragraph** with the changes tracked. Move away and your original is back. **Use this** applies it (with Undo), **Edit** lets you adjust it before using it, and **More variations**: *Shorter · Bolder · Plainer · Closer to my voice · A different angle* (or say how) brings a fresh set for the same line. |
| **Annotations** | The Partner highlights the exact words it is pointing at. If you change those words, the note is marked as no longer matching the text. It never points at the wrong text. |
| **Proposed edits** | Tracked changes in your text that mark only the words that change; a heavy rewrite shows as the old text, then the new. Drafted material appears as a draft paragraph where it would go. Accept, Edit, then accept, or Reject; Undo from the toast. With suggestions waiting, a **review bar** steps through them (↑ ↓) with Accept, Reject, **Accept all** and **Reject all**, and ⌘↵ accepts the current one. |
| **Inspector** | **My Partner** (top right); see below. **Why?** on any contribution shows the reason given, the practices cited and what happened. |

Click 🔓 in the left margin to **keep** a passage. The Partner's edits to it are then blocked.

Options (environment variables):

| Variable | Default | Meaning |
| -- | -- | -- |
| `PORT` | `4321` | Port |
| `STUDIO_MODEL` | CLI default | Model passed to `claude --model` (e.g. `opus`, `sonnet`) |
| `STUDIO_EFFORT` | CLI default | `claude --effort` level: `low` · `medium` · `high` · `xhigh` · `max` |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code binary |
| `STUDIO_DATA` | `data/session.json` | Where the single session is saved |
| `STUDIO_LIVE_MODEL` | `sonnet` | Model for live reading (`haiku` is slightly faster, but noticed less in testing) |
| `STUDIO_LIVE_EFFORT` | `low` | Effort for live reading |
| `STUDIO_LIVE` | on | `0` turns live reading off |
| `STUDIO_MOCK` | unset | `1` = canned development replies, clearly labelled MOCK (not a demo) |

Tests (edit guarantees, threads, steerability wiring, provenance): `npm test`

## How the Partner call works

Each turn snapshots the document, selection, conversation, understanding, instructions,
active practices and references. It then runs:

```
claude -p --output-format json --json-schema <response contract> --system-prompt <harness>
       --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence
```

The call runs from an empty temp directory, so no project `CLAUDE.md`, tools or MCP servers
are involved. The harness owns the whole context. The CLI validates the reply against the
JSON schema. The app then validates it again: targets, protection, and citations checked
against the practices that were supplied. The model that served the reply comes from the
CLI's `modelUsage` and is stored on the record.

## What's where

| Spec | Implementation |
| -- | -- |
| 02 Harness: policy, understanding, instructions | `src/harness.js` (`POLICY`, `buildSystemPrompt`), `src/state.js` |
| 03 Library: 14 writing patterns, 12 intellectual practices, 9 structures | `src/library.js` |
| 04 Workspace: six primitives on the page, My Partner inspector | `public/` |
| 05 Contract: `message` · `options` · `proposal` · `observation` · `understanding_update` · `policy_update` | `RESPONSE_SCHEMA`, `validateContribution` in `src/harness.js` |
| 05 Edit and authority guarantees | `src/state.js` (`acceptProposal`, `undoProposal`, `syncDocument`) |
| 05 Provenance: supplied / invoked / observed | `records[]` in state; *Contribution records* tab |
| 06 Acceptance checks | `test/guarantees.test.js` (+ the live demo itself) |

### Guarantees enforced in code, not in the prompt
- Proposals never apply themselves. Accepting re-checks the passage id, its version, that the
  original text occurs exactly once, and the Keep flag.
- Missing, stale, ambiguous or protected targets are rejected with a visible reason. A
  replacement is never turned into an append. An insertion needs an explicit anchor.
- Accept is idempotent: a retry or double-click does not apply a second edit. Undo restores
  the prior text, and refuses if you have edited the passage since, so it never discards your words.
- Editing a passage while a proposal on it is pending marks that proposal stale.
- A failed call or malformed reply leaves the draft intact and is recorded.
- Instruction, understanding and practice changes apply to the next request. Partner-suggested
  instructions stay inactive until you approve them. Earlier records keep the settings they used.
- Citations to practices that were not supplied on that turn are suppressed and logged.

## Demo script (doc 06)
1. Paste or write an unfinished nonfiction idea. Select a sentence and press ⌘K → *What does this
   depend on?* A thread appears under it with a question. Any annotations highlight the words
   they point at, and the text is unchanged.
2. Select a passage → *Say it more precisely*. Use *Try it on the page* on an alternative, then
   Reject it, Accept one and Undo it. Unrelated passages stay unchanged.
3. Ask for *Draft something to react to* in the bottom bar. The draft appears on the page, and nothing
   changes until you accept it.
4. Keep a passage (🔓 in the margin), then ask for a revision of it. The proposal is blocked.
5. Open **Why?** on a contribution, then **My Partner → Records** for supplied / invoked / observed.
6. In **My Partner**, add *Ask me for a counterexample when I overgeneralise*, or switch a practice
   on or off. Return to the same paragraph. The next record shows "Changed since previous request".

Out of scope for Demo 01 (per spec): long-term memory, multiple documents, persistent branching,
automated URL/book ingestion, sharing and publishing.
