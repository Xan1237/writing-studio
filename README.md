# Writing Studio — Shreni Demo 01

A local writing canvas with a live Partner that you can inspect and steer. Built to the
Linear spec *Shreni — Writing Studio · Demo 01* (docs 00–06).

The Partner runs through your local **Claude Code CLI** (`claude -p`), using your existing
Claude login. No API key and no npm dependencies.

## Run

Requirements: Node 20+ and Claude Code installed and logged in (`claude` on your PATH).

```bash
npm start
```

Open http://127.0.0.1:4321.

Options (environment variables):

| Variable | Default | Meaning |
| -- | -- | -- |
| `PORT` | `4321` | Port |
| `STUDIO_MODEL` | CLI default | Model passed to `claude --model` (e.g. `opus`, `sonnet`) |
| `STUDIO_EFFORT` | CLI default | `claude --effort` level: `low` · `medium` · `high` · `xhigh` · `max` |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code binary |
| `STUDIO_DATA` | `data/session.json` | Where the single session is saved |
| `STUDIO_MOCK` | unset | `1` = canned development replies, clearly labelled MOCK (not a demo) |

Tests (edit guarantees, steerability wiring, provenance): `npm test`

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
| 04 Workspace: canvas, Partner, My Partner inspector | `public/` |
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
1. Paste or write an unfinished nonfiction idea. Select a sentence and ask *What does this
   depend on?* The reply is a question or observation, and the text is unchanged.
2. Ask *Try a more precise expression*. Reject one proposal, then accept one (or *Edit* it
   first). Use Undo. Unrelated passages stay unchanged.
3. *Keep* a passage and ask for a revision of it: the proposal is blocked.
4. Open **Why?** on a contribution: the stated reason, the cited practices with sources, and what happened.
5. In **My Partner**, add *Ask me for a counterexample when I overgeneralise*, or switch a
   practice on or off. Return to the same paragraph. In *Contribution records*, the new turn
   shows "Changed since previous request", and the full request text contains the change.

Out of scope for Demo 01 (per spec): long-term memory, multiple documents, persistent branching,
automated URL/book ingestion, sharing and publishing.
