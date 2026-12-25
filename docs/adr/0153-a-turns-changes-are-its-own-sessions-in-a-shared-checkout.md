---
status: accepted (ENG-1792)
---

# A Turn's changes are its own session's in a shared checkout

## Context

A Turn's diff compared the working tree's checkpoints before and after it (or the live tree while
it ran). When two Agent Sessions worked in one checkout without Worktrees, each Turn's diff held
both sessions' changes, and so did what read the same checkpoints: the Changes tab, its counts,
Review, the Mobile App, the Risk Summary, and the commit Accept makes. The user asked to see only
the changes made in that session's Turn.

A checkpoint says what changed, not who changed it. The Daemon also records what each session did:
the patches of its file tools (`FileChange`), and what the tree changed while each of its shell
commands ran ([ADR 0117](0117-a-shell-command-shows-the-files-the-tree-changed-while-it-ran.md)).
The first says who wrote. The second doesn't: another session's write in that window shows on the
command too.

## Decision

**The Daemon decides, once.** For a run of Turns it builds two trees, `base` and `head`, holding
only the session's part of what changed (`apps/daemon/src/git/attribution/`). `git.diff`, Accept,
the Risk Summary and the Remote MCP read that pair, so what is committed and reviewed is what is
shown. The rule is a pure function (`verdicts.ts`) over the evidence.

**Only when someone else was there.** If no other session's Turn overlapped in the same checkout
(any folder of it, removed since or not, and symlinks included), the old code runs and the diff is
byte for byte what it was. Overlap is read from the model in memory. A Turn that turns out to have run alone among
others' read-only Turns owns everything between its checkpoints.

**Each changed file is one of these:**

| Evidence | What the diff does |
|---|---|
| Only this session's | Shows it as before |
| Only others' | Leaves it out, and lists it with their titles |
| Both, and the recorded patches prove which edits are whose | Shows this session's edits alone |
| Both, and they don't | Shows the whole file, marked "Also changed by …" |
| Nobody's | Leaves it out, and lists it |

**How evidence weighs.** Another session's file-tool edit outweighs this session's command where
it accounts for what the command's window saw. The reverse also holds, except when a patch is
missing: then the other session is still named, since a mark too many is better than one missing. Two commands
that saw the same change can't be told apart, so the file is marked. An edit is proven only when it
matches one session's recorded lines and nobody else's.

**A write with no record.** Only Claude Code's commands are snapshotted. A shell command of any other
Harness, a command in the background or one that leaves something running, and a tool of unknown
effect say that a session may have written, not where. The evidence keeps when (`Writer.unseen`):
no item records its end, so one counts as running until its agent speaks again, or its Turn ends,
and what may outlive its call counts from then on. A file that only this session's commands saw change
while another may have been writing unrecorded is marked with that session's title, so Accept
refuses it (V-516). An item is stored when it ends, so another's open Turn, or its Subagent still at
work, counts from its start until it ends; the mark goes once what it did is recorded elsewhere.
What this session's file tool or lone Turn wrote stays its own.

**Belonging.** A Polaris Subagent's and a Harness Subagent's edits belong to their session. The
Reviewer's and walkthrough's sessions, and sessions in another Worktree, are left out.

**What is left out is always said.** The answer's `otherChanges` lists those files (500 at most,
then a count). The Changes tab and Review show one line, "3 other files changed during this turn",
that opens the list; a file with nobody's evidence reads "Not recorded by a session".

**A Teammate reads only what is the shared session's alone.** Their Share covers one session, so
for them the Daemon decides more strictly than for the owner, on every request made through a Share:

- The diff of a Turn or a run of Turns is always attributed, whatever the request says. An older
  Client gets the session's part too, though it can't say that something was left out. When there
  is nothing to attribute with, the diff is refused, never answered whole.
