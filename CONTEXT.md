# Polaris

A native, GPU-rendered IDE and agent orchestrator (codename). It combines a code editor with a view for running and supervising coding agents across local and remote machines.

## Language

### Machines

**Host**:
A machine where code lives and agents run: the local Mac or a remote machine such as a Linux VM.
_Avoid_: Server, box, remote

**Daemon**:
The headless Polaris process running on a Host; it owns that Host's Agent Sessions, files, and language tooling.
_Avoid_: Backend, agent server

**Client**:
A user-facing Polaris front end (the Desktop App, the Mobile App or the Web App) that connects to one or more Daemons.
_Avoid_: Frontend, UI

**Desktop App**:
The macOS Client: a single main window in which the user moves between orchestrating, reviewing, and editing across all connected Hosts.
_Avoid_: IDE window, workspace window

**Mobile App**:
The iPhone Client (a Linked Device): for starting, continuing, and supervising Agent Sessions on any of the user's Hosts away from the desk; it has no Editor.

**Web App**:
The browser Client, opened at a web address and signed in with the user's Account; it reaches the user's Hosts through the Polaris Relay.
_Avoid_: Web client, web UI, dashboard

**Linked Device**:
A Client the user links once, through the Desktop App or, for the Web App, by signing in to the Account a Host is bound to; it reaches its Hosts through the Polaris Relay.
_Avoid_: Pairing (that is an Extension's), paired phone

**User access**:
What a Desktop App holds on a Host once the Host has enrolled its user key: only then may it approve, send Turns, start Agent Sessions and make the other user-only requests. The first Desktop App on a Host gets it on first use; each later one asks, and a Desktop App that already holds it allows or denies the request and can revoke any of them. It covers the user's own Desktop Apps only: Extensions act through their Grant, Linked Devices through their link.
_Avoid_: Admin, owner access, trusted device, pairing (that is an Extension's)

**Polaris Relay**:
A service that a Host's Daemon and the user's Linked Devices both reach out to, so a phone can reach a Host on another network; it carries their end-to-end encrypted traffic and wakes the phone for notifications, and can read neither.
_Avoid_: Proxy, tunnel, server

**Polaris Gateway**:
A service that serves the Polaris MCP to Remote Agents over the internet and reaches the user's Hosts through the Polaris Relay; unlike the relay, it reads what passes through it. Polaris Cloud runs one, and anyone can run their own.
_Avoid_: Remote MCP, MCP proxy, bridge

**Remote Agent**:
An agent running outside all of the user's Hosts, such as a cloud agent, that reaches them through the Polaris Gateway as the user's Account and acts only on Hosts where the user turned Remote Agents on, under the Grant chosen there.
_Avoid_: Extension (that is a program on the SDK), cloud session, external agent

**Extension**:
A program outside Polaris, written by the user or a third party, that reads and drives Daemons through the published SDK, such as a Raycast extension or a smart-glasses app; it can do only what the user allowed it.
_Avoid_: Plugin (that is a Harness's), add-on, integration

**Pairing**:
An Extension's link to one Host, made once by the user and revocable at any time; an Extension that sees several Hosts has one Pairing per Host.
_Avoid_: Connection (that is a Client's), login

**Grant**:
What a Pairing allows its Extension, a Share allows its Teammate, or the user allows an Agent Session's agents to do on that Host: read, comment, approve, send Turns, start Agent Sessions, change settings, make Schedules, or use voice. Anything outside it is refused; an Agent Session asks for more through an Approval.
_Avoid_: Permission (that is a Harness's permission mode), scope

**Host Settings**:
The settings a Host's Daemon keeps and applies to the work on that Host, such as the Harness and Model new Agent Sessions start with; the user and permitted agents change them from any Client.
_Avoid_: Daemon config, preferences

**Client Settings**:
The settings one Client keeps for itself on its device, such as theme, density, fonts and keybindings; an agent's change to them is applied by that Client and can be undone there.
_Avoid_: Preferences, app settings (unqualified)

**Remote Access**:
A Host the user has made reachable from their other devices, over Tailscale (for Extensions), the Polaris Relay (for Linked Devices, with Web App access a separate switch that binds the Host to one Account) or the Polaris Gateway (for Remote Agents); each route is off until the user turns it on.
_Avoid_: Port forwarding, tunnel

**Connection State**:
How a Client's link to one Host's Daemon stands right now: exactly one of Connected, Reconnecting, Needs Attention, or Offline; independent of any Session State on that Host.
_Avoid_: Status (unqualified), online/offline (as the only states)

**Connected**:
The Connection State in which the Client has a live link to the Host's Daemon.

**Reconnecting**:
The Connection State in which the link dropped and the Client is retrying on its own, without prompting, while showing the Host's last known state dimmed.
_Avoid_: Disconnected

**Needs Attention**:
The Connection State in which the Client cannot reconnect or install without the user, such as a changed host key, a password or 2FA prompt, or a first install awaiting approval; shown inline on the Host, never as a blocking dialog.
_Avoid_: Error, disconnected

**Offline**:
The Connection State of a Host the Client has stopped retrying, such as a machine that is shut down.

**Release**:
A published version of Polaris: one version number shared by the Desktop App and the Daemon builds it carries.
_Avoid_: Build (for a published version), drop

**Channel**:
The stream of Releases a Desktop App takes Updates from: Stable, or Nightly (a prerelease built from main each night); leaving Nightly never downgrades, the app waits for a newer Stable Release.
_Avoid_: Track, ring, beta (for Nightly)

**Update**:
The Desktop App replacing itself with the newest Release on its Channel, skipping any older Release it had already downloaded.
_Avoid_: Upgrade (for the Desktop App)

**Daemon Upgrade**:
A Host's Daemon replaced by the build the Desktop App carries.
_Avoid_: Update (for a Daemon), reinstall

### Agents

**Harness**:
A third-party agent program (Claude Code, Codex, OpenCode) that performs agent work; Polaris drives Harnesses and never reimplements one.
_Avoid_: Agent runtime, backend

**Model**:
A language model a Harness offers to run on, named as that Harness names it; chosen when an Agent Session starts and changeable between Turns, and each Turn records the Model it ran on.
_Avoid_: LLM, provider (when meaning the model)

**Usage**:
The tokens, and the cost where known, consumed by Harness work on a Host, whether or not it ran in an Agent Session, grouped by Harness and Model; a cost the Harness did not report is an estimate, and subscription Usage is shown as its API-equivalent, never as money spent.
_Avoid_: Spend, billing, credits

**Plan Limit**:
A cap a provider's subscription puts on Usage over a time window (such as five hours or a week), shown as how much is used and when it resets; read from the Harness or a usage tool already installed by the user (ADR 0128).
_Avoid_: Rate limit, quota, allowance

**Skill**:
A packaged set of instructions a Harness loads by name when asked (a `SKILL.md` folder for Claude Code and Codex); the user invokes one from the composer and it rides in the Turn.
_Avoid_: Plugin, tool (when meaning a Skill)

**Slash Command**:
A named action a Harness offers as `/name` (built in, the user's own, the Workspace's, or a plugin's); Polaris runs each the way the Harness expects: as Turn text, through the Harness's own call, as a Polaris action, or not at all when only its terminal UI can.
_Avoid_: Command (that is what a Client sends the Daemon), macro

**Workspace**:
A directory on a Host that the user has registered with Polaris, usually a git repository; Agent Sessions and Review Checkouts belong to one. It persists (hidden when idle) until the user removes it.
_Avoid_: Project, folder, repo (when meaning the registered directory)

**Agent Session**:
One durable conversation with one Harness in one Workspace, as supervised by Polaris; it outlives the Harness process and Daemon restarts, and never changes Harness.
_Avoid_: Thread, chat, run

**Shared Memory** (experimental):
The collection of Lessons available to the user's Agent Sessions across Harnesses on one Host.

**Lesson** (experimental):
A durable preference, correction, decision, or verified discovery that can guide later work. Its scope is a Workspace or the whole Host.

**Starter**:
Who started an Agent Session: the user, another Agent Session, an Extension, a Remote Agent, a Schedule, or the CLI; recorded when it starts and never changed. An Agent Session started by another counts against its Starter's limit on running sessions: those Starting or Working; Constellation Workers have their own budget, and Subagents count against none.
_Avoid_: Origin (that is the session that wrote code), parent (that is a Subagent's or a Task's), creator, requester

**Schedule**:
A saved message a Host's Daemon sends at a set time, once or on a repeating rule. From the app it always starts a new Agent Session in a Workspace; an agent may also schedule a Turn into its own Agent Session. Made by the user or by a permitted agent. A time missed while the Host was asleep or its Daemon down is sent once afterwards if it is still within the Schedule's grace period, and otherwise skipped and reported.
_Avoid_: Scheduled task (a Task is a Constellation's), cron job, automation, routine, reminder, Loop

**Worktree**:
A git worktree of a Workspace, tracked by Polaris wherever it lives on disk (whether Polaris, the user, or a Harness created it) and shown under the Agent Session that created it.

**Turn**:
One message from the user plus everything the Harness does in response; the unit that gets a checkpoint, a diff, and a Review. Its changes are what its own Agent Session changed: files others changed meanwhile in the same checkout are listed apart.
_Avoid_: Step, exchange

**Queued Turn**:
A Turn sent while another is in flight that waits in the Agent Session's queue, first in first out, and starts when the Turn before it completes. In a shared session every message waits this way; anywhere, one sent with Queue and a Review's feedback do. Its author or the owner can edit or cancel it until it starts.
_Avoid_: Pending message, scheduled message, Steer (that reaches the Turn in flight at once)

**Paused Queue**:
Queued Turns waiting behind no Turn, because the one before them was interrupted. Nothing starts until someone resumes the queue, or continues the interrupted Turn and it completes; a Turn sent meanwhile joins the back.
_Avoid_: Stopped queue, blocked queue

**Suggested Reply**:
A whole reply the composer offers when a Turn ends and the composer is empty, shown before anything is sent and used only when the user accepts it, with Tab or, on the Mobile App, a tap on its chip.
_Avoid_: Autocomplete, prompt suggestion, ghost reply, Edit Prediction (that is the Editor's)

**Tool Call**:
One use of a tool by an Agent Session within a Turn: a built-in tool, an MCP server's tool, or a Skill being loaded.
_Avoid_: Activity, step, action

**Polaris MCP**:
The tools a Daemon gives every Agent Session it runs: history, Constellations, Data, Traces, Visualizations and the rest. Each Agent Session reaches its Host's Polaris MCP only; Remote Agents reach a smaller catalog of it through the Polaris Gateway.
_Avoid_: Polaris tools server, remote MCP

**Docs MCP Server**:
An MCP server that serves the Polaris docs, searched and read by agents, for the Release they ask about. It reads only the docs, never a Host.
_Avoid_: Polaris MCP (that is the per-session one), remote MCP, docs server

**Secret Request**:
A request an Agent Session makes for a value the user types, such as an API key, kept out of the conversation and the event log; the agent receives a file path, never the value.
_Avoid_: Credential prompt, password question

**Tool Run**:
Consecutive finished Tool Calls in a Turn, shown as one summary line that expands to each call.
_Avoid_: Run (alone, which reads as an Agent Session), group, batch

**Turn Work**:
Everything in a finished Turn except its prompt, steers, Visualizations and final replies: the interim messages, thinking, Tool Calls and finished Subagents that led to the answer.
_Avoid_: Steps, activity, intermediate output, fold (a folded Turn is its one-line card)

**Visualization**:
An interactive page the agent writes during a Turn and the user uses in place in the conversation: a calculator, a flow chart, a comparison. It can't reach the network or message the agent. A later Visualization can replace it.
_Avoid_: Artifact, widget, render, canvas

**Goal**:
A standing objective one Agent Session's Harness pursues across Turns until it is met, paused or cleared, as with Codex's and Claude Code's `/goal`.
_Avoid_: Task (a Constellation's unit of work), objective, mission (as a word for a Goal; Mission Control is a surface)

**Origin**:
An Agent Session that wrote code, with the Turns in it that wrote it: what a line or commit traces back to, whoever made the commit. A line can have several Origins. UI copy says "session" ("1 session").
_Avoid_: Thread, provenance, authoring session, trace (that is a Trace's)

**Fork**:
A new Agent Session started from a checkpoint of another, linked to its parent; the way to switch Harness or retry differently.

**Aside**:
A side conversation about one Agent Session, started with `/btw`: the user's questions are answered from that session's conversation, without tools, without interrupting its Turn and without entering its conversation unless the user brings it in.
_Avoid_: Fork (that is a new Agent Session), btw (that is the Slash Command), side chat, thread

**Celestial**:
The celestial body that identifies one Agent Session, drawn in its Harness's hue and fixed for the session's life: a planet for most sessions, a star for a Constellation's Lead, a moon of its parent's for a Subagent. A Fork gets its own; no two active sessions in a Workspace share one.
_Avoid_: Avatar, icon, asterism, sigil

**Session State**:
Where an Agent Session stands right now: exactly one of Starting, Working, Needs You, Idle, In Terminal, Dormant, Failed, Limited, or Archived.
_Avoid_: Status (unqualified), phase

**Starting**:
The state of an Agent Session whose Harness process is being launched or resumed and cannot yet take a Turn.

**Working**:
The state of an Agent Session whose Harness is in the middle of a Turn.
_Avoid_: Running, busy, thinking

**Needs You**:
The state of an Agent Session whose Harness is blocked on the user, waiting for a permission grant or an answer.
_Avoid_: Waiting, pending, or Blocked as a Session State (Blocked is an Attempt state).

**Idle**:
The state of an Agent Session whose last Turn has finished while its Harness process is still running.
_Avoid_: Done, complete

**In Terminal**:
The state of an Agent Session the user has taken over in the Harness's own terminal UI; Polaris follows along but does not send Turns until the user hands it back.
_Avoid_: Detached, external

**Dormant**:
The state of an Agent Session whose Harness process is not running but which can be resumed on demand or automatically.

**Failed**:
The state of an Agent Session whose Harness process crashed during a Turn, errored out of one, or could not start. A crash while Idle leaves the session Dormant, with a line in the conversation saying so.
_Avoid_: Errored, dead

**Limited**:
The state of an Agent Session whose Harness stopped a Turn at a usage limit; the Turn is Interrupted, and Continue picks it up once the limit resets, or Polaris does at a known reset for an active Constellation seat or a session with Resume at reset on.
_Avoid_: Rate limited, throttled, out of credits, or Failed for a usage limit

**Unseen**:
An Agent Session whose Turn ended (Idle, Failed or Limited) since the user last looked at it on any Client; looking at it marks it seen everywhere. Not a Session State: a session is Idle and Unseen at once.
_Avoid_: Unread, new, done, complete

**Archived**:
The state of an Agent Session the user has put away after reviewing or merging its work, or that Polaris put away after it sat Dormant with no activity for the Host's auto-archive period; there is no "Done".
_Avoid_: Closed, deleted

### Constellations

**Constellation**:
A directed acyclic graph of Tasks owned by one orchestrating Agent Session, mapped by that session or the user, that says what work exists, in what order, and what must pass before it ships; a Workspace can have several at once.
_Avoid_: Plan, run, workflow, pipeline

**Lead**:
The Agent Session that owns a Constellation: it maps the Tasks, starts their Attempts, hears their outcomes and can hand the Constellation over to a new Lead.
_Avoid_: Orchestrator (that is the view), conductor, parent

**Leaderless**:
A Constellation that hasn't completed or been archived while its Lead's Agent Session is archived. Its Attempts carry on and their Claims wait; unarchiving the Lead ends it.
_Avoid_: Orphaned, abandoned

**Navigator**:
The Agent Session the user talks to about a Constellation it started but doesn't lead: it holds the user's intent, watches the Lead, settles what the user's instructions already settle, and brings the user only the decisions that remain. Its Lead belongs to it as a Worker belongs to its Constellation. Optional: without one, the user talks to the Lead directly.
_Avoid_: Main thread, supervisor, manager, Orchestrator (that is the view)

**Watch Turn**:
A Turn Polaris starts on a Navigator for a wake signal or a due digest of Lead Turns. The Turn stays folded away; the Navigator surfaces only what the user needs.
_Avoid_: Internal Turn, background Turn, hidden Turn

**Worker**:
An Agent Session that carries a Constellation's Attempts and isn't its Lead. It belongs to its Constellation: session lists leave it out and reach it through its Lead, and it notifies the user only when it Needs You.
_Avoid_: Child session, subagent (that is an Agent Session's helper inside its Turn)

**Task**:
A stable unit of work in a Constellation, with dependencies on other Tasks; it is carried out by one or more Attempts, and its state follows its latest Attempt.
_Avoid_: Job, step, ticket

**Parent**:
A Task that contains Tasks, nested to any depth. A Parent is a container with at least one non-canceled child; its state rolls up from its children, and it never carries an Attempt or acts as a Gate.

**Loop**:
A Parent whose children run again, Round after Round, until its exit condition holds or its Round cap is reached. An exit condition is any deterministic check the Daemon runs itself after each Round, never a judgement: a command that exits 0 (lint passes), a count reaching a bound (no open Vulnerability at High or above), or the checks on the Round's Claims. The Daemon checks it, the Lead may end the Loop early, and the Lead or the user may raise the cap or tighten a count (never loosen it). Each Round gives its children new Attempts, so the Constellation stays acyclic.
_Avoid_: Cycle, iteration, retry

**Round**:
One pass through a Loop's children; the Loop keeps every Round's Attempts.
_Avoid_: Iteration, pass

**Attempt**:
One try at a Task, carried out by one Agent Session and linked to the earlier Attempt it follows (for example, sent back after review); a retry is a new Attempt, never a rewrite of an old one. An Agent Session carries at most one active Attempt at a time, but may carry Attempts on several Tasks over its life.
_Avoid_: Retry, run

**Blocked**:
An Attempt waiting on other Tasks, or on the Lead when no Tasks are named. Acceptance of every named Task or a Lead message starts its next Turn. This is distinct from Needs You, the Session State for user input.

**Waiting on Background Work**:
A working Attempt whose worker ended its Turn with its own background work out: background tasks its Harness wakes it for, or a wait it declared with `waiting_on`. It is derived from the log, not a Session State or an Attempt state; it isn't stopped or stalled, nobody nudges it, and it never Needs You. It ends with the worker's next Turn or its Claim; if no Turn starts by the time the wait runs out, the worker is nudged as after any silent end. A declared wait runs out at once when the session goes Dormant, as when its Harness crashes while Idle.
_Avoid_: Blocked (that waits on Tasks or the Lead), idle

**Claim**:
A worker's typed statement that its Attempt is done, carrying its report (branch, head, checks run, what isn't done, questions); it puts the Attempt in review until the Lead or the user accepts it or sends it back.
_Avoid_: Report ready, done (a claim isn't done until it's accepted)

**Logbook**:
A Task's running record across all its Attempts: its brief, progress, questions and answers, messages, Claims and review outcomes, plus notes. Its Task's Attempts, the Lead and the user write to it; the workers of Tasks that depend on it can read it.
_Avoid_: Thread (that is an Agent Session's), channel, task log, history

**Inspection**:
A second worker's read of a Claim, on a Task the Lead marked for it, before the Lead hears of the Claim. The Inspector sees the Claim, the diff, the brief, the Area and the Logbook, never the worker's transcript. Its verdict, approve or send back, goes into the Logbook. An approval goes to the Lead, which still accepts unless it granted the Inspector Accept for that Task; a send-back starts the next Attempt.
_Avoid_: Review (that is the user's), Reviewer (that writes Risk Findings), check (that is a receipt's), audit

**Inspector**:
The Agent Session carrying an Inspection; like a Worker, it belongs to its Constellation and is left out of session lists.
_Avoid_: Reviewer, checker, verifier

**Area**:
The paths a Task expects to change, declared so that overlapping work in the same Constellation is visible before it conflicts.
_Avoid_: Ownership, scope

**Gate**:
A Task that waits for several other Tasks to finish (fan-in), such as "tiles merged to main", before the Constellation moves on.
_Avoid_: Milestone, checkpoint

**Final Task**:
The one Task a Lead may mark to end its Constellation: it waits on every other Task, including ones added later, and accepting it completes the Constellation. A Constellation has at most one.
_Avoid_: Last task, finish gate

**Future**:
Intent for work not yet started. In Constellations v1, a pending Task proposal shows this intent; a mapped unstarted Task projects ready or waiting from its dependencies, without a separate Future state.

**Subagent**:
A helper an Agent Session spawns for work inside its Turn, either through its own Harness or through Polaris on any Harness and model; Polaris shows both kinds the same way, under their parent, and lets the user view each on its own. One spawned through Polaris is itself an Agent Session, left out of session lists, working in its parent's checkout with permissions no looser than its parent's, which its parent's agent and the user can both message; it cannot spawn Subagents through Polaris, and it is never part of a Constellation.
_Avoid_: Delegate, consult, helper session, child session

### Sharing

**Account**:
An optional identity for a person on one Account Server, used for sharing, team work and the Web App; it vouches for that person's devices and names their commit email. It decides access only on Hosts the user bound to it for Web App access, and never grants User access. A person may hold several (work, personal); working alone on your own Hosts needs none.
_Avoid_: Login (that is a Harness's), user (unqualified), profile

**Account Settings**:
Where a person manages their Account on its Account Server: passkeys, devices, the Hosts bound to it and active sign-ins.
_Avoid_: Dashboard, console, admin

**Account Server**:
The service an Account lives on, which vouches for its people's devices; Polaris Cloud is one, and a team can run its own. Invites reach only people on the same Account Server.
_Avoid_: Backend, directory, auth server

**Polaris Cloud**:
The Account Server (`auth.polaris.lux.dev`), Polaris Relay (`relay.polaris.lux.dev`) and Polaris Gateway (`mcp.polaris.lux.dev`) and Web App (`app.polaris.lux.dev`) that Polaris runs, and every Client's default; a self-hosted one replaces any of them. Never the name of a plan.

**Share**:
One person's time-limited access to one Agent Session or one Constellation (shared through its Lead, never a single Worker) on someone else's Host, with its Grants; the owner can revoke it at any time.
_Avoid_: Pairing (that is an Extension's), link, room, public thread

**Invite**:
The owner's offer of a Share to one named person; it becomes the Share when that person accepts, and lapses unused otherwise.

**Owner**:
The user whose Host runs a shared Agent Session or Constellation, and who creates, changes and revokes its Shares.

**Teammate**:
The person a Share is for; what they did is credited to them by name.
_Avoid_: Guest, participant, collaborator, viewer

**Contributor**:
A Teammate whose Share holds every Grant, so they can act in the shared Agent Session or Constellation as the owner can; managing its Shares, deleting it, its terminals and editing its files stay the owner's.

**Commenter**:
A Teammate whose Share lets them watch and add Comments, but not send Turns or answer approvals.
_Avoid_: Reviewer (that is the Harness and Model writing Risk Findings), viewer, read-only

**Comment**:
A note anchored to a diff line or a message in a shared Agent Session; it reaches the agent only when someone sends it as a Turn.
_Avoid_: Review comment (that is GitHub's), feedback (that is a message to the Polaris team)

### Views

**Orchestrator**:
The view for launching, monitoring, and steering Agent Sessions.
_Avoid_: Dashboard, agent manager

**Review**:
The view for judging a set of changes (an open pull request or an Agent Session's work) before accepting it, guided by a Risk Summary.
_Avoid_: Code review panel, diff viewer

**Review Checkout**:
A separate worktree on the Host holding the changes under Review, so they can be run locally without touching the user's own working tree.
_Avoid_: Checkout, PR branch

**Risk Summary**:
A ranked set of Risk Findings for the change under Review, combining rules, classifiers, and an agent's judgement, pointing a human at what most needs their eyes.

**Risk Finding**:
One flagged location in a change, with its source (Rule, Classifier, or Agent), Severity, confidence, reason, and status (Open, Dismissed, Resolved).
_Avoid_: Issue, warning, comment

**Vulnerability**:
A suspected or confirmed security flaw in a checkout’s code, recorded by an agent or the user, with its evidence; unlike a Risk Finding it needs no change and outlives any one change, and a Risk Finding on the change that fixes it links back to it.
_Avoid_: Finding (that is a Risk Finding), issue, bug, vuln (in anything a user reads)

**Pre-existing**:
A label for a Vulnerability whose reported code was already present at the checkout’s review base. It does not count toward a Loop’s Open Vulnerabilities exit condition only if the Daemon can verify the attribution for that Loop and a second party agrees: another session, outside the recorder's chain, that found it in the same Round, or the Constellation's Lead. Until then it counts.

**Open**, **Fixed**, **Dismissed**:
A Vulnerability's status, mirroring GitHub's code scanning: Fixed only once a later Sweep, on a different Harness or Model from the fix's, no longer finds it; Dismissed only by the user or by a Constellation's Lead (a Lead's dismissal), with one of False positive, Won't fix, Used in tests or Mitigated; only the user reopens it. Two records of one flaw merge into one Vulnerability rather than taking a status.
_Avoid_: Accepted (it reads as confirmed), resolved, closed, verified

**Book**:
The Vulnerabilities and Sweeps of one checkout: the Workspace directory, or one generation of one Worktree (a path removed and made again is a new generation). A Sweep is filed in the book of the checkout it ran in and a Vulnerability's home is the book of the oldest Sweep that found it. The Vulnerabilities view shows every book by default; an agent reads any book of its Workspace, writes a fix or dismissal proposal on another book's record, and as a Constellation's Lead can dismiss across books (`vulnerability_dismiss`).
_Avoid_: Folder, scope, bucket

**Removed book**:
The book of a Worktree that no longer exists. It stays listed under the Constellation and branch it last had, marked removed (or replaced when the path now holds another Worktree), and is never folded into the Workspace directory's book. Its records leave Open only by a dismissal or a Loop's later Sweep.

**Lead's dismissal**:
A dismissal of a Vulnerability by a Constellation's Lead without the user, with a reason and a note, only for an Open record whose first Sweep, and the first Sweep of every record merged into it, the Daemon attributes to that Constellation (never a Sweep run by a session that is or was its Lead); a later re-find or a merge gives no authority. The Lead must call from its own top-level Turn on a Harness the Daemon can verify (Claude Code, Codex, OpenCode), and its Constellation must not be paused. On a current Client it is shown as the Lead's, never as the user's (an older Client shows `by: Client`), and it is listed in the Loop's exit report and the Constellation's completion. The user can reopen it, and no Lead dismisses that record again.
_Avoid_: Auto-dismissal, approval (only the user approves)

**Proved**:
A Vulnerability whose evidence shows it happening (a reproduction, a failing test, a transcript).

**Reasoned**:
A Vulnerability argued from reading the code alone, with no evidence that it happens.
_Avoid_: Theoretical, unconfirmed

**Sweep**:
One agent's security pass over a named part of a checkout, recording the Vulnerabilities it found and its coverage: what it checked and found nothing in, and what it did not check.
_Avoid_: Audit, scan (that is a scanner's own run), security review

**Paired Sweeps**:
Sweeps of one scope by two or more agents, each on its own Harness and Model and unaware of the other pairs’ work in the current Round. Workers of one Constellation review Task can confirm fixes from earlier Rounds. What each found can be compared: found by both, found by one, and where they gave different Severities.
_Avoid_: Cross-check, second opinion, ensemble

**Vulnerabilities**:
The view for the selected Workspace's Vulnerabilities and Sweeps, showing every book by default with a picker to narrow to one checkout or Loop; hidden unless the user turns it on.
_Avoid_: Security tab, findings view

**Exposure**:
The view showing, for each Service of the selected Workspace, what anyone can reach without signing in: worked out from its routes and confirmed by a live probe, which sends only with an Origin Approval.
_Avoid_: Surface (that is a design token), attack surface map

**Service**:
One separately deployed part of a Workspace, such as an API, a web front end or a background worker; a Workspace may hold several.
_Avoid_: App (that is the Desktop or Mobile App), project, deployment

**Reviewer**:
The Harness and Model the user chooses to write the Agent part of every Risk Summary, set once in Settings and independent of the Harness that made the change.
_Avoid_: Review agent, review bot

**Classifier**:
A decision model that answers narrow, written questions about a change (does this hunk break this rule?) with typed answers and a confidence, never prose; it adds its own Risk Findings and may raise the Reviewer's, but never hides, lowers or demotes any Finding.
_Avoid_: Decision model, System One (in anything a user reads), judge

**Classifier Backend**:
The service a Classifier's questions go to (a hosted model, Cloudflare Workers AI, or a server the user runs themselves), chosen once in Settings; with none chosen there is no Classifier.
_Avoid_: Provider, engine

**Walkthrough**:
Polaris's read-only account of a change under Review, written by its own session beside the Reviewer: why the change, the few things to note, and an outline of only the views that explain it. Kept per head commit; a re-review adds a short one covering only the new commits.
_Avoid_: Summary (that is the Risk Summary), PR description

**Overview**:
The tab a Review opens on: a pull request's description, a review bot's pinned summary and the Walkthrough, or an Agent Session's prompts and the Walkthrough.
_Avoid_: Summary tab, details

**Severity**:
How bad a Risk Finding or a Vulnerability would be if real: exactly one of Critical, High, Medium, or Low; a Risk Summary ranks by Severity, then confidence. A Vulnerability's Severity weighs impact by who can reach it, from Critical (anyone, without signing in, takes control) to Low (a hardening gap), and a Risk Finding linked to a Vulnerability takes its Severity.
_Avoid_: Priority, P0–P3 (in anything a user reads), level

**Critical**:
For a Risk Finding, the Severity for secrets, security holes, and data loss; no Risk Memory may ever hide a Critical Finding. A secret is Critical when the scanner is confident it is a credential; its low-confidence generic matches (a word like "password" in a label) are Medium, so they can be dismissed.
_Avoid_: Blocker, P0

**High**:
The Severity for a likely bug or breaking change.

**Medium**:
The Severity for something worth a human's look, such as a risky pattern or hard-to-maintain code.

**Low**:
The Severity for nits, style, and unnecessary comments.
_Avoid_: Nit (as a Severity name), info

**Verdict**:
The user's thumbs-up or thumbs-down on a Risk Finding; a thumbs-down carries reason badges or free text and a scope (this change, this repo, everywhere), and Verdicts are what the reviewer learns from.
_Avoid_: Dismissal, feedback (that is a message to the Polaris team), rating

**Risk Memory**:
A scoped review instruction learned from Verdicts that only takes effect once the user approves it; kept either committed in the repo or privately on the Host.
_Avoid_: Learning, suppression rule

**Editor**:
The view for reading and editing code, including inline chat and tab completion.

**Edit Prediction**:
One change that tab completion suggests near the cursor (an insertion, replacement, deletion, import, or a jump to the next place to edit), shown before it is applied and applied only by the user accepting it.
_Avoid_: Next edit suggestion, NES, ghost edit, autocomplete

**Terminal**:
A shell, or another command, that the Daemon runs on a Host in a pseudo-terminal; it outlives the Clients attached to it, and any number of them can attach.
_Avoid_: Console, PTY (that is how it runs)

**Shell Integration**:
What Polaris adds to a Terminal's shell when it starts so the shell tells Polaris where each prompt begins and ends and what is typed at it, and inserts the Command Completion the user picks; the user can turn it off for a Host.

**Command Completion**:
The subcommands, options and arguments a Terminal offers for the command being typed at a shell prompt, inserted only when the user picks one.
_Avoid_: Autocomplete, suggestion, Edit Prediction (that is the Editor's)

**Command Palette**:
The searchable list of every command in the Desktop App, opened with ⌘⇧P; a surface of its own, separate from Mission Control.
_Avoid_: Command menu, action bar

**Mission Control**:
The one place to go anywhere in Polaris, opened with ⌘K: every Agent Session, Workspace, Constellation, review item, Host and settings page, with the places that need the user put first before anything is typed. It goes places; commands belong to the Command Palette.
_Avoid_: Jump menu, quick open, search, Find

**Data**:
The view for browsing and querying the Data Sources of the selected Agent Session's checkout, and for inspecting the Queries its agents ran.
_Avoid_: SQL client, database view, DB tab

**Traces**:
The view for inspecting the Traces that code run in the selected Agent Session's checkout sent to Polaris, by its agents or by the user, and the Turns that produced them.
_Avoid_: Runtime view (Runtime is avoided for Harness), APM, observability tab

**Requests**:
The view for writing the Requests in the selected Agent Session's checkout, sending them from its Host, and inspecting the Sends that the user and its agents made.
_Avoid_: API client, Postman, HTTP tab

**Output**:
The third pane of an Agent Session, beside its conversation, holding what its work produced and the tools the user and its agents share: Changes (or Constellation), Data, Traces, Browser, Simulator and Subagents. The Mobile App shows it as the second pane when the window is wide enough (an unfolded iPhone Duo); a Lead's opens on its Constellation tab.
_Avoid_: Output window, right pane, side panel

**Browser**:
An Agent Session's web browser in its Output, holding that session's own tabs, which the user and the session's agents (Subagents included) both use; its logins and cookies are shared across the Workspace.
_Avoid_: Preview (that is the Markdown or diff preview), webview, web tab

**Computer use**:
An Agent Session operating the desktop apps of its Host (seeing their windows, clicking, typing) on the user's behalf, once the user has turned it on for that Host.
_Avoid_: Desktop control, desktop automation, screen control

**Controlled app**:
A desktop app that an Agent Session may operate through computer use, because the user approved it for that session or always allows it on that Host.
_Avoid_: Granted app, target app

**Host address**:
A loopback URL opened in a Browser (`localhost`, any `*.localhost` name such as a Portless app, or a loopback IP), which always means the Agent Session's Host, never the machine the Client runs on; any other URL loads from the Client's own network.
_Avoid_: Forwarded port, tunnel, local URL

**Simulator**:
An iOS Simulator or Android Emulator on the Agent Session's Host, shown live in its Output, which the user and the session's agents (Subagents included) both see and drive; Simulators belong to the Host and are shared, each Agent Session remembering the one it shows. Only a Host that can run one (a Mac with Xcode, or a Host with the Android emulator) has them.
_Avoid_: Emulator, device (that is a Linked Device), Preview (that is the Markdown or diff preview), device panel, mirror

**View Preset**:
A named set of top-level views (Minimal, Full-stack, Security, All-in) that fills in the user's visible views once; changing any view afterwards makes them Custom. Hiding a view never takes its tools from agents.
_Avoid_: Mode, profile, layout

**Developer Mode**:
The setting that shows Polaris's own internals (its Self-Traces and its Daemon Sources) for the work of building Polaris itself; it is on or off for all of the user's Hosts at once. Off by default, but always on while a development build of Polaris is connected.
_Avoid_: Debug mode, dev mode

**Polaris Workspace**:
The one Workspace on a Host that holds Polaris's own code, where Developer Mode shows Self-Traces and lets agents read them, profile the Daemon and read Daemon Sources. Found by its git remote unless the user chooses another or turns it off for that Host; an agent can't change it.
_Avoid_: Dev workspace, Polaris repo

### Product Telemetry

**Product Telemetry**:
Anonymous measurements of how Polaris performs and is used, sent to the Polaris team so we can make it faster and more reliable. It never contains the user's content or names. One switch covers all of the user's Hosts. `DO_NOT_TRACK` on a Host always turns it off there.
_Avoid_: Analytics, tracking, Polaris telemetry, Self-Trace (that stays local), Usage (that is tokens and cost)

**Usage Metrics**:
The Product Telemetry tier made of counts, timings and choices from a fixed list, such as which views open, how fast Turns stream and which Models are chosen.
_Avoid_: Analytics, stats

**Diagnostics**:
The Product Telemetry tier that holds crash reports and CPU Profiles of Polaris's own code, with the user's paths and content removed.
_Avoid_: Crash logs, error reporting

**Telemetry Report**:
One process's Usage Metrics for one stretch of time, rolled up on the device before they are sent.
_Avoid_: Event, ping, beacon

**Installation ID**:
A random identifier for one Client install or one Daemon, linked to no Account, Host name or other Installation ID; the user can reset it.
_Avoid_: User ID, device ID, anonymous ID

**Performance Class**:
How capable a Host's hardware is (`low`, `mid` or `high`), judged from its cores and memory; a Raspberry Pi is `low`, a large Linux VM `high`.
_Avoid_: Tier (that is a Product Telemetry tier), hardware level

**Reach**:
The share of active Hosts that ran a Model on a given day.
_Avoid_: Adoption, popularity

**Preference**:
The share of active Hosts whose most-used Model on a given day, by output tokens, is that Model.
_Avoid_: Favourite, default Model (that is a Host Setting)

### Feedback

**Feedback**:
A message a person sends the Polaris team from inside Polaris, about anything: a bug, a request, praise or a dislike. The person only writes it; the Polaris team labels it. It is sent as their Account when they are signed in, unless they choose to send it anonymously. Unlike Product Telemetry, it is written by the person and can hold whatever they choose to include.
_Avoid_: Bug report, support ticket, rating, Diagnostics (that is crash reports sent without anyone writing anything)

**Crash Signature**:
A fingerprint of a crash's stack in Polaris's own code, the same on every Host that hits the same fault; it links Diagnostics and Feedback about one crash without identifying who sent either.
_Avoid_: Crash ID, stack hash

### Data

**Data Source**:
A database a checkout (a Worktree or the Workspace's own directory) can reach, found in its environment files, framework configuration or compose file, or added by the user. Agent Sessions in the same checkout share its Data Sources. An agent names a Data Source and never sees its credentials.
_Avoid_: Connection (that is Connection State), database URL, datasource, DB

**Local Data Source**:
A Data Source on the Host itself: a loopback or Unix-socket listener owned by a known database server, or a verified proxy for a compose database published from this checkout. Agents may read it without asking. Tunnels and unknown listener owners are Remote.

**Remote Data Source**:
Any Data Source that is not Local; no agent reaches it until it has a Data Source Approval, and no agent writes to it unless the user has also allowed writes there.

**Data Source Approval**:
The user's remembered, per-Host choice that lets agents read one Remote Data Source (its exact server, database and user) or every database on one server; a Data Source that starts pointing somewhere else needs a new one.
_Avoid_: Trust (that lets Polaris run a Workspace's code), allowlist

**Query**:
One SQL statement run against a Data Source, by the user in Data or by an agent through Polaris, recorded with who ran it and in which Turn.

**Query Log**:
The record of every Query against a checkout's Data Sources, attributed to its Agent Session and Turn, which the user can inspect and run again; agent queries that bypassed Polaris (a `psql` Tool Call) appear in it, marked as such.
_Avoid_: Query history (alone), audit log

**Schema Diff**:
What changed in the tables, columns and indexes of a Data Source an Agent Session used, between the start and end of a Turn; Review shows it beside the code that caused it, such as a migration.
_Avoid_: Migration diff, DDL diff

**Daemon Source**:
A Data Source over one of the Daemon's own databases on its Host, which can never be written to and exists only in Developer Mode.
_Avoid_: Internal database, state DB

### Traces

**Trace**:
The record of one operation through running code, such as an HTTP request or a test, made of Spans, sent to Polaris by code that runs with Polaris's endpoint.
_Avoid_: Request (that is a saved definition; an HTTP request in a Trace is a Span, and one made from Requests is a Send), log

**Span**:
One timed step of a Trace, with its attributes and the log records written during it; a Span whose operation failed is an error Span.
_Avoid_: Event (that is the event log's)

**Profile**:
A CPU profile of one process Polaris launched, recorded over a stretch of time and shown as a flame chart beside the Spans it overlaps.
_Avoid_: Flame graph (that is how a Profile is drawn), trace

**Self-Trace**:
A Trace that Polaris itself produced in the Daemon, the Desktop App or the Mobile App, sent while Developer Mode is on; it appears with the Traces of the Workspace that holds Polaris's own code, or under its own toggle when no such Workspace exists.
_Avoid_: Internal trace, Polaris telemetry

### Requests

**Request**:
A saved HTTP request (its method, URL, headers and body, with variables) kept in a `.http` file in the checkout; it describes what to send and has never happened.
_Avoid_: Call, endpoint, collection item

**Send**:
One execution of a Request from the checkout's Host, by the user or by an agent, with its response, its timing, who sent it and in which Turn, and the Trace it started.
_Avoid_: Request (that is the definition), call, run, execution

**Send Log**:
The record of every Send in a checkout, attributed to its Agent Session and Turn, which the user can inspect and send again.
_Avoid_: Request history, history

**Local Origin**:
An origin (scheme, host and port) on the Host itself: a loopback address or `*.localhost` name whose listener is not a known tunnel. Agents may send to it without asking.

**Remote Origin**:
Any origin that is not Local, including loopback listeners owned by a tunnel such as `ssh -L` or `kubectl port-forward`; no agent sends to it until it has an Origin Approval.

**Origin Approval**:
The user's remembered, per-Host choice that lets agents send to one Remote Origin, with writes (methods other than GET, HEAD and OPTIONS) allowed separately; Sends the user makes never need one.
_Avoid_: Allowlist, network approval, Trust

### Language tooling

**Language Integration**:
The Editor's configured support for one language, combining syntax highlighting with language servers and companion tools.
_Avoid_: Language plugin, language pack

**Trust**:
A user's remembered, per-Host choice that lets Polaris run a Workspace's own code for Language Integrations: its tooling, plugins, and formatters. Trust gates language tooling only: nothing else asks for it, including Constellations, worktree creation and setup, Review fetches and traces (ADR 0124). A Workspace Polaris creates or clones for the user starts trusted; one the user registers as it is does not. A Worktree inherits its Workspace's Trust, a Review Checkout never does. Language Integrations that run no Workspace code need no Trust.
_Avoid_: Workspace trust, checkout trust, execution trust, scoped trust

**Prerequisite**:
A runtime or toolchain on the Host that a Language Integration needs and Polaris does not provide, such as a Python interpreter or a Rust toolchain.
_Avoid_: Dependency, requirement
