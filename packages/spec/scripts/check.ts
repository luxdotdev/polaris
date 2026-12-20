#!/usr/bin/env bun
/**
 * Runs every check of the Quint spec (CI's `spec` and `spec-simulate` jobs split it with --part).
 *
 *   bun run spec                      typecheck, scenario tests, simulator
 *   bun run spec -- --samples 20000   a longer simulation
 *   bun run spec -- --verify          also Apalache (`quint verify`, needs Java 17+)
 *   bun run spec -- --verify --steps 5
 *   bun run spec -- --part checks     typecheck and scenario tests only (CI's `spec` job)
 *   bun run spec -- --part simulate   simulator runs only (CI's `spec-simulate` job)
 *
 * The simulator runs with a fixed seed, so a run is reproducible and the
 * witness counts below are stable; change `--seed` to explore elsewhere.
 */
import { join } from "node:path";
import {
  CONSTELLATION_WITNESSES,
  FEED_WITNESSES,
  FINDINGS,
  MUTANTS,
  REMOVAL_WITNESSES,
  REVIEW_WITNESSES,
  STOP_WITNESSES,
  UNSEEN_WITNESSES,
  WITNESSES,
} from "./expectations/index.ts";

const args = process.argv.slice(2);

const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);

  return at === -1 ? fallback : (args[at + 1] ?? fallback);
};

const samples = option("samples", "3000");

const steps = option("steps", "4");

const seed = option("seed", "0x5eed");

const verify = args.includes("--verify");

const part = option("part", "all");

if (!["all", "checks", "simulate"].includes(part)) {
  console.log(`--part must be all, checks or simulate, not ${part}`);
  process.exit(2);
}

/** Simulator and Apalache runs belong to `simulate`; typecheck and `quint test` to `checks`. */

const inPart = (command: string | undefined) =>
  part === "all" || (part === "simulate") === (command === "run" || command === "verify");

const dir = join(import.meta.dir, "..");

const quint = join(dir, "node_modules", ".bin", "quint");

let failed = false;

const run = (label: string, argv: ReadonlyArray<string>, expectFailure = false) => {
  if (!inPart(argv[0])) return "";

  const started = performance.now();

  const result = Bun.spawnSync([quint, ...argv], { cwd: dir, stdout: "pipe", stderr: "pipe" });

  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  const output = `${result.stdout.toString()}${result.stderr.toString()}`;

  const ok = expectFailure ? result.exitCode !== 0 : result.exitCode === 0;

  console.log(`${ok ? "✓" : "✗"} ${label} (${seconds}s)`);

  const summary = output
    .split("\n")
    .filter((line) => /^\[(ok|violation)\]|witnessed in|passing|failing|failed/.test(line.trim()));

  for (const line of summary) console.log(`    ${line.trim()}`);

  if (!ok) {
    failed = true;

    if (expectFailure) {
      console.log("    expected a violation (a fixed finding's mutant) but found none");
    } else {
      console.log(output);
    }
  }

  return output;
};

run("typecheck polaris.qnt", ["typecheck", "polaris.qnt"]);

run("Polaris Subagent child Stop scenarios", ["test", "child-stop.qnt"]);