- A file another session also changed is left out, whether or not the edits could be told apart: a
  mark would carry the other's lines, and a proven part has them as context. The rule is
  `ownFiles.ts`, over the same verdicts. It also leaves out a file the other's text may have been
  moved into, once that text isn't where the other put it: its file is gone, whoever removed it, or
  no longer holds a line the other put in it, or the other's change to it is known by name alone.
  Then a file stays only if this session's evidence accounts for every edit of its diff, and its
  commands and Turns put none of those lines in it, nor any they took out of a file the other changed
  by name alone, nor any a command put elsewhere while it changed such a file too: it may have moved
  the other's text and put its own in its place. When the lines aren't known on either side, or the file is gone and the other's
  aren't, any file its commands or Turns changed is left out.
- While another may have written without a record, only files this session's evidence accounts for
  stay: every edit of the file's diff must be one its file tools recorded, or one its commands or lone
  Turns made before the first such moment (V-517). The rest is left out, moves, binaries and mode
  changes included, since those have no lines to check. An unfinished Turn or Subagent of another
  counts from its start, because its latest write may not be recorded yet: a live diff can grow once
  the other Turn ends.
- A session that started outside the checkout counts as there when an item of its Turn may have
  written in it (V-518): a file tool's path, or a command that ran there or names the checkout's
  root (`reaching.ts`), compared as the root's volume compares paths: in any case where it takes any,
  with an accent composed or not, and with `//` or `/./` in it (`spellingOn`). SQLite first finds the
  Turns whose items may name the root, so the items of the Host's other sessions aren't read. It looks
  for the folder's own name first, which most items fail. The feed's rule below asks the same.
- What another's ended Turn left at work counts as that session there, whether or not a Turn of its
  own overlaps, and wherever it started (`outliving.ts`): a Harness Subagent until it ends, and a
  command that may run on (a background one, or one whose text leaves something running) until its
  Harness reports that task's end, or for good when it never does. The session's last three earlier
  Turns are read for them, every one of the window's, and any whose Subagent still works. A Turn of
  the shared session that such work overlaps didn't run alone.
- An agent that ended without completing, a Turn or a Harness Subagent that was interrupted or failed,
  or whose end was never recorded before its Workspace was removed, may have written what no item
  says (`cutShort`). It counts as writing unrecorded from its start, so in a run of Turns it overlaps,
  only what this session's evidence accounts for stays; a run that began after it ended is whole.
- A session whose Workspace was removed since still counts, read back from the event log, which
  [ADR 0086](0086-removal-purges-projections-the-log-keeps-the-events.md) keeps (`removed.ts`). It
  only decides what is left out; nothing of it is shown.
- Once a session that started elsewhere has written here, in a Turn of the window or one of its
  last three earlier ones, it is weighed as one that started here, even when none of
  the paths it wrote is among the changes: one may have been moved or removed, and while its Turn
  is open, or what a Turn left is at work, whether that Turn ended before the window or in it, its
  next write may not be recorded yet. A command it left running counts then without naming the checkout. One that wrote nothing
  here changes nothing.
- What was left out is only counted (`otherChanges.more`). No path, title, line or tree of it is sent.
- The files a shell command saw change (ADR 0117) are recorded whoever wrote them, so a Teammate's
  session feed and history leave them out of a command whose Turn overlapped another session's, or what one left at work. A
  Subagent's command counts as running until now, since it may outlive its Turn.

The Risk Summary, the walkthrough, `git.show`, Accept's plan and the Remote MCP read the same pair of
trees, but no Share reaches them (`SHARE_RPCS`).

**Who counts as there.** A session that only read and talked leaves the other alone. A command
the Daemon saw change nothing (`changes: []`, ADR 0117) wrote nothing, unless its text can leave something running: `&`,
`nohup`, `setsid`, `disown`, `at`, `tmux` or `screen`; work handed to a container or a service
(`docker compose up -d`, `pm2 start`, `systemctl start`, `launchctl kickstart`); `sudo -b`; a process
substitution that does more than read; a `trap`'s or an `eval`'s own command; a program whose text
isn't there (`curl … | sh`, `bash -c "$X"`); and an inline one (`python3 -c`, `perl -e`, `php -r`, a
here-string or here-document) that has any word for starting a process, unless it is plainly waited
for (`subprocess.run`, `execSync`, with no such text of its own) (`leavesRunning.ts`, `inlineCode.ts`,
`pipes.ts`).
Over the 710 commands in this repository's docs, workflows and package scripts, the inline rules
marked none that the plain ones didn't. Counting every command would let a session that only ran tests hide a Codex
session's shell changes.

