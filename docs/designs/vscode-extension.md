# The VS Code extension (#86)

The design of #86, from the grill on the prototype (`feature/vscode-prototype`, commit 50fffcd) and what it found. A
draft on `feature/86`: no issues are opened from it until the maintainer closes a round on it. The terms are in
`GLOSSARY.md`: Extension, Local server, Canonical form.

## Problem Statement

A developer who works on flows with their own clone and git (checkout, edit, commit, push) has only a text editor for
them in VS Code. A flow's YAML is hard to read and to edit by hand; the ids it uses (connections, called flows) say
nothing; a script's `@w/...` import has no types; a rename made in the explorer breaks every flow and script that names
the renamed script, without a word; and to run what they wrote they must open the app on a local server, away from the
editor they work in.

## Solution

The **extension**: the web editor's flow screen inside VS Code, on the developer's own clone. It edits the files
themselves, in the canonical form, and VS Code keeps undo, dirty and save. Everything that needs no server (editing,
validation, the names behind ids, types for scripts, the explorer's commands, renames) works with none running. Run, a
run's results and the Calls list go to the **local server** (#85) running on the same clone; no other server, and no
token.

- A flow opens in the visual editor; any tree file can be opened as text, with diagnostics, completions of ids and the
  name behind an id on hover.
- Problems lists what is invalid in the tree as the developer types.
- A rename in the explorer rewrites what names the renamed file; a rename that would break the environments is not made
  one click.
- Scripts are edited in VS Code's own editor, type checked against `@w/...` with a generated `tsconfig.json` that never
  enters git.
- Nothing is published: the extension is packaged as a `.vsix` from the Flowtinus checkout and installed from it.

## User Stories

1. As a developer, I want a flow file to open in the visual editor, so that I read and edit it as the app shows it.
2. As a developer, I want each visual edit to write the canonical form into the file, so that my diff is what the app
   would write.
3. As a developer, I want undo, redo, dirty and save to be VS Code's, so that a flow behaves like any other file.
4. As a developer, I want opening a flow never to change it, so that a file written by hand stays as it is until I edit
   it.
5. As a developer, I want to reopen a flow as text, and see the canvas follow what I type, so that I can edit either way.
6. As a developer, I want invalid text to show a banner over the last valid canvas, read-only, so that I see what is
   wrong without losing the picture.
7. As a developer, I want a Source Control diff of a flow to open as a text diff, so that I review the change line by
   line.
8. As a developer, I want a command to open the visual editor on a side of a diff, so that I can see a version as a
   canvas when I want to.
9. As a developer, I want Problems to list what is invalid in the tree, with the file and the line, as I type, so that I
   fix it before I commit.
10. As a developer, I want a connection's, a called flow's and a project's name shown behind its id, in the canvas and
    on hover in the text, so that ids mean something.
11. As a developer, I want ids completed as I type in a tree file, so that I never copy a UUID by hand.
12. As a developer, I want names to show with no server running, since they are in the tree, so that I can edit offline.
13. As a developer, I want Run disabled with its reason when the local server is not running, so that I know what to
    start.
14. As a developer, I want Run to save the tree's dirty files first, so that what runs is what I see.
15. As a developer, I want Run refused, with a link to Problems, when the tree is invalid, so that I know why it did not
    run.
16. As a developer, I want Run disabled with its reason when the local server serves another clone, so that I never run
    someone else's files.
17. As a developer, I want Run disabled, with the command to run, when my installed extension and the local server's
    image speak different versions of their contract, so that I update the one that is behind, and only then.
18. As a developer, I want to see a run's result and the Calls list in the editor, so that I test without leaving VS
    Code.
19. As a developer, I want a script that a Script Invoker names to open in VS Code's editor, so that I edit it with my
    usual tools.
20. As a developer, I want a TypeScript component's code inside a flow edited in Monaco, type checked, so that I see its
    errors where I write it.
21. As a developer, I want `@w/...` imports in my scripts type checked and auto-imported, so that I write them like any
    TypeScript.
22. As a developer, I want a relative import in a script refused, with a quick fix to the `@w/...` path, so that it
    never fails only when it runs.
23. As a developer, I want the generated `tsconfig.json` kept out of git without touching `.gitignore`, so that the repo
    carries no editor setting.
24. As a developer, I want the generated `tsconfig.json` kept up to date when a project or a workspace is added or
    renamed, so that the paths stay right.
25. As a developer, I want the generator to refuse when a tracked `tsconfig.json` already exists, so that it never
    overwrites mine.
26. As a CI job or an agent, I want `flowtinus tsconfig && tsc --noEmit` to type check the scripts, so that no extension
    is needed for it.
27. As a developer, I want New workspace, project, flow, folder, connection and script in the explorer, each with a
    fresh id where the format has one, so that I never write an id by hand.
28. As a developer, I want renaming a script or a script folder to rewrite every literal path that names it, in flows
    and in scripts, as one undoable edit, so that nothing breaks.
29. As a developer, I want a warning about each dynamic script path that may point at the renamed location, so that I
    check the ones no tool can rewrite.
30. As a developer, I want renaming a flow to change no other file, since flows are named by id, so that the diff is the
    rename alone.
31. As a developer, I want a project rename to ask before it rewrites every import into the project, so that a large diff
    is never a surprise.
32. As a developer, I want a case-only rename to reach git, on Windows too, so that git and the disk agree.
33. As a developer, I want the extension's Rename to refuse a workspace folder rename, and an explorer rename of one to
    explain what it does to the environments and offer to rename it back, so that I never break every environment by
    accident.
34. As a developer or an agent, I want `flowtinus mv <from> <to>` to rename with the same rewrite, and `--dry-run` to
    list it, so that renames outside VS Code are safe too.
35. As a developer, I want `flowtinus mv` to fix the references of a rename already made (`<from>` gone, `<to>` there),
    and Problems to point at it, so that a rename made by another tool can be repaired.
36. As a developer, I want validation to stay fast on a large tree, so that it keeps up with my typing.
37. As a developer, I want the tree re-read whole after a checkout, a pull or a merge, so that Problems is never stale.
38. As a developer, I want one command to install or update the extension from my Flowtinus checkout, so that I use it on
    any flows repo.
39. As a developer, I want that command to print the `.vsix` path and the install command when `code` is not on PATH, so
    that it never fails in silence.
40. As a Flowtinus contributor, I want `bun run vscode [path]` to open an Extension Development Host on a flows repo, or
    on a generated sample repo, so that I work on the extension from source.
41. As an agent in a flows repo, I want the repo's `AGENTS.md` to point me at the format's public docs, with the lines
    to add shown in the local server README, so that I edit flows correctly.

## Implementation Decisions

### The prototype is reference only

The extension is written from scratch against this spec. **Do not copy code from the `feature/vscode-prototype`
branch**: not `extension.ts`, `fake-api.ts`, `repo.ts`, the simple canvas, `scripts/run.ts`, nor any of its server or CLI
changes. The only things taken from that branch, each named by the ticket that uses it:

- `flowtinus.editor/src/host/host.tsx`, with its related changes in
  `flowtinus.editor/src/pages/flow-editor/flow-actions.tsx` and
  `flowtinus.editor/src/pages/flow-editor/flow-editor-page.tsx` (the host capabilities ticket).
- `flowtinus.vscode-prototype/scripts/build-editor.ts` and `flowtinus.vscode-prototype/src/webview-editor/fetch-shim.ts`
  (the webview ticket).

The list of `/api` paths the canvas asks for is copied below, so no one needs to open the branch for it. The branch is
deleted once #86 is done.

### The package

- A new package `flowtinus.vscode` on main. `flowtinus.editor` never imports `vscode`: everything the extension changes in
  the page goes through the editor's host interface (`src/host`).
- Monaco stays in the webview, for the code inside a flow (the TypeScript component). Its workers are inlined, so type
  checking works across the webview's origins; the bundle grows (about 7 to 15 MB), which costs nothing since nothing is
  published. Project scripts (files under `scripts/`) open in VS Code's own editor, never in Monaco.
- Every rule that is the format's (validation, the canonical form, the rename rewrite, the tsconfig, new files) lives in
  the core and is exposed by the CLI; the extension only applies what the core returns.

### The webview and the three-way call split

The web editor's `FlowEditorPage` runs in a webview, built with the editor's Vite. Its `/api` calls are answered three
ways:

1. **The open flow, from its text document**: its read and its save. A save is an edit of the document (the canonical
   form of the whole file), so undo and dirty are VS Code's.
2. **The rest of the tree, from the extension**: the flow's metadata, projects and their contents, connections, the
   names behind ids. Read from the open documents first, then the disk, through the index.
3. **The local server**: Run, a run's results and its cancel, the last run, the Calls list, pins. Nothing else.

What none of the three answers is a capability the host turns off (Run for real, deploy, triggers, git, download), so the
page never asks for it; links to other app pages become labels.

The paths the prototype's canvas asked for (from its logged list):

| Path                                         | Answered by                                          |
| -------------------------------------------- | ---------------------------------------------------- |
| `GET /health`                                | the extension (as a local host)                      |
| `GET /me`                                    | the extension (the local server's seeded admin)      |
| `GET /w/:ws/flows/:id/draft`                 | the open flow's text document                        |
| `PUT /w/:ws/flows/:id/draft`                 | the open flow's text document                        |
| `GET /w/:ws/flows/:id`                       | the extension (the index)                            |
| `GET /w/:ws/projects/:id`                    | the extension (the index)                            |
| `GET /w/:ws/projects/:id/contents`           | the extension (the index)                            |
| `GET /w/:ws/connections`                     | the extension (the index; no configuration)          |
| `GET /w/:ws/secrets`, `GET /w/:ws/variables` | the local server (they are its own), empty with none |
| `GET /w/:ws/flows/:id/pins`                  | the local server, empty with none                    |
| `POST /w/:ws/flows/:id/runs`                 | the local server (test run)                          |
| `GET /runs/:id`, `POST /runs/:id/cancel`     | the local server                                     |
| `GET /w/:ws/flows/:id/last-run`              | the local server                                     |

The Calls list and the pins' writes were turned off in the prototype; the webview ticket adds their paths, from the
editor's code on main, to the local server's row.

### Opening, the text view and diffs

- A flow file opens in the visual editor by default; "Reopen with text" opens the same document as text. A text edit
  re-renders the canvas; invalid text (conflict markers included) shows the banner and keeps the last valid canvas,
  read-only.
- Opening never writes: a file written by hand (any order, comments) shows as it is and is not dirtied. The first visual
  edit writes the whole file in the canonical form, dropping comments, as the existing warning about comments says.
- A document whose URI is not a `file:` (a Source Control diff side, `git:`) opens as text. The mechanism must not write
  the developer's `.vscode/settings.json` or user settings: if a `file:`-only default association can be had only by
  writing settings, the custom editor checks the scheme instead. A command opens the visual editor, read-only, on a diff
  side.
- `connection`, `project.yaml` and `workspace.yaml` files stay in VS Code's text editor, with the core's diagnostics,
  completions of ids and the name behind an id on hover; so does a flow opened as text. There is no visual editor for
  them.
- Nothing writes into a developer's files except an edit they make, a new file (with its fresh `id`), a rename they make
  and the generated `tsconfig.json` (kept out of git).

### Validation

- One validator, in the core, per file: it returns the file's own issues and its facts (its id, its trigger ids, its
  name, the references it makes). The cross-file checks (duplicate ids, missing references, handle clashes, names that
  collide by case) run over an index of those facts. `validateWorkspaceTree` becomes the loop over the per-file function
  followed by the cross-file checks: one validator, not two.
- The extension keeps the index and validates on change, with a debounce: the changed file, then the cross-file checks.
  The index is rebuilt in full on bulk changes (checkout, pull, merge, many files at once).
- A relative import in a script is refused by the core (a separate fix that lands before #86); the extension shows it in
  Problems with a quick fix to the `@w/...` path (ticket 10).

### Run and the local server

- The local server is the only server. Its address is `http://localhost:5190` by default, changeable in the extension's
  settings. With none answering, Run is disabled with "the local server is not running".
- `/health` also reports the workspaces the local server serves, its HEAD branch and commit, and the contract version.
  The contract version is a number constant in the core, for the contract between the extension and the local server,
  bumped only when that contract changes. Both are built from the core, so both carry it with no build argument (the
  image has no Flowtinus commit to report: `.dockerignore` leaves `.git` out, and a commit would also differ on a
  docs-only change). The extension compares at each Run, not once at startup:
    - the workspaces and HEAD against the clone's: a mismatch disables Run with "the local server is on another clone" (two
      clones on the same commit cannot be told apart, and that is accepted);
    - the contract version against the extension's: only when they differ is Run disabled, with the reason and the command
      to run (`bun run vscode:install`, or rebuild the server's image).
- Run first saves the dirty files that belong to the tree (flows, scripts, connections, `project.yaml`,
  `workspace.yaml`), never other dirty files, then starts a test run. The local server reconciles the disk on Start Run;
  an invalid tree is refused, and the extension shows the refusal with a link to Problems.
- No auth work: the extension sends the local server's seeded admin in `X-User-Id`, as the web editor's mock user does.
  The local server's compose file binds the port to `127.0.0.1` (a separate fix that lands before #86), so that API is
  not reachable from the LAN.

### Scripts and types

- `flowtinus tsconfig`, in the core and exposed by the CLI, writes `tsconfig.json` at the repo root (the `@w/` paths,
  listed project by project since a project's handle is not its folder name) and the runtime's globals in
  `.flowtinus/globals.d.ts`. Both are listed in the exclude file found with `git rev-parse --git-path info/exclude` (in a
  worktree, `.git` is a file), never in `.gitignore`. It refuses when a tracked `tsconfig.json` already exists.
- The extension runs it again when a project or a workspace is added or renamed. CI and agents run
  `flowtinus tsconfig && tsc --noEmit`.
- Auto import writes `@w/...` paths (ticket 10).

### The explorer's commands

- New workspace, project, flow, folder, connection and script, each writing a fresh `id` where the format has one, through
  the same core code as `flowtinus new`. `flowtinus new` has only flow, project and connection today: workspace, script
  and folder are added first.

### Renames

- The rewrite is computed by the core and returned as data (the edits per file, and the warnings). The extension applies
  it from `onWillRenameFiles`, returning a `WorkspaceEdit`, so the rename and its rewrite are one undoable edit. The CLI
  applies the same data.
- `git mv` only for a case-only rename (git misses it on Windows), not for every rename.
- A script or a script folder: every literal path that names it, in flows (a Script Invoker's function path) and in
  scripts (`@w/...` imports), is rewritten. A dynamic path (an expression, like
  `'@w/acme/billing/scripts/pricing/' + $country + '#total'`) is never rewritten; the rename warns about each one with a
  string literal where the literal and the old location are prefixes of one another.
- A flow: nothing else changes (flows are named by id).
- A project: its handle changes with its name, so every import path into it is rewritten; the rename asks first, since
  the diff is large.
- A workspace folder: never rewritten. A workspace has no `id`, and its handle is its folder's name, which never changes:
  an environment server reads only `<its handle>/`, so after the rename it finds no `workspace.yaml`, refuses that commit
  and every one after it, and stays on the last commit it applied, until the folder has its old name back. So:
    - the extension's Rename command and `flowtinus mv` refuse it;
    - an explorer rename (F2, drag) cannot be vetoed (`onWillRenameFiles` only takes an edit), so the extension shows a
      modal saying "Every environment this is promoted to will refuse this commit and every one after it (its workspace has
      no workspace.yaml) until the folder has its old name back.", and offers to rename it back.
      The broken imports left behind keep the tree invalid as well.
- `flowtinus mv <from> <to>` does the same rename and rewrite; `--dry-run` lists what it would rewrite. When `<from>` is
  gone and `<to>` exists (a rename made outside VS Code), it only rewrites the references. A rename made outside VS Code is
  not rewritten by the extension: it shows in Problems, which points at `flowtinus mv`.

### Agents

- The extension writes no `AGENTS.md`, and there is no new command for agents. The local server README shows the short
  `AGENTS.md` lines a flows repo can add, pointing at `llms.txt` and `docs/flow-format.md` on GitHub (its section on the
  flow file as it is in a repository).

### Installing and the dev loop

- `bun run vscode:install` builds the extension, packages a `.vsix` with `@vscode/vsce` (never published: a publisher
  name in `package.json` is all it needs, no account) and runs `code --install-extension <file> --force`. With no `code`
  on PATH it prints the `.vsix` path and the install command. After a pull of Flowtinus, the same command updates it.
- The extension carries the core's contract version, compared with the local server's at each Run (see Run).
- `bun run vscode [path]` builds the extension in watch mode and opens an Extension Development Host on the flows repo
  at `path`, or with none on a sample repo generated with `flowtinus new` into a scratch folder.

## Tickets

In this order; the host capabilities and `/health` do not depend on the core pieces and go in parallel with them.

1. The per-file validator, and `validateWorkspaceTree` as its loop plus the cross-file checks (core).
2. The index of the tree's facts and incremental validation on it, rebuilt in full on bulk changes (core).
3. The rename rewrite as data, and `flowtinus mv` with `--dry-run` (core, CLI).
4. `flowtinus tsconfig` (core, CLI).
5. `flowtinus new` for workspace, script and folder (core, CLI).
6. The host capabilities in `flowtinus.editor/src/host` (editor). In parallel.
7. The contract version constant in the core, and `/health` reporting it with the workspaces and the HEAD branch and
   commit (core, server). In parallel.
8. The extension: the package, the webview and the three-way call split, the text views, diagnostics, completions and
   hovers, and `bun run vscode [path]` with the sample repo. The new package also gets its own `package.json` COPY line in
   the server's Dockerfile, before `bun install --frozen-lockfile` (or the image's install fails against the lock file),
   and its entry in the root `typecheck` script. After 2, 5 and 6.
9. The extension: Run (save the tree's dirty files, the clone and version checks, the run's result, Calls). After 7 and 8.
10. The extension: the explorer's commands, running `flowtinus tsconfig` on project and workspace changes, auto import
    writing `@w/...` paths, and the quick fix from a relative import to its `@w/...` path. After 4, 5 and 8 (and the
    relative-import fix in the core).
11. The extension: renames, the extension's Rename command and the workspace-rename modal. After 3 and 8.
12. `bun run vscode:install`: packaging the `.vsix` and installing it, and the `AGENTS.md` lines in the local server
    README. After 9. It confirms that `vsce` packages cleanly from the bun workspace (the extension is bundled, so no
    dependency should need resolving).

**Every extension ticket (8 to 12) repeats the section "The prototype is reference only"**, and names the files it takes
from the branch, since each is implemented in a fresh context that reads only this spec and its ticket.

## Testing Decisions

- A good test checks behavior through a public entry: the core's functions and the CLI's commands, never their insides.
- Core: the per-file validator and the cross-file checks (with `validateWorkspaceTree` giving the same issues as before),
  the incremental index against a full validation, the rename rewrite (literal paths, the dynamic-path warning rule, a
  project rename, the refused workspace rename), the tsconfig generation. Prior art: `flowtinus.core/tests/repo/`.
- CLI: `mv` (with `--dry-run`, the rename already made, the refusal), `tsconfig` (the exclude file in a worktree, the
  refusal over a tracked file), the new kinds of `new`. Prior art: `flowtinus.cli/tests/`.
- Server: `/health` reporting the clone and the contract version, in `flowtinus.server/tests/integration/local-server-api.test.ts`.
- The extension and the webview have no unit tests: they are checked in a running VS Code, as the editor is.

## Out of Scope

- Publishing (Marketplace, Open VSX) and a publisher account.
- A remote server, a personal access token, and auth on the editor's routes.
- Separate issues, opened once this spec is closed: refuse relative imports in the core (before #86); bind the local
  server's port to `127.0.0.1` (before #86); an `id` in `workspace.yaml`, which would let a workspace be renamed; `@w/`
  types in the webview's Monaco; incremental whole-tree validation in the reconcile and the CLI (after #86).
- A visual editor for connections, projects and workspaces.

## Further Notes

- A web user on a work branch sees a push made from VS Code only after updating their branch: plain git, by design.
- The prototype's findings are in the comments of #86.
