# Flowtinus

Visual data flows: an engine that runs them, a server that schedules them and an editor that draws them. This glossary covers the vocabulary of the performance benchmarks (`flowtinus.perf`) and how their history is kept and read, loops, flow calls, how an agent reads a run, git sync, who uses a server, and how code imports scripts.

## Language

### Benchmark history

**Result line**:
One scenario measured once on one machine, with its runs, rulers and the commit it measured. The unit the report lists as an "execution".
_Avoid_: Execution, record, entry

**Measurement**:
The result lines of one `git perf-push`: every scenario, for the same commit, on the same machine.
_Avoid_: Benchmark run, session

**Machine**:
The host (by hostname) that produced result lines; each has its own history.
_Avoid_: Host, runner, node

**Results branch**:
The orphan branch `perf-results`, the shared history of every machine's measurements. Local runs of `bun run perf` are not part of it.
_Avoid_: Results repo, perf branch

### Loops

**Loop**:
A component that holds other components (its loop region) and runs them again and again, one iteration after another. Each envelope that enters it runs a loop of its own. What reaches its iteration end, in every iteration, goes out of it.
_Avoid_: For, while, repeat

**Iteration start**:
A Loop's inner port where each iteration begins, with the loop state.
_Avoid_: Loop start, inner Start

**Iteration end**:
A Loop's inner port where the paths of an iteration finish; what reaches it goes out of the Loop.
_Avoid_: End loop, inner End, loop end

**Loop region**:
The components inside a Loop. Closed: none of them is linked to a component outside it.
_Avoid_: Loop body, block, scope

**Iteration**:
One pass through a loop region, which ends when all its components have finished.
_Avoid_: Pass, round, cycle

**Continue with**:
A component inside a loop region: the envelope that reaches it is the loop state of the next iteration. It does not cut the iteration short.
_Avoid_: Continue, loop back

**Next**:
A component inside a loop region: an envelope that reaches it ends the iteration right away (what is still running in it stops, without failing) and the next iteration starts with the loop state as it is. The `continue` of a `for`.
_Avoid_: Skip, Continue

**Break**:
A component inside a loop region: the envelope that reaches it ends the loop; it does not go out of the Loop. It wins over a Continue with or a Next reached in the same iteration.
_Avoid_: Exit, stop

**Stop condition**:
A Loop's expression on the loop state and the loop index, checked before each iteration (or before each but the first, when the Loop checks after the iteration, as a do-while): true ends the loop.
_Avoid_: While, exit condition, until

**Loop index**:
The number of the current iteration, 0 in the first: `$_loopIndex`, in the components of a loop region and in the stop condition. Each Loop has its own: a component sees the one of the Loop whose region holds it.
_Avoid_: Counter, iteration number, i

**Loop state**:
The envelope an iteration starts with: the one that entered the Loop, then the one that reached Continue with in the previous iteration; when none did, it stays as it was.
_Avoid_: Accumulator, page, checkpoint

### Flow calls

**Wait**:
A Flow Invoker's call that runs the other flow inside the caller's run, its End's envelopes coming back to the caller. It stops when the caller stops.
_Avoid_: Inline call, inline child

**Fire and forget**:
A Flow Invoker's call that sends its envelopes on at once and starts runs of their own with batches of them. Those runs outlive the caller (stopped one by one or with Stop below); a batch not yet started when the caller ends early (Stop, timeout, a failure, or a Next ending its iteration) is dropped.
_Avoid_: Async call, background run

### Runs through the MCP