run("Polaris Subagent child Stop safety", [
  "run",
  "child-stop.qnt",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("Polaris Subagent report scenarios", ["test", "subagent-reports.qnt"]);

run("Polaris Subagent report safety", [
  "run",
  "subagent-reports.qnt",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("Fork permission-mode scenarios", ["test", "polaris.qnt", "--main=fork_permission_mode"]);

run("Shared Memory privacy scenarios", ["test", "polaris.qnt", "--main=shared_memory_privacy"]);

run("Argv permission-mode scenarios", ["test", "polaris.qnt", "--main=argv_permission_mode"]);

run("Session Grant and Starter budget scenarios", ["test", "polaris.qnt", "--main=session_grants"]);

run("Session Grant and Starter budget safety", [
  "run",
  "polaris.qnt",
  "--main=session_grants",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("Schedule firing scenarios", ["test", "polaris.qnt", "--main=schedules"]);

run("Schedule firing safety", [
  "run",
  "polaris.qnt",
  "--main=schedules",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("Schema Diff attribution scenarios", ["test", "polaris.qnt", "--main=data_snapshots"]);

run("Schema Diff attribution safety", [
  "run",
  "polaris.qnt",
  "--main=data_snapshots",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("Inspector attach approval scenarios", ["test", "polaris.qnt", "--main=profile_attach"]);

run("Inspector attach approval safety", [
  "run",
  "polaris.qnt",
  "--main=profile_attach",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("Polaris Subagent approval scenarios", ["test", "subagent-approvals.qnt"]);

run("Polaris Subagent approval safety", [
  "run",
  "subagent-approvals.qnt",
  "--invariant=safety",
  `--max-samples=${samples}`,
  `--seed=${seed}`,
]);

run("Data approval scenarios", ["test", "polaris.qnt", "--main=data_approvals"]);

run("Data approval safety", [
  "run",
  "polaris.qnt",
  "--main=data_approvals",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("Data write scenarios", ["test", "polaris.qnt", "--main=data_writes"]);

run("Data write safety", [
  "run",
  "polaris.qnt",
  "--main=data_writes",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

for (const mutant of ["default", "once", "cards"]) {
  const main = `data_approvals_${mutant}_mutant`;
  run(`Data approval ${mutant} regression witness`, ["test", "polaris.qnt", `--main=${main}`]);
  run(
    `Data approval ${mutant} mutant violates safety`,
    [
      "run",
      "polaris.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=60",
      `--seed=${seed}`,
    ],
    true
  );
}

run("Computer use scenarios", ["test", "polaris.qnt", "--main=computer_use"]);

const computerUse = run("Computer use safety", [
  "run",
  "polaris.qnt",
  "--main=computer_use",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
  "--verbosity=1",
  "--witnesses",
  "witnessActed",
  "witnessHeadedActed",
  "witnessInUse",
  "witnessAlwaysRemoved",
]);

if (/was witnessed in 0 trace/.test(computerUse)) {
  failed = true;
  console.log("✗ a computer use witness was never reached: the simulation no longer covers it");
}

for (const mutant of ["headed", "lock", "removed"]) {
  const main = `computer_use_${mutant}_mutant`;
  run(`Computer use ${mutant} regression witness`, ["test", "polaris.qnt", `--main=${main}`]);
  run(
    `Computer use ${mutant} mutant violates safety`,
    [
      "run",
      "polaris.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=60",
      `--seed=${seed}`,
    ],
    true
  );
}

run("Computer use request scenarios", ["test", "polaris.qnt", "--main=computer_use_request"]);

const computerUseRequest = run("Computer use request safety", [
  "run",
  "polaris.qnt",
  "--main=computer_use_request",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
  "--verbosity=1",
  "--witnesses",
  "witnessReopened",
  "witnessNotNow",
]);

if (/was witnessed in 0 trace/.test(computerUseRequest)) {
  failed = true;
  console.log(
    "✗ a computer use request witness was never reached: the simulation no longer covers it"
  );
}

for (const mutant of ["reopen", "allow"]) {
  const main = `computer_use_request_${mutant}_mutant`;
  run(`Computer use request ${mutant} regression witness`, [
    "test",
    "polaris.qnt",
    `--main=${main}`,
  ]);
  run(
    `Computer use request ${mutant} mutant violates safety`,
    [
      "run",
      "polaris.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=60",
      `--seed=${seed}`,
    ],
    true
  );
}

run("typecheck polaris_test.qnt", ["typecheck", "polaris_test.qnt"]);

run("typecheck worker-admission.qnt", ["typecheck", "worker-admission.qnt"]);

run("Worker admission scenarios", ["test", "worker-admission.qnt", "--main=worker_admission_test"]);

run("Worker admission safety", [
  "run",
  "worker-admission.qnt",
  "--main=worker_admission",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck user-access.qnt", ["typecheck", "user-access.qnt"]);

run("User access scenarios", ["test", "user-access.qnt", "--main=user_access_test"]);

run("User access safety", [
  "run",
  "user-access.qnt",
  "--main=user_access",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("typecheck web-app-access.qnt", ["typecheck", "web-app-access.qnt"]);

const admissionBugs = ["key", "passkey", "stale", "expiry", "initial", "removal", "ack"];

const browserBugs = ["unlink", "idle", "rebind", "ceremony", "disable", "tombstone"];

for (const bug of ["", ...admissionBugs, ...browserBugs]) {
  const main = bug ? `web_app_access_${bug}_mutant` : "web_app_access";
  const label = bug ? `Web App access ${bug} mutant` : "Web App access";
  const scenarios = bug ? main : "web_app_access_test";
  run(`${label} scenarios`, ["test", "web-app-access.qnt", `--main=${scenarios}`]);

  const output = run(
    `${label} ${bug ? "violates safety" : "safety"}`,
    [
      "run",
      "web-app-access.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=30",
      `--seed=${seed}`,
    ],
    Boolean(bug)
  );

  if (bug && inPart("run") && !output.includes("[violation]")) failed = true;
}

run("typecheck constellations.qnt", ["typecheck", "constellations.qnt"]);

run("fx Worker permission scenarios", [
  "test",
  "constellations.qnt",
  "--main=constellation_fx_startup",
]);

run("typecheck constellations_test.qnt", ["typecheck", "constellations_test.qnt"]);

run("typecheck file-edits.qnt", ["typecheck", "file-edits.qnt"]);

run("file operation recovery scenarios", ["test", "file-edits.qnt", "--main=file_edits_test"]);

run("file operation recovery simulation", [
  "run",
  "file-edits.qnt",
  "--main=file_edits",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck tree-edits.qnt", ["typecheck", "tree-edits.qnt"]);

run("tree recovery scenarios", ["test", "tree-edits.qnt", "--main=tree_edits_test"]);

run("tree descendant guards", ["test", "tree-edits.qnt", "--main=tree_descendants_test"]);

run("tree recovery safety", [
  "run",
  "tree-edits.qnt",
  "--main=tree_edits",
  "--invariants",
  "safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${option("seed", "31")}`,
  "--verbosity=1",
]);

run("typecheck resource receipts", ["typecheck", "resource-receipts.qnt"]);

run("resource receipt scenarios", ["test", "resource-receipts.qnt", "--main=resource_receipts"]);

run("resource receipt simulation", [
  "run",
  "resource-receipts.qnt",
  "--main=resource_receipts",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck language identity", ["typecheck", "language-identity.qnt"]);

run("language identity scenarios", [
  "test",
  "language-identity.qnt",
  "--main=language_identity_test",
]);

run("language identity simulation", [
  "run",
  "language-identity.qnt",
  "--main=language_identity",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck extensions.qnt", ["typecheck", "extensions.qnt"]);

run("typecheck RPC admission", ["typecheck", "rpc-admission.qnt"]);

run("RPC admission scenarios", ["test", "rpc-admission.qnt", "--main=rpc_admission_test"]);

run("RPC admission safety", [
  "run",
  "rpc-admission.qnt",
  "--main=rpc_admission",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=40",
  `--seed=${seed}`,
]);

run("Extension scenarios", ["test", "extensions.qnt", "--main=extensions_test"]);

run("Extension safety", [
  "run",
  "extensions.qnt",
  "--main=extensions",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=40",
  `--seed=${seed}`,
  "--witnesses",
  "witnessScoped",
  "witnessRefused",
  "witnessRevokedClosed",
]);

run("typecheck shares.qnt", ["typecheck", "shares.qnt"]);

run("Shares and Comments scenarios", ["test", "shares.qnt", "--main=shares"]);

const shares = run("Shares and Comments safety", [
  "run",
  "shares.qnt",
  "--main=shares",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=40",
  `--seed=${seed}`,
  "--verbosity=1",
  "--witnesses",
  "witnessOutside",
  "witnessNotGranted",
  "witnessSentByAnother",
  "witnessTeammateTurn",
  "witnessTeammateAnswered",
  "witnessTeammateNeedsYou",
]);

if (/was witnessed in 0 trace/.test(shares)) {
  failed = true;
  console.log("✗ a Shares witness was never reached: the simulation no longer covers it");
}

for (const mutant of ["unscoped", "resend", "remember", "commenters", "revert"]) {
  const main = `shares_${mutant}_mutant`;
  run(`Shares ${mutant} regression witness`, ["test", "shares.qnt", `--main=${main}`]);
  run(
    `Shares ${mutant} mutant violates safety`,
    [
      "run",
      "shares.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=40",
      `--seed=${seed}`,
    ],
    true
  );
}

run("typecheck turn-queue.qnt", ["typecheck", "turn-queue.qnt"]);

run("Queued Turns scenarios", ["test", "turn-queue.qnt", "--main=turn_queue"]);

const turnQueue = run("Queued Turns safety", [
  "run",
  "turn-queue.qnt",
  "--main=turn_queue",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=40",
  `--seed=${seed}`,
  "--verbosity=1",
  "--witnesses",
  "witnessTwoAuthorsRan",
  "witnessCancelledByOwner",
  "witnessCancelRefused",
  "witnessDropped",
  "witnessFull",
  "witnessBarred",
  "witnessPaused",
  "witnessResumed",
]);

if (/was witnessed in 0 trace/.test(turnQueue)) {
  failed = true;
  console.log("✗ a Queued Turns witness was never reached: the simulation no longer covers it");
}

for (const mutant of ["lifo", "cancel", "keeps", "barred", "interrupt"]) {
  const main = `turn_queue_${mutant}_mutant`;
  run(`Queued Turns ${mutant} regression witness`, ["test", "turn-queue.qnt", `--main=${main}`]);
  run(
    `Queued Turns ${mutant} mutant violates safety`,
    [
      "run",
      "turn-queue.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=40",
      `--seed=${seed}`,
    ],
    true
  );
}

run("typecheck vulnerabilities.qnt", ["typecheck", "vulnerabilities.qnt"]);

run("Vulnerabilities scenarios", ["test", "vulnerabilities.qnt", "--main=vulnerabilities"]);

const vulnerabilities = run("Vulnerabilities safety", [
  "run",
  "vulnerabilities.qnt",
  "--main=vulnerabilities",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
  "--verbosity=1",
  "--witnesses",
  "witnessFixed",
  "witnessFoundAgain",
  "witnessDismissedFound",
  "witnessReopened",
  "witnessUnknownModel",
  "witnessSameModel",
  "witnessLateFind",
  "witnessMerged",
  "witnessMergeReopened",
  "witnessDisagreement",
  "witnessImportLeftOpen",
  "witnessImportReopened",
  "witnessLeadDismissed",
  "witnessLeadAfterHandOver",
  "witnessLeadDismissalReopened",
]);

if (/was witnessed in 0 trace/.test(vulnerabilities)) {
  failed = true;
  console.log("✗ a Vulnerabilities witness was never reached: the simulation no longer covers it");
}

const VULNERABILITY_MUTANTS = [
  "same_runner",
  "no_fix",
  "agent_dismisses",
  "find_reopens",
  "unknown_model",
  "merge",
  "last_credit",
  "any_find",
  "import_confirms",
  "lead_scope",
  "lead_reopen",
  "former_lead",
  "lead_own_sweep",
  "lead_any_credit",
  "lead_former_sweep",
  "lead_other_loop",
  "loop_own_only",
];

for (const mutant of VULNERABILITY_MUTANTS) {
  const main = `vulnerabilities_${mutant}_mutant`;
  run(`Vulnerabilities ${mutant} regression witness`, [
    "test",
    "vulnerabilities.qnt",
    `--main=${main}`,
  ]);
  run(
    `Vulnerabilities ${mutant} mutant violates safety`,
    [
      "run",
      "vulnerabilities.qnt",
      `--main=${main}`,
      "--invariant=safety",
      `--max-samples=${samples}`,
      "--max-steps=30",
      `--seed=${seed}`,
    ],
    true
  );
}

// Too deep for the random simulation (unfound in 200000 traces): its scenario alone shows it.
run("Vulnerabilities merge_sweep regression witness", [
  "test",
  "vulnerabilities.qnt",
  "--main=vulnerabilities_merge_sweep_mutant",
]);

run("typecheck languages.qnt", ["typecheck", "languages.qnt"]);

run("language contract scenarios", ["test", "languages.qnt", "--main=languages_test"]);

run("language contract safety", [
  "run",
  "languages.qnt",
  "--main=languages",
  "--invariants",
  "safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck language-host-state.qnt", ["typecheck", "language-host-state.qnt"]);

run("Host state snapshot scenarios", [
  "test",
  "language-host-state.qnt",
  "--main=language_host_state_test",
]);

run("Host state snapshot safety", [
  "run",
  "language-host-state.qnt",
  "--main=language_host_state",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck language-logs.qnt", ["typecheck", "language-logs.qnt"]);

run("language log scenarios", ["test", "language-logs.qnt", "--main=language_logs_test"]);

run("language log safety", [
  "run",
  "language-logs.qnt",
  "--main=language_logs",
  "--invariants",
  "safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck sql-dialect.qnt", ["typecheck", "sql-dialect.qnt"]);

run("SQL dialect scenarios", ["test", "sql-dialect.qnt", "--main=sql_dialect_test"]);

run("SQL dialect simulation", [
  "run",
  "sql-dialect.qnt",
  "--main=sql_dialect",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("typecheck python-environment.qnt", ["typecheck", "python-environment.qnt"]);

run("Python interpreter scenarios", [
  "test",
  "python-environment.qnt",
  "--main=python_environment_test",
]);

run("Python interpreter simulation", [
  "run",
  "python-environment.qnt",
  "--main=python_environment",
  "--invariant=safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("typecheck language-runtime.qnt", ["typecheck", "language-runtime.qnt"]);

run("language runtime scenarios", ["test", "language-runtime.qnt", "--main=language_runtime_test"]);

run("language runtime safety", [
  "run",
  "language-runtime.qnt",
  "--main=language_runtime",
  "--invariants",
  "safety",
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
]);

run("typecheck worktree_setup.qnt", ["typecheck", "worktree_setup.qnt"]);

run("worktree setup scenarios", ["test", "worktree_setup.qnt", "--main=worktree_setup_test"]);

run("Session input queue scenarios", [
  "test",
  "worktree_setup.qnt",
  "--main=session_input_queue_test",
]);

run("Session input queue safety", [
  "run",
  "worktree_setup.qnt",
  "--main=session_input_queue",
  "--invariant=safety",
  "--max-samples=3000",
  "--max-steps=60",
]);

run("worktree setup safety", [
  "run",
  "worktree_setup.qnt",
  "--main=worktree_setup",
  "--invariants",
  "safety",
  `--max-samples=${samples}`,
  "--max-steps=30",
  `--seed=${seed}`,
]);

run("typecheck delivery_relay_test.qnt", ["typecheck", "delivery_relay_test.qnt"]);

run("Delivery relay scenarios", ["test", "delivery_relay_test.qnt", "--main=delivery_relay_test"]);

run("Constellation scenarios", ["test", "constellations_test.qnt", "--main=constellations_test"]);

run("Constellation property probes", [
  "test",
  "constellations_test.qnt",
  "--main=constellations_property_test",
]);

run("scenario tests", ["test", "polaris_test.qnt", "--main=polaris_test"]);

for (const n of [1, 2, 3, 4, 5]) {
  run(`scenario tests (finding ${n}, before its fix)`, [
    "test",
    "polaris_test.qnt",
    `--main=polaris_finding${n}_test`,
  ]);
}

const simulate = (
  main: string,
  invariants: ReadonlyArray<string>,
  witnesses: ReadonlyArray<string> = [],
  file = "polaris.qnt",
  step = "step"
) => [
  "run",
  file,
  `--main=${main}`,
  `--step=${step}`,
  "--invariants",
  ...invariants,
  `--max-samples=${samples}`,
  "--max-steps=60",
  `--seed=${seed}`,
  "--verbosity=1",
  ...(witnesses.length > 0 ? ["--witnesses", ...witnesses] : []),
];

/** Simulate `main` against `safety` and fail if a witness is never reached. */

const simulateWitnessed = (
  main: string,
  witnesses: ReadonlyArray<string>,
  file = "polaris.qnt",
  step = "step"
) => {
  const label = step === "step" ? main : `${main} (${step})`;

  const simulated = run(
    `simulate ${label}: safety, ${samples} traces of up to 60 steps`,
    simulate(main, ["safety"], witnesses, file, step)
  );

  for (const witness of witnesses) {
    if (new RegExp(`${witness} was witnessed in 0 trace`).test(simulated)) {
      failed = true;

      console.log(`✗ ${witness} was never reached: the simulation no longer covers it`);
    }
  }
};

simulateWitnessed("current", WITNESSES);

simulateWitnessed("review", REVIEW_WITNESSES);

simulateWitnessed("removal", REMOVAL_WITNESSES);

simulateWitnessed("stop", STOP_WITNESSES, "polaris.qnt", "stopStep");

simulateWitnessed("current", FEED_WITNESSES, "polaris.qnt", "feedStep");

simulateWitnessed("unseen", UNSEEN_WITNESSES);

for (const { step, witnesses } of CONSTELLATION_WITNESSES)
  simulateWitnessed("current_constellations", witnesses, "constellations.qnt", step);

simulateWitnessed(
  "constellation_delivery_relay",
  ["witnessReconnectAck", "witnessRetry"],
  "constellations.qnt"
);

// The mutants: the simulator must still find each finding, or `safety` no longer guards it.

for (const finding of FINDINGS) {
  run(
    `simulate ${finding.main}: ${finding.invariant} is violated (${finding.what})`,
    simulate(finding.main, [finding.invariant]),
    true
  );
}

run("scenario tests (feed fresh-once mutant, ENG-1479)", [
  "test",
  "polaris_test.qnt",
  "--main=polaris_feed_fresh_once_test",
]);

run("scenario tests (Unseen recommits mutant)", [
  "test",
  "polaris_test.qnt",
  "--main=polaris_unseen_recommits_test",
]);

for (const mutant of MUTANTS) {
  run(
    `simulate ${mutant.main}: ${mutant.invariant} is violated (${mutant.what})`,
    simulate(mutant.main, [mutant.invariant], [], "polaris.qnt", mutant.step),
    true
  );
}

if (verify) {
  run(`verify small with Apalache: safety, up to ${steps} steps`, [
    "verify",
    "polaris.qnt",
    "--main=small",
    "--invariants",
    "safety",
    `--max-steps=${steps}`,
    "--verbosity=1",
  ]);
}

process.exit(failed ? 1 : 0);
