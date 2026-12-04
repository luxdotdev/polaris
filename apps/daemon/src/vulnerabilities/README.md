# Vulnerabilities

A Workspace's Vulnerabilities and Sweeps on this Host (ADR 0123, ENG-1085; CONTEXT.md: Vulnerability, Open/Fixed/Dismissed, Proved, Reasoned, Sweep). The wire types and the `checkFix` rule are in `packages/protocol/src/vulnerabilities.ts`; the status rules are modelled in `packages/spec/vulnerabilities.qnt`.

## Layout

- `commands.ts`: what the decider is asked (`VulnerabilityCommand`) and by whom (`VulnerabilityCaller`: `User`, `Agent` with its Harness and Model, `Daemon`). The entry point names the caller; it is never input.
- `decider.ts`: `decide(book, caller, command)`, pure. It answers events or a `VulnerabilityRefused { code, message, fix }`.
- `fingerprint.ts`: the fingerprints a new record is matched against: `v1:t:` from the CWE, the first location without its lines and the title's words, and `v1:c:` from the quoted code with whitespace collapsed.
- `service.ts`: `Vulnerabilities`. `command` decides under the store's commit lock against the Workspace's book and commits with the command id, so a retry applies once; `agent` resolves a session to its Workspace, Harness and Model; `book` and `watch` read; `linkFinding` links a Risk Finding, for the Daemon and the user.
- `import/`: a scanner's report as one Sweep (ENG-1087). `read.ts` reads it from the Host: no symlink at the path, the scan directory's files or `exports`, each file a regular one under 32 MiB pinned by inode, and for an agent each file's real path under its roots (its working directory, its Workspace, the Codex Security scans). `sarif.ts` (`sarifSchema.ts`) and `codexSecurity.ts` parse it whole into an `ImportedReport`; `mapping.ts` maps Severity and dismissal reasons; `decide.ts` is the decider's `Import`.
- `rpc.ts`: the handlers of `vulnerabilities.list`, `read`, `watch`, `dismiss`, `reopen`, `merge` and `import` (capability `vulnerabilities`; `client` Grant, user-gated, reads included).
- `../store/vulnerabilities.ts`: the book (`VulnerabilityBook`) and its fold; `../store/vulnerabilityRows.ts`: its tables. `../mcp/tools/vulnerabilities.ts`: the agent tools.

## Rules