**Accept commits this session's part, or refuses.** A marked file is refused with its name and the
other session's, unless HEAD already holds it as the Turn left it: committing it would commit work
the user may not have seen as another's. A proven part that doesn't apply to HEAD without the
other's uncommitted lines is refused too. Both are checked before the first commit, and the plan
says so before the user confirms. Reverting later Turns keeps its own refusal.

**Older versions.** A Client asks with `attributed: true` on the `Turn` and `Turns` specs. An older
Daemon ignores the field and answers with everything. An owner's older Client doesn't send it and gets
everything, since it couldn't say what was left out. No capability is needed. `trees` in the
answer names the pair, so Review expands context from the trees it diffed.

## Limits

- Codex's shell commands, commands run in the background, the user's own `!` commands and commands on trees too
  slow to snapshot leave no evidence. In a shared checkout their files are listed as "Not recorded
  by a session", not in the diff, and Accept doesn't commit them. A running command's files are
  listed there too until it ends.
- When only names are recorded, another's file-tool edit wins the file. This session's command may
  have changed it too; the file is then in the list, under the other session's title.
- For the owner, a Harness Subagent that outlived its Turn is found from the session's last three
  earlier Turns, and only while the session has a Turn that overlaps. Otherwise its files are taken
  for the session's that did. For a Teammate, one that ended is found from the last three earlier
  Turns, and so is a command left running.
- While a command another session left running may still write, a server for one, a Teammate sees
  only the files this session's file tools account for.
- An older Client shows everything while Accept commits only the session's part.
- What a Turn shows can change after it ended, when another session's evidence arrives. A Risk
  Summary's key names the part it covered, so the Review then starts a new one.
- Origins still credits a Turn with every line its checkpoints added.
- For the owner, a file another session wrote without a record is credited to this session, unmarked,
  when this session's file tool also edited it.
- While another session's Turn is open, every file that only this session's commands saw change
  since that Turn began is marked, though the other may only be reading. Accept takes them once it ends.
- For the owner, a session that started outside the checkout isn't looked for: every session of the
  Host would have its Turns searched on each diff. What it wrote shows as this session's.
- A session at work elsewhere that reaches the checkout only by a relative path or one with `..` in
  it, a path quoted or escaped partway (`/code/my\ app`), a symlink other than the one the shared
  session started through (at the checkout's root or above it, or into a folder of it), or a script isn't
  recognised, for a Teammate either.
- A session at work elsewhere is known to write in the checkout once the first item that does is
  recorded. Until then a Teammate may read that one write as this session's. Counting every running
  Turn on the Host instead would hide this session's command files whenever anyone else works.
- A script or a tool that detaches by itself (`./start.sh`, `make serve`, `npm run dev:daemon`) isn't
  seen in its command's text, nor is what a module an inline program loads does, and for the owner what
  outlives its session's Turn is no evidence of that session in a later one.
- What was in the tree before the Turn is its starting point, whoever wrote it. A Teammate sees
  another session's earlier lines as context around this session's edits, and as removed lines where
  this session deleted them.
- What the shared session itself read, printed or copied is its transcript and its work: a
  command's output, a file tool's patch, a file it made from another's text while that text stayed
  where it was. So is a Comment that quotes the owner's diff. A Share shows them.

## Rejected

- **A Worktree for every session.** It answers the same complaint, but the user chose to share a
  checkout, and Worktrees already exist for those who want them.
- **Hiding a file both changed, or splitting it by guess.** A wrong guess hides this session's
  work from its owner. A mark is honest. For a Teammate privacy comes first, so there it is hidden.
- **Attributing in each Client.** The Desktop App, the Mobile App, Accept and the Reviewer would
  disagree.
- **Watching the file system for who writes.** It needs privileges on each platform, wakes an idle
  Daemon, and still can't name a session for a process it didn't start.
