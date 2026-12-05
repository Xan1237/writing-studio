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

Open http://127.0.0.1:4321.

## Working with the Partner

| Primitive | How it works on the page |
| -- | -- |
| **Selection** | Select any words and a ✦ Ask prompt appears next to them (or press ⌘K / Ctrl-K). The selection stays highlighted while the Partner works on it. |
| **Conversation** | The exchange appears as a thread right under the passage it concerns. Reply in place, and the reply keeps the same target. Fold a thread with –. With nothing selected, ⌘K or the bar at the bottom talks about the whole piece. |
| **Alternatives** | Different readings, directions or wordings appear side by side. *Try it on the page* turns one into a proposal on that passage. Your original is untouched until you choose. |
| **Annotations** | The Partner highlights the exact words it is pointing at. If you change those words, the note is marked as no longer matching the text. It never points at the wrong text. |
| **Proposed edits** | These appear as track changes in place (struck-through and inserted text). New material the Partner drafts appears as a draft paragraph where it would go. You can Accept, Edit, then accept, or Reject, and Undo from the toast. |
| **Inspector** | **My Partner** (top right) has understanding, instructions, the practice library, references and full contribution records. **Why?** on any contribution shows the reason given, the practices cited and what happened. |

Click 🔓 in the left margin to **keep** a passage. The Partner's edits to it are then blocked.

Options (environment variables):

| Variable | Default | Meaning |
| -- | -- | -- |
| `PORT` | `4321` | Port |
| `STUDIO_MODEL` | CLI default | Model passed to `claude --model` (e.g. `opus`, `sonnet`) |
| `STUDIO_EFFORT` | CLI default | `claude --effort` level: `low` · `medium` · `high` · `xhigh` · `max` |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code binary |
| `STUDIO_DATA` | `data/session.json` | Where the single session is saved |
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