| Rule | Where |
|---|---|
| Ids are `V-<n>` and `S-<n>` per Workspace, in the order recorded; a merged-away record keeps its id and points at the one it joined, so an id is never reused. | `record`, `startSweep`; `resolveVulnerability` |
| Only an Agent Session sweeps and records, inside its one running Sweep (`E-AGENT-ONLY`, `E-NO-SWEEP`, `E-SWEEP-RUNNING`). | `agentOnly`, `sweepOf` |
| A record whose fingerprint matches a listed one, or that names `known`, is that Vulnerability found again: the Sweep is credited with its own Severity, and the Vulnerability ranks by the highest. A Sweep credited twice (a second record, or a merge of two of its records) keeps the higher Severity, so no record or merge lowers one. | `record`, fold `found`, `joinCredits` |
| A fix is stamped with the calling session's Harness and Model and never changes the status. The Model is the one the session is set to run on, or null when that names none (unset, `default`, `auto`): no driver reports the Model a session ran on (ENG-1099). | `update`, `service.ts` `agent` |
| Fixed only at `sweep_finish`, for an Open Vulnerability the Sweep no longer finds, when `checkFix` is `verified`: a fix stands (recorded since a Sweep last found it), the Sweep is numbered after every standing fix, and it is independent of each. Independent is another Harness, or on one Harness two Models known to be distinct (`compareModels`): an unknown Model, an alias (`opus`) or a name that says the other (`claude-opus-5-5-20261101`) never is. | `finishSweep`, `checkFix` |
| A find reopens a Fixed one only from a Sweep started after the Sweep that made it Fixed (`reopensFixed`); an earlier Sweep's late record is credited and leaves it Fixed. A Dismissed one stays Dismissed and the Sweep is credited. A Fixed one never reopens by hand (`E-FIXED`). The decider says so in `VulnerabilityFound.reopens`; the fold only applies it. | `record`, `reopen` |
| Only the user dismisses and reopens (`E-USER-ONLY`), an Open one (`E-NOT-OPEN`), with a reason. An agent proposes with `proposeDismissal`. | `dismiss`, `reopen`, `rpc.ts` `userOf` |
| The user or an agent merges two records of one flaw; the kept one holds both records' fingerprints, credits, evidence, locations, fixes and links. Records of one status merge freely. Otherwise a merge changes a status only as a reopening would: a Dismissed one merges with another status for the user alone (`E-USER-ONLY`), and the result is Open; an Open and a Fixed one merge only when a Sweep started after the fix was confirmed found the Open one (`E-FIXED`), and the result is Open; a Dismissed and a Fixed one never merge (`E-NOT-OPEN`). The decider says so in `VulnerabilitiesMerged.reopens`. Two Fixed records merged keep the later of their confirming Sweeps as `fixedBy`, so no Sweep that started before either was confirmed reopens the result. | `merge`, `mergeReopens`, fold `merged` |
| A Risk Finding of the same Workspace linked to an Open or Fixed Vulnerability points at it and takes its Severity, in one commit, through `RiskFindingLinked`, which changes those two fields only. Never by an agent (`E-REVIEWER-ONLY`): it could lower a Finding on its own change by recording a Low Vulnerability and linking it. | `linkFinding`, `store/review.ts` |
| An import (`Import`) is one finished Sweep in one commit, by the user (`vulnerabilities.import`) or an agent (`vulnerabilities_import`), never the Daemon. Its runner is the scanner, no Harness: it records, credits and reopens a Fixed one it finds as any Sweep, and confirms no fix (`checkFix` answers `imported`). A report with the `digest` of one imported before decides nothing. A complete report no longer finds the Open ones an earlier import of the same tool, category and format found and it lacks, and any SARIF result marked `absent`; a partial Codex Security scan says nothing of absences. A suppression (SARIF, accepted) dismisses an Open one for the user, with `Dismissal.imported` naming the tool and justification, and is a proposal for an agent. An unreadable, oversized (32 MiB a file, 5000 results, 1000 records) or malformed report is refused whole (`E-IMPORT`). | `import/decide.ts`, `import/read.ts` |
| Severity of a result: GitHub's `security-severity` bands (9.0 Critical, 7.0 High, 4.0 Medium, else Low), then the tool's word (`properties.severity`), then the level (`error` High, `warning` or none Medium, `note` and `none` Low). A suppression's justification names GitHub's reason (false positive, used in tests, won't fix, accepted risk) or Mitigated; Won't fix when it names none. Fingerprints: each `partialFingerprints` and `fingerprints` entry keyed by tool and rule, Codex Security's `codexSecurity/v1` as its own so its `findings.json` and SARIF agree, and V1's `v1:c:` from a quoted snippet; with none, the rule, location, snippet and message. | `import/mapping.ts`, `import/sarif.ts` |

Texts are capped where they enter (`VULNERABILITY_LIMITS`), since every Workspace's book is held in the read model.

## Limits

- Two sessions on one Harness confirm each other's fixes only when both run on a named, versioned Model. Claude Code sessions are set to aliases, so today a Claude Code fix is confirmed from another Harness (ENG-1099).
- A Sweep keeps the Model its session had when it started, even if the session's Model changes while it runs (ENG-1099).
- A linked Risk Finding takes the Severity the Vulnerability has when linked; a later Sweep raising it does not reach the Finding (ENG-1096).
- The user records nothing by hand yet: a Vulnerability enters through an agent's Sweep.
- Nothing calls `linkFinding` yet: the Reviewer does not link on its own (ENG-1095), and no RPC lets the user link.
- An import's noLongerFound counts records an earlier import of the same analysis found anywhere, not only in the files the report covers.
- A suppression found again on a record the user reopened dismisses it again, from the user's next import of a new report.
- `rpc.ts` answers for this Host's store only. The agent tools need the Daemon that holds the session.
