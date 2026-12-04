# Vulnerabilities

A Workspace's Vulnerabilities and Sweeps on this Host (ADR 0123, ENG-1085; CONTEXT.md: Vulnerability, Open/Fixed/Dismissed, Proved, Reasoned, Sweep). The wire types and the `checkFix` rule are in `packages/protocol/src/vulnerabilities.ts`; the status rules are modelled in `packages/spec/vulnerabilities.qnt`.

## Layout

- `commands.ts`: what the decider is asked (`VulnerabilityCommand`) and by whom (`VulnerabilityCaller`: `User`, `Agent` with its Harness and Model, `Daemon`). The entry point names the caller; it is never input.
- `decider.ts`: `decide(book, caller, command)`, pure. It answers events or a `VulnerabilityRefused { code, message, fix }`.
- `fingerprint.ts`: the fingerprints a new record is matched against: `v1:t:` from the CWE, the first location without its lines and the title's words, and `v1:c:` from the quoted code with whitespace collapsed.
- `service.ts`: `Vulnerabilities`. `command` decides under the store's commit lock against the Workspace's book and commits with the command id, so a retry applies once; `agent` resolves a session to its Workspace, Harness and Model; `book` and `watch` read; `linkFinding` links a Risk Finding, for the Daemon and the user.
- `rpc.ts`: the handlers of `vulnerabilities.list`, `read`, `watch`, `dismiss`, `reopen` and `merge` (capability `vulnerabilities`; `client` Grant, user-gated, reads included).
- `../store/vulnerabilities.ts`: the book (`VulnerabilityBook`) and its fold; `../store/vulnerabilityRows.ts`: its tables. `../mcp/tools/vulnerabilities.ts`: the agent tools.

## Rules

| Rule | Where |
|---|---|
| Ids are `V-<n>` and `S-<n>` per Workspace, in the order recorded; a merged-away record keeps its id and points at the one it joined, so an id is never reused. | `record`, `startSweep`; `resolveVulnerability` |
| Only an Agent Session sweeps and records, inside its one running Sweep (`E-AGENT-ONLY`, `E-NO-SWEEP`, `E-SWEEP-RUNNING`). | `agentOnly`, `sweepOf` |
| A record whose fingerprint matches a listed one, or that names `known`, is that Vulnerability found again: the Sweep is credited with its own Severity, and the Vulnerability ranks by the highest. | `record`, fold `found` |
| A fix is stamped with the calling session's Harness and Model and never changes the status. | `update` |
| Fixed only at `sweep_finish`, for an Open Vulnerability the Sweep no longer finds, when `checkFix` is `verified`: a fix stands (recorded since a Sweep last found it), the Sweep is numbered after every standing fix, and it ran on another Harness or Model than each. | `finishSweep`, `checkFix` |
| A Sweep that finds a Fixed one makes it Open; a Dismissed one stays Dismissed and the Sweep is credited. A Fixed one never reopens by hand (`E-FIXED`). | fold `found`, `reopen` |
| Only the user dismisses and reopens (`E-USER-ONLY`), an Open one (`E-NOT-OPEN`), with a reason. An agent proposes with `proposeDismissal`. | `dismiss`, `reopen`, `rpc.ts` `userOf` |
| The user or an agent merges two records of one flaw. The result is Open if either was, and holds both records' fingerprints, credits, evidence, locations, fixes and links. | `merge`, fold `merged` |
| A Risk Finding of the same Workspace linked to an Open or Fixed Vulnerability points at it and takes its Severity, in one commit, through `RiskFindingLinked`, which changes those two fields only. Never by an agent (`E-REVIEWER-ONLY`): it could lower a Finding on its own change by recording a Low Vulnerability and linking it. | `linkFinding`, `store/review.ts` |

Texts are capped where they enter (`VULNERABILITY_LIMITS`), since every Workspace's book is held in the read model.

## Limits

- A linked Risk Finding takes the Severity the Vulnerability has when linked; a later Sweep raising it does not reach the Finding (ENG-1096).
- The user records nothing by hand yet: a Vulnerability enters through an agent's Sweep.
- Nothing calls `linkFinding` yet: the Reviewer does not link on its own (ENG-1095), and no RPC lets the user link.
- `rpc.ts` answers for this Host's store only. The agent tools need the Daemon that holds the session.
