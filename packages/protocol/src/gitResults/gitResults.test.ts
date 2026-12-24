import { describe, expect, test } from "bun:test";
import { type GitResult, gitResults, shellScript } from "./index.ts";

// Real git 2.x and gh output captured from each Harness's shell tool (Polaris's own history and a
// scratch repository), with repository, branch and PR names replaced by synthetic ones.

const COMMIT = `[invoice-export 4fbfa4d] Add invoice export
 1 file changed, 1 insertion(+)`;

const PUSH_NEW = `remote:
remote: Create a pull request for 'invoice-export' on GitHub by visiting:
remote:      https://github.com/acme/billing-api/pull/new/invoice-export
remote:
To github.com:acme/billing-api.git
 * [new branch]      invoice-export -> invoice-export
branch 'invoice-export' set up to track 'origin/invoice-export'.`;

const GH_CREATE = `
Creating pull request for invoice-export into main in acme/billing-api

https://github.com/acme/billing-api/pull/123
`;

const REJECTED = `To github.com:acme/billing-api.git
 ! [rejected]        invoice-export -> invoice-export (fetch first)
error: failed to push some refs to 'github.com:acme/billing-api.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: the same ref. If you want to integrate the remote changes, use
hint: 'git pull' before pushing again.`;

const committed = (sha: string): GitResult => ({ kind: "committed", sha });

const pushed = (branches: ReadonlyArray<string>, remote: string | null = null): GitResult => ({
  kind: "pushed",
  branches,
  remote,
});

const opened = (title: string | null, number: number): GitResult => ({
  kind: "opened",
  title,
  number,
  url: `https://github.com/acme/billing-api/pull/${number}`,
});

interface Case {
  readonly name: string;
  readonly command: string;
  readonly output: string;
  readonly results: ReadonlyArray<GitResult>;
}

const claude: ReadonlyArray<Case> = [
  {
    name: "a commit, push and PR chain reads in order",
    command: `git add -A && git commit -m "Add invoice export" && git push -u origin invoice-export && gh pr create --title "Add invoice export" --body "Exports invoices as CSV."`,
    output: `${COMMIT}\n${PUSH_NEW}\n${GH_CREATE}`,
    results: [committed("4fbfa4d"), pushed(["invoice-export"]), opened("Add invoice export", 123)],
  },
  {
    name: "a heredoc message with operators and a stray parenthesis stays one word",
    command: `git commit -m "$(cat <<'EOF'
Add invoice export

Splits totals && rounds them; see 1) above.
EOF
)" && git push`,
    output: `${COMMIT}\nTo github.com:acme/billing-api.git\n   4262a06..007b659  invoice-export -> invoice-export`,
    results: [committed("4fbfa4d"), pushed(["invoice-export"])],
  },
  {
    name: "a push piped through tail keeps only its ref line",
    command: "git push origin HEAD:main 2>&1 | tail -1",
    output: "   491aba27d..6c519cdd3  HEAD -> main",
    results: [pushed(["main"])],
  },
  {
    name: "gh's URL alone, piped through tail, names the PR when --repo vouches for it",
    command: `cd /work/billing-api && gh pr create -R acme/billing-api --base main --title "fix(api): round totals (ENG-12)" --body "Rounds totals." | tail -1`,
    output: "https://github.com/acme/billing-api/pull/117\n",
    results: [opened("fix(api): round totals (ENG-12)", 117)],
  },
  {
    name: "a rejected push leaves only the commit; the error is the command's",
    command: `git commit -m "Fix rounding in totals" && git push`,
    output: `Exit code 1\n[invoice-export 9f8e7d6] Fix rounding in totals\n 1 file changed, 1 insertion(+)\n${REJECTED}`,
    results: [committed("9f8e7d6")],
  },
];