**Run status**:
How a run ended: `completed` (nothing to look at), `with-warnings` (a component's own warning or error line, a diverted envelope, or no envelope at the End), `with-errors` (an envelope in error let through), `failed` (it stopped). Only `completed` is a successful run.
_Avoid_: Success, OK

**Clean run**:
A run that ended `completed` with no envelope in error in any component or call it waited for: none let through (`onError: continue`), none diverted (`onError: divert`); every call it waited for ended `completed` too.
_Avoid_: Successful run, green run (a run `with-warnings` is not clean)

**Run result**:
The brief outcome of a run, what an agent gets for a clean run: its status, the envelopes that reached its End (a few, and how many), what it wrote outside and the warnings and errors the user's components wrote.
_Avoid_: Run output (only the End's envelopes), run record (the engine's full record)

**Run summary**:
The detail of a run per component: envelopes in and out per port, errors, writes, a Flow Invoker's calls and a few envelopes. What an agent gets for a run that is not clean, or when it asks for it.
_Avoid_: Run result, run record (the summary is shrunk from it)

### Git sync

**Environment**:
One server's place in the topology, with the branch it deploys from and the environments it promotes to.
_Avoid_: Stage, instance (the server itself), target (except as the end of a promotion)

**Topology**:
The environments of a repository and how flows are promoted between them, kept on a branch of its own outside the pipeline.
_Avoid_: Pipeline config, environments file

**Environment's branch**:
The branch an environment deploys from. With git on, what is on its tip is what that environment should run.
_Avoid_: Deploy branch, main, release branch

**Reconcile**:
Applying the tree at the tip of the environment's branch to the server, whole or not at all. It is what deploys, with git on.
_Avoid_: Sync, import, pull

**Refused commit**:
A commit on the environment's branch whose tree is not valid: the reconcile leaves the server on the last commit it applied, and shows why.
_Avoid_: Failed deploy, broken commit

**Git ahead**:
The state of an environment whose branch has a commit the server has not applied: refused, or not reconciled yet.
_Avoid_: Out of sync, drift, behind

**Trigger**:
A schedule or a webhook of a flow: what makes its deployed version run by itself. With git on, what a trigger is lives in the flow's file; whether it runs, and an environment's own values for it, live in that environment.
_Avoid_: Job, hook (the git provider's webhook is not a trigger)

**Arrived disabled**:
The state of a trigger the reconcile created or brought back: it is in the environment but does not run until someone there turns it on, in every environment, the one where it was written included.
_Avoid_: Pending, inactive, new

**Environment override**:
An environment's own value for a field of a schedule (its cron, time zone, a parameter or the input), used there over git's value and never written back to git.
_Avoid_: Local setting, environment config

**Canonical form**:
The one way every writer (the app, the CLI's `fmt`, the extension) writes a file of the repo format: its keys and nodes in a fixed order, no comments. Reading accepts any order.
_Avoid_: Stable order, normalized form

**Working copy**:
The uncommitted changes of one branch on one server: changed files in the repo format, each with the blob it was based on and its last editor. With git on, a flow's draft is its file in the working copy of the branch open.
_Avoid_: Draft (with git on), stash, local changes

**Work branch**:
Any branch that is not an environment's branch and not one of the app's own (`promote/`, `repair/`, `backport/`, `hotfix/`): a user's branch or a shared one.
_Avoid_: Feature branch, dev branch

**User branch**:
A work branch named `users/<user handle>/…`, where only that user writes from the app.
_Avoid_: Personal branch, private branch

**User handle**:
The name a user goes by in their user branches: made from their email when the user is created, in lowercase letters, digits and underscores. It follows a correction of the email while the user is only invited, and never changes once they have signed in.
_Avoid_: Handle (alone, it is a workspace's or a project's), username

**Pending merge**:
An Update that met conflicts: the conflicted files marked in the working copy and the second parent kept, until it is committed whole or aborted.
_Avoid_: Merge in progress, unfinished update

**Promotion**:
A pull request that carries everything committed on an environment's branch up to one of its first-parent commits into an environment it promotes to, opened by the source's server. Never squashed or rebased.
_Avoid_: Deploy, release, sync (between environments)

**Promotion branch**:
The branch `promote/<source>-<sha>` a promotion is opened from: it points at the chosen commit, so the pull request stays what was chosen.
_Avoid_: Release branch

**Pre-flight**:
The checks shown before a promotion is opened, and run again when it is: those that block it and those that only warn.
_Avoid_: Dry run, preview

**Ahead of its source**:
The state of an environment whose branch, merged into its source's branch, would change the source's tree. While it lasts, the promotion from that source into it is blocked; a backport ends it.
_Avoid_: Git ahead (the server behind its own branch), diverged

**Broken lineage**:
The state of a promotion whose content reached the target but whose commit did not (a squash or a rebase on the provider). While it lasts, promotions along that edge are blocked.
_Avoid_: Diverged history, bad merge

**Repair**:
The pull request that ends a broken lineage: a merge of the promoted commit into the target that keeps the target's tree, from `repair/<target>-<sha>`. It changes no file and deploys nothing.
_Avoid_: Fix, re-promotion

**Hotfix**:
A pull request into a `protected` environment from `hotfix/<name>`, cut from its branch: the one change such an environment takes besides promotions. It leaves the environment ahead of its source unless the source already has the content.
_Avoid_: Patch, emergency fix, quick fix

**Backport**:
The pull request that brings an environment ahead of its source into that source, one hop at a time, always a merge, from `backport/<environment>-<sha>` opened on the source's server. Once merged, the source may be ahead of its own source in turn, up to the root.
_Avoid_: Cherry-pick, reverse promotion, downstream merge

**Pull request**:
A request, on the git provider, to merge one branch into an environment's branch, reviewed and merged there. The app opens one for a work branch, a hotfix, a promotion, a backport and a repair.
_Avoid_: Merge request (except when quoting GitLab's screens), MR, PR

**Provider adapter**:
What the app does through the git provider's API that plain git cannot: opening a pull request, reading its state, the project's merge settings and the branches' protection. Optional: it turns on when the provider is known and the token can use its API; without it the app pushes the branch and links to the provider's page, and git alone tells the state.
_Avoid_: Integration, connector (a connection is something else in the app), plugin

**Local server**:
A Flowtinus in Docker on a developer's own clone: it reads the working tree on disk, committed or not, and git stays the developer's. Its connections' credentials, its secrets and its variables are its own, never anyone else's.
_Avoid_: Local mode, dev server, DEV (an environment)

**Extension**:
The VS Code extension: the editor's screen on a developer's own clone, writing the canonical form into the files, with what needs a server (Run, a run's results) going to the local server.
_Avoid_: Plugin, VS Code editor

**Revision**:
What a save of a flow or a script says it was based on, so that a change made since is noticed. On a local server it is the file's text as read (the same text, the same revision), so a change on disk counts whoever made it; elsewhere it counts the saves.
_Avoid_: Version, etag

### Identity

**User**:
A person on one server, known there by an id of the server's own whatever way they sign in. The same person on two servers is two users, with nothing shared between their permissions.
_Avoid_: Account, member (a user's place in a workspace), profile

**Profile**:
What a user shows to others: their name, photo, email and handle. It is Flowtinus's own: the user changes the name and the photo, and an identity provider at most fills in the first values.
_Avoid_: Account, user (that is the person)

**External identity**:
Who an identity provider says a person is, linked to one user of the server at most. The same external identity may be linked to a user on each of several servers.
_Avoid_: Account, social login, provider user

**Linking**:
Making an external identity one of the ways a user signs in: by hand from the profile, by an invitation or an access recovery, or by email where the server allows it for that identity provider. Unlinking takes it away.
_Avoid_: Connecting (that is for connections), merging, associating

**Provisioning**:
Making a user, with no workspace and no privilege, for someone the server does not know who signs in through an identity provider. Each provider allows it or not.
_Avoid_: Sign-up, registration, invitation (a server admin makes that one)

**Sign-in method**:
One way a server lets people prove who they are: a password, or one identity provider. A server has one or more, and a user may use several.
_Avoid_: Provider (alone), login type, strategy

**Email at the provider**:
The email an invited person has at one identity provider, filled in by a server admin when it is not the invitation's. It only decides whether that provider proves the invitation is theirs: the user's own email does not change.
_Avoid_: Alternative email, provider login

**Identity provider**:
An outside system that says who a person is, such as a company's Keycloak. It proves the identity and nothing else: the user, their profile, their permissions and their session are the server's.
_Avoid_: Provider adapter (that is git's), auth provider, SSO (alone)

**Session**:
A user signed in to the editor in one browser. It is Flowtinus's own, whatever way the user signed in, and can be ended at any moment.
_Avoid_: Login, token (a personal access token is an agent's)

**Reauthentication**:
Proving again who one is, inside a session, before a sensitive action: one is asked for when the last proof is more than 10 minutes old. Using the session is not a proof, and a reauthentication opens no new session.
_Avoid_: Sign-in (that opens a session), re-login, sudo mode

**Invitation**:
A one-time link a server admin makes and sends to a person, who becomes a user of the server by using it. A new one voids the one before.
_Avoid_: Sign-up, registration, setup code (that makes the first server admin)

**Invited user**:
A user made by a server admin who has not signed in yet. They may already be a member of workspaces, but do not count as an active admin of anything.
_Avoid_: Pending user, guest

**Deactivated user**:
A user who can no longer enter, with their authorship and their places in workspaces kept. What they set up (schedules, webhooks, deployments) goes on: it is the workspace's.
_Avoid_: Deleted user, blocked user, disabled user

**Earlier email**:
An email a user had before a server admin changed it. It stays theirs, and only gives git commits their author: nobody signs in, is found or is added to a workspace by it.
_Avoid_: Alias, secondary email, old email

**Access recovery**:
A one-time link a server admin makes for a user who cannot sign in, to set a password or link an external identity, whichever the server allows.
_Avoid_: Password reset (a server may have no passwords)

**Emergency recovery**:
What someone with access to the server itself starts when no server admin can sign in: a short, restricted session that can only recover a user's access or name a server admin.
_Avoid_: Break-glass, root login, access recovery (a server admin does that one)

**Emergency link**:
The one-time link a command on the server itself makes for one user, and that opens an emergency session. A server has one at a time.
_Avoid_: Recovery link (a server admin makes that one), setup code

**Emergency session**:
What an emergency link opens in one browser, for an hour at most: it recovers that user's access and makes them a server admin, each when asked, and reaches nothing else. It is not a session of the user, and never becomes one.
_Avoid_: Admin session, temporary session, session (alone)

**Server admin**:
A user who manages the server's users and creates its workspaces. It gives no access to a workspace's content: for that they add themselves to the workspace as an admin, which is recorded.
_Avoid_: Superuser, root, environment admin, admin (alone, it is a workspace's)

**Setup code**:
A one-time code made by a command on the server itself, with which the first server admin is created. None is made once the server has had a server admin.
_Avoid_: Setup token, setup link, invitation

**Identity event**:
The record that someone signed in or out, or that what someone may do changed: who did it, to whom, when, from where and whether it succeeded. Server admins read them in the audit, and nobody changes one.
_Avoid_: Log, audit log entry

### Scripts

**Handle**:
The name a workspace or a project goes by in an import path: lowercase letters, digits and hyphens, unique in its scope. A workspace's is chosen when it is created and never changes; a project's is made from its name and changes with it.
_Avoid_: Slug, key

**Import path**:
How code names a script of any project in its workspace: `@w/<workspace handle>/<project handle>/scripts/<path>`, the same for the project's own scripts and another's.
_Avoid_: Module path, `@myproject`

**Deployed script set**:
The scripts at the commit an environment last applied: what its schedules, webhooks and deployed runs import. The editor's Run uses the scripts being edited instead.
_Avoid_: Script version, published scripts
