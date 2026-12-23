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
(nested folders and symlinks included), the old code runs and the diff is byte for byte what it
was. Overlap is read from the model in memory. A Turn that turns out to have run alone among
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

**Belonging.** A Polaris Subagent's and a Harness Subagent's edits belong to their session. The
Reviewer's and walkthrough's sessions, and sessions in another Worktree, are left out.

**What is left out is always said.** The answer's `otherChanges` lists those files (500 at most,
then a count). The Changes tab and Review show one line, "3 other files changed during this turn",
that opens the list; a file with nobody's evidence reads "Not recorded by a session". A Teammate's
Share covers one session, so they are told only how many, and a mark names no session.

**Accept commits this session's part, or refuses.** A marked file is refused with its name and the
other session's, unless HEAD already holds it as the Turn left it: committing it would commit work
the user may not have seen as another's. A proven part that doesn't apply to HEAD without the
other's uncommitted lines is refused too. Both are checked before the first commit, and the plan
says so before the user confirms. Reverting later Turns keeps its own refusal.

**Older versions.** A Client asks with `attributed: true` on the `Turn` and `Turns` specs. An older
Daemon ignores the field and answers with everything. An older Client doesn't send it and gets
everything, since it couldn't say what was left out. No capability is needed. `trees` in the
answer names the pair, so Review expands context from the trees it diffed.

## Limits

- Codex's shell commands, commands run in the background, the user's own `!` commands and commands on trees too
  slow to snapshot leave no evidence. In a shared checkout their files are listed as "Not recorded
  by a session", not in the diff, and Accept doesn't commit them. A running command's files are
  listed there too until it ends.
- When only names are recorded, another's file-tool edit wins the file. This session's command may
  have changed it too; the file is then in the list, under the other session's title.
- A Harness Subagent that outlived its Turn is found from the session's last three earlier Turns,
  and only while the session has a Turn that overlaps.
- An older Client shows everything while Accept commits only the session's part.
- What a Turn shows can change after it ended, when another session's evidence arrives. A Risk
  Summary's key names the part it covered, so the Review then starts a new one.
- Origins still credits a Turn with every line its checkpoints added.

## Rejected

- **A Worktree for every session.** It answers the same complaint, but the user chose to share a
  checkout, and Worktrees already exist for those who want them.
- **Hiding a file both changed, or splitting it by guess.** A wrong guess hides this session's
  work. A mark is honest.
- **Attributing in each Client.** The Desktop App, the Mobile App, Accept and the Reviewer would
  disagree.
- **Watching the file system for who writes.** It needs privileges on each platform, wakes an idle
  Daemon, and still can't name a session for a process it didn't start.