const codex: ReadonlyArray<Case> = [
  {
    name: "a zsh -lc script is unwrapped, and a remote other than origin is named",
    command: `/bin/zsh -lc "git add -A && git commit -m 'Add invoice export' && git push upstream main:release/2.4"`,
    output: `[main (root-commit) 4262a06] Add invoice export
 1 file changed, 1 insertion(+)
 create mode 100644 a
To github.com:acme/billing-api.git
 * [new branch]      main -> release/2.4`,
    results: [committed("4262a06"), pushed(["release/2.4"], "upstream")],
  },
  {
    name: "a heredoc body file, a push through a lease runner, and a draft PR without gh's header",
    command: `/bin/zsh -lc "cat > /tmp/pr.md <<'MD'
## Summary

The export's totals are rounded "'\`half-even\`. Totals'"'s rounding is documented.
MD
bun polaris lease bench -- git push -u origin invoice-export && gh pr create --draft --base main --head invoice-export --title 'fix(api): round totals (ENG-12)' --body-file /tmp/pr.md"`,
    output: `waiting on bench\n${PUSH_NEW}\nhttps://github.com/acme/billing-api/pull/13\n`,
    results: [pushed(["invoice-export"])],
  },
  {
    name: "set -e lines run in order",
    command: `/bin/zsh -lc "set -e
git add -- docs/export.md
git commit -m \\"docs: record the export format (ENG-12)\\"
git show --format='%H%n%s' --stat HEAD"`,
    output: `[invoice-export 4d15117] docs: record the export format (ENG-12)
 1 file changed, 6 insertions(+)
4d151176431d331d297642270f0000b3a059a514
docs: record the export format (ENG-12)`,
    results: [committed("4d15117")],
  },
];

const fx: ReadonlyArray<Case> = [
  {
    name: "a force push over a commit",
    command: "git -C /work/billing-api commit -qam 'Rebase totals' && git push --force-with-lease",
    output: "To github.com:acme/billing-api.git\n + d110bd1...f728aa8 main -> main (forced update)",
    results: [pushed(["main"])],
  },
  {
    name: "two commits, then one push",
    command: "git commit -m 'One' && git commit -m 'Two'; git push",
    output: `[main 1a2b3c4] One\n 1 file changed\n[main 5d6e7f8] Two\n 1 file changed\nTo github.com:acme/billing-api.git\n   1a2b3c4..5d6e7f8  main -> main`,
    results: [committed("1a2b3c4"), committed("5d6e7f8"), pushed(["main"])],
  },
];

const antigravity: ReadonlyArray<Case> = [
  {
    name: "gh's progress lines before the URL",
    command: `gh pr create --repo acme/billing-api --base main --head invoice-export --title "Add invoice export" --body "$(cat <<'EOF'
## Summary
Exports invoices.
EOF
)"`,
    output: `Command exited with code 0.

Command output:
Working...

Creating pull request for invoice-export into main in acme/billing-api

Working...
https://github.com/acme/billing-api/pull/135
`,
    results: [opened("Add invoice export", 135)],
  },
];

const edges: ReadonlyArray<Case> = [
  {
    name: "no --title: the PR by its number",
    command: "gh pr create -R acme/billing-api --fill",
    output: GH_CREATE,
    results: [opened(null, 123)],
  },
  {
    name: "a title an expansion writes isn't shown",
    command: `gh pr create --repo=acme/billing-api --title "$(git log -1 --format=%s)" --fill`,
    output: GH_CREATE,
    results: [opened(null, 123)],
  },
  {
    name: "--title= and -t give the title too",
    command: "gh pr create -t 'Round totals' --repo acme/billing-api --fill",
    output: GH_CREATE,
    results: [opened("Round totals", 123)],
  },
  {
    name: "a PR that already exists wasn't opened",
    command: "gh pr create --fill",
    output: `a pull request for branch "invoice-export" into branch "main" already exists:\nhttps://github.com/acme/billing-api/pull/12\n`,
    results: [],
  },
  {
    name: "an up-to-date push, a tag push and a quiet push say nothing",
    command: "git push; git push origin v1.0.0; git push -q",
    output:
      "Everything up-to-date\nTo github.com:acme/billing-api.git\n * [new tag]             v1.0.0 -> v1.0.0",
    results: [],
  },
  {
    name: "nothing to commit",
    command: "git commit -m 'Fix rounding'",
    output: "On branch main\nnothing to commit, working tree clean",
    results: [],
  },
  {
    name: "a dry run did nothing",
    command: "git commit --dry-run && git push -n origin main && gh pr create --dry-run --fill",
    output: `${COMMIT}\n${PUSH_NEW}\n${GH_CREATE}`,
    results: [],
  },
  {
    name: "output that only looks like git's, from a command that isn't git",
    command: "cat notes/release.txt",
    output: `${COMMIT}\n${PUSH_NEW}\n${GH_CREATE}`,
    results: [],
  },
  {
    name: "git and gh named inside quotes or as arguments aren't steps",
    command: `echo "git commit && git push" && rg 'git push' scripts/ && grep -c "gh pr create" notes.md`,
    output: `${COMMIT}\n${PUSH_NEW}\n${GH_CREATE}`,
    results: [],
  },
  {
    name: "a log line with a SHA isn't a commit",
    command: "git commit -m 'Fix' --quiet; git log --oneline -1",
    output: "1a2b3c4 (HEAD -> main) Fix\n[ci] 1a2b3c4 is green",
    results: [],
  },
];

