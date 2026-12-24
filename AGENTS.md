# AGENTS.md

Instructions for AI coding agents working in this repository (Claude Code, Codex, Cursor and others).

## Agent skills

The repo carries [Matt Pocock's skills](https://github.com/mattpocock/skills) (MIT) as files: `.agents/skills/` (Codex, Cursor and other agents) and `.claude/skills/` (Claude Code), both from `skills-lock.json`. To update them, run `npx skills@latest update -p`; to restore them from the lock file, `npx skills@latest experimental_install`. Agents without skill support can read any `SKILL.md` there and follow it.

### Issue tracker

Issues are tracked in this repo's GitHub Issues, through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Transactions and locks

Before writing or changing a `db.transaction` or a row lock in `flowtinus.server`, read `docs/agents/transactions.md`: what it says fails only under concurrency, where most tests do not look.

## Running the app

`bun run dev:isolated` starts the api, the supervisor and the editor over a throwaway database on free ports, and prints their addresses and the users to sign in with after `READY`. Use it for every check in the running app, in the background, and stop it at the end: `bun run dev` and its ports are the maintainer's. Settings go as arguments: `bun run dev:isolated PASSWORD_SIGN_IN=false OIDC_PROVIDERS='[...]'`.

## Branches

`main` takes changes only through a pull request (a GitHub ruleset: no direct push, force push or deletion). Work on a branch and open a PR to `main`.

Branches are named by issue id only: `feature/<id>` for a spec or a standalone issue, cut from `main`; `fix/<id>` for a bug issue, cut from `main`; and `subtask/<id>` for a spec's ticket, cut from its spec's `feature/<id>`. Switch to the ticket's `subtask/<id>` before committing it.

An agent leaves its change uncommitted on its branch: it commits, pushes or opens a PR only when the maintainer says so for that change, whatever a skill's steps say (`/implement` commits). The maintainer reviews the change before it is committed. This holds for every branch, fixes to an open PR included, and above all for changes to the engine (`flowtinus.core`).

Commit messages and PR bodies carry the maintainer as the only author: no co-author trailer or "generated with" line for any AI tool (Claude, Cursor, Gemini, GPT or another), whatever the tool's own default.

## Tests

`bun run test` at the root runs every package's tests except the server's `tests/containers` (Testcontainers and supervisor processes, which need Docker). `bun run test:all` adds them. CI runs the full suite on pull requests targeting `main` or `feature/**`. A new test that starts a container or a separate process goes in `flowtinus.server/tests/containers`.

The editor's only unit tests are the arrange ones (`flowtinus.editor/tests/arrange.test.ts`): don't add new editor unit tests; check an editor change in the running app.