const RELEASE_NOTES = `## 1.2

Invoices export as CSV. See the review:
https://github.com/acme/billing-api/pull/98
`;

/** Output only shaped like a result: each would have read as one before steps were attributed. */
const provenance: ReadonlyArray<Case> = [
  {
    name: "a rejected push stops the chain, so a PR URL in release notes isn't gh's",
    command: "cat docs/releases/v1.2.md && git push && gh pr create --fill",
    output: `${RELEASE_NOTES}${REJECTED}`,
    results: [],
  },
  {
    name: "a PR URL printed after gh failed isn't gh's",
    command: "gh pr create --fill; cat notes.md",
    output: `pull request create failed: GraphQL: No commits between main and invoice-export\n${RELEASE_NOTES}`,
    results: [],
  },
  {
    name: "a PR URL in a repository the push didn't go to isn't gh's",
    command: "git push -u origin invoice-export && gh pr create --fill",
    output: `${PUSH_NEW}\nhttps://github.com/other-org/website/pull/4\n`,
    results: [pushed(["invoice-export"])],
  },
  {
    name: "a PR URL in another repository than --repo isn't gh's",
    command: "gh pr create -R acme/billing-api --fill",
    output: "https://github.com/acme/website/pull/5\n",
    results: [],
  },
  {
    name: "a ref-like line in a commit message before a rejected push isn't a push",
    command: "git log -1 --format=%B && git push",
    output: `Ship the export\n\n * [new branch]      invoice-export -> invoice-export\n${REJECTED}`,
    results: [],
  },
  {
    name: "a ref-like line before a rejected push cut by tail isn't a push",
    command: "git log -1 --format=%B; git push 2>&1 | tail -1",
    output:
      "Ship the export\n\n * [new branch]      invoice-export -> invoice-export\nerror: failed to push some refs to 'github.com:acme/billing-api.git'",
    results: [],
  },
  {
    name: "with two pushes, a report whose To line names neither remote is nobody's",
    command: "git push -q upstream release/2.4 && git push origin invoice-export",
    output:
      "To github.com:acme/billing-api.git\n   4262a06..007b659  invoice-export -> invoice-export",
    results: [],
  },
  {
    name: "an unrecognized step that fails before gh leaves its header and URL unclaimed",
    command: "./scripts/check-release.sh && gh pr create -R acme/billing-api --fill",
    output: `${GH_CREATE}check-release: 2 lint errors\n`,
    results: [],
  },
  {
    name: "a URL whose owner differs from the push's target isn't corroborated",
    command: "git push -u origin invoice-export && gh pr create --fill",
    output: `${PUSH_NEW}\n\nCreating pull request for invoice-export into main in someone-else/billing-api\n\nhttps://github.com/someone-else/billing-api/pull/4\n`,
    results: [pushed(["invoice-export"])],
  },
  {
    name: "a header-shaped line another command printed isn't gh's",
    command: "cat notes/pr.txt; gh pr create -R acme/billing-api --fill",
    output: `${GH_CREATE}pull request create failed: GraphQL: No commits between main and invoice-export\n`,
    results: [],
  },
  {
    name: "gh alone counts its own header, right before the URL, as the repository",
    command: "gh pr create --fill",
    output: GH_CREATE,
    results: [opened(null, 123)],
  },
  {
    name: "gh alone, its header naming another owner than the URL, isn't shown",
    command: "gh pr create --fill",
    output: GH_CREATE.replace("in acme/billing-api", "in mallory/billing-api"),
    results: [],
  },
  {
    name: "gh alone, its only PR URL bare, is shown",
    command: "gh pr create --fill",
    output: "https://github.com/acme/billing-api/pull/123\n",
    results: [opened(null, 123)],
  },
  {
    name: "gh alone, a bare URL whose owner/repo isn't the --repo, isn't shown",
    command: "gh pr create --repo acme/ledger --fill",
    output: "https://github.com/acme/billing-api/pull/123\n",
    results: [],
  },
  {
    name: "a bare PR URL another command printed isn't gh's",
    command: "cat notes/pr-url.txt; gh pr create --fill",
    output:
      "https://github.com/acme/billing-api/pull/123\npull request create failed: GraphQL: No commits between main and invoice-export\n",
    results: [],
  },
  {
    name: "gh alone, two PR URLs in its output, isn't shown",
    command: "gh pr create --fill",
    output:
      "https://github.com/acme/billing-api/pull/122\nhttps://github.com/acme/billing-api/pull/123\n",
    results: [],
  },
  ...["--repo", "-R"].map((flag) => ({
    name: `gh ${flag} naming the repository, two PR URLs in its output, isn't shown`,
    command: `gh pr create ${flag} acme/billing-api --fill`,
    output:
      "https://github.com/acme/billing-api/pull/122\nhttps://github.com/acme/billing-api/pull/123\n",
    results: [],
  })),
  {
    name: "gh piped into a command that isn't a plain filter isn't gh alone",
    command: "gh pr create --fill 2>&1 | sed 's/^/> /'",
    output: "https://github.com/acme/billing-api/pull/123\n",
    results: [],
  },
  {
    name: "gh piped through tail is still gh alone",
    command: "gh pr create --fill 2>&1 | tail -n 1",
    output: "https://github.com/acme/billing-api/pull/123\n",
    results: [opened(null, 123)],
  },
  {
    name: "gh's header and URL agree, but --repo names another repository",
    command: "gh pr create -R acme/ledger --fill",
    output: GH_CREATE,
    results: [],
  },
  {
    name: "gh's header names an Enterprise repository by owner; the URL's host stands",
    command: "gh pr create --fill",
    output: GH_CREATE.replaceAll("github.com", "git.acme.dev"),
    results: [
      {
        kind: "opened",
        title: null,
        number: 123,
        url: "https://git.acme.dev/acme/billing-api/pull/123",
      },
    ],
  },
  {
    name: "a push to upstream, then one to origin into a log: the one report is nobody's",
    command:
      "git push upstream main:release/2.4 && git push origin invoice-export > /tmp/push.log 2>&1",
    output: "To github.com:acme/billing-api.git\n * [new branch]      main -> release/2.4",
    results: [],
  },
  {
    name: "with two pushes, a To line repeating the remote's own location names its push",
    command:
      "git push git@github.com:acme/billing-api.git main:release/2.4 && git push origin invoice-export > /tmp/push.log 2>&1",
    output: "To github.com:acme/billing-api.git\n * [new branch]      main -> release/2.4",
    results: [pushed(["release/2.4"], "git@github.com:acme/billing-api.git")],
  },
  {
    name: "steps read in the order they ran: a push, then a commit",
    command: "git push && git commit -m 'Round totals'",
    output: `To github.com:acme/billing-api.git\n   4262a06..007b659  invoice-export -> invoice-export\n${COMMIT}`,
    results: [pushed(["invoice-export"]), committed("4fbfa4d")],
  },
  {
    name: "GitHub Enterprise: the push and the PR on the same host",
    command: "git push -u origin invoice-export && gh pr create --fill",
    output: `To ghe.example.com:acme/billing-api.git\n * [new branch]      invoice-export -> invoice-export\n\nCreating pull request for invoice-export into main in acme/billing-api\n\nhttps://ghe.example.com/acme/billing-api/pull/7\n`,
    results: [
      pushed(["invoice-export"]),
      {
        kind: "opened",
        title: null,
        number: 7,
        url: "https://ghe.example.com/acme/billing-api/pull/7",
      },
    ],
  },
];

describe("gitResults", () => {
  for (const [harness, cases] of [
    ["claude", claude],
    ["codex", codex],
    ["fx", fx],
    ["antigravity", antigravity],
    ["edge", edges],
    ["provenance", provenance],
  ] as const)
    test.each(cases.map((c) => [c.name, c] as const))(`${harness}: %s`, (_, c) => {
      expect(gitResults(c.command, c.output)).toEqual(c.results);
    });
});

describe("shellScript", () => {
  test.each([
    ["Codex's quoting of a single quote", `/bin/zsh -lc 'echo '"'"'hi'"'"''`, "echo 'hi'"],
    ["a one-word script", "bash -c ls", "ls"],
    ["a script an expansion changes", `bash -c "echo $HOME"`, null],
    ["a script with arguments", `bash -c 'echo $1' _ hi`, null],
    ["a command after the shell's", `bash -c 'bun test' && rm -rf out`, null],
    ["output sent to a file", `bash -c 'bun test' > log`, null],
    ["another program", `rg -c 'bun test'`, null],
    ["a script file", "bash -l check.sh", null],
  ])("%s", (_, command, script) => {
    expect(shellScript(command)).toBe(script);
  });
});
