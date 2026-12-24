/** Rollback previews and guarded commits share the Query pool's cancellation and timeout boundary. */
import type { TransactionSQL } from "bun";
import { DataError, type DataValue } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import {
  bindValues,
  configure,
  executeTransaction,
  knownCredentials,
  agentStatement,
  type Active,
  type ReadInput,
} from "./execution.ts";
import type { DataPools } from "./pools.ts";
import { queryError } from "./queryError.ts";
import { writePlan, writeError, updatedColumns } from "./writeSql.ts";
import { writeTable, type WriteTable } from "./writeTable.ts";
import { editStatements, type EditInput } from "./writeEdits.ts";
import { checkEdits, readWritten, refuseFloatKeys } from "./writeEditCheck.ts";
import type { LexicalMode } from "./guard.ts";
import { cappedPreview } from "./writeDisplay.ts";
import { writeParams, credentialTable, definesRoutine, literalRanges } from "./writeRedaction.ts";
import { approvalText, hiddenParams } from "./writeApprovalText.ts";
import {
  unverifiedTriggers,
  verifyTriggerAccess,
  writePreflight,
  type WritePreflight,
} from "./writePreflight.ts";
import {
  afterRows,
  changesOf,
  checkPreviewKeys,
  fenced,
  insertEvidence,
  lockRows,
  names,
  returning,
  shownRows,
  whereParams,
  writtenDigests,
  type Param,
  type ShownRows,
} from "./writeProof.ts";
import { identityRows, insertedPreview, rawIdentity } from "./writeRows.ts";
import { varying } from "./writeVarying.ts";
import { serverEngine } from "./engine.ts";

type Plan = ReturnType<typeof writePlan>;

export interface WriteInput extends Omit<ReadInput, "limit" | "catalogText"> {
  dryRun: boolean;
  signal?: AbortSignal;
  expected?: number;
  expectedIdentity?: string | undefined;
  expectedChanges?: string | undefined;
  previewed?: boolean | undefined;
}

export interface WritePreview {
  affected: number;
  previewed?: boolean | undefined;
  identity?: string;
  /** A digest of the rows' values before and after. */
  changes?: string;
  columns: string[];
  before: DataValue[][];
  after: DataValue[][];
  note: string;
  params?: DataValue[];
  /** What the approval shows; only a dry run has one. */
  statement?: ReturnType<typeof approvalStatement>;
  redactedCells?: Array<{ row: number; column: number; changed: boolean }>;
  databaseFilledColumns?: string[];
  previewFacts?: { capped: boolean; truncated: boolean; readByKey: boolean; sequences: boolean };
  target?: { schema: string; table: string };
}

/** Ends a finished preview's transaction; Polaris's own error, so every caller gets it unchanged. */
const rolledBack = () => writeError("Data preview rolled back");

export { cappedPreview } from "./writeDisplay.ts";

function checkUpdatedKey(
  input: WriteInput,
  plan: Plan,
  table: WriteTable | undefined,
  mode: LexicalMode
) {
  if (!table) return;

  if (
    plan.keyword === "UPDATE" &&
    updatedColumns(plan.sql, mode).some((column) =>
      table.primaryKey.some((key) =>
        input.source.engine === "mysql"
          ? key.toLowerCase() === column.toLowerCase()
          : key === column
      )
    )
  )
    throw writeError(
      "Changing primary keys cannot be previewed by the original key.",
      "Change primary keys through a migration or the app's own code, not execute."
    );
}

const drifted = (message: string) =>
  writeError(
    `${message} The transaction was rolled back.`,
    "Preview the changed data and request approval again."
  );

function checkDrift(input: WriteInput, affected: number, identity: string | undefined) {
  if (input.expected !== undefined && input.expected !== affected)
    throw drifted(`The write affected ${affected} rows; the dry run affected ${input.expected}.`);

  if (input.expectedIdentity !== undefined && identity !== input.expectedIdentity)
    throw drifted("The affected row identities changed after the preview.");
}

function checkChanges(input: WriteInput, changes: string) {
  if (input.expectedChanges !== undefined && changes !== input.expectedChanges)
    throw drifted("The rows' values are no longer the ones previewed.");
}

/** What a finished write did, as its preview shows it. */
interface Change {
  readonly affected: number;
  readonly identity?: string | undefined;
  readonly changes?: string | undefined;
  readonly before: ShownRows;
  readonly after: { rows: DataValue[][]; truncated: boolean; changes?: boolean[][] };
  readonly insert?: Awaited<ReturnType<typeof insertEvidence>> | undefined;
}

export function writePreview(
  input: WriteInput,
  table: WriteTable,
  { affected, identity, changes, before, after, insert }: Change,
  params: DataValue[],
  generated: ReadonlyArray<string> = []
) {
  const inserted = insert ? insertedPreview(insert.raw, input) : undefined;
  const hidden = credentialTable(table);

  const preview = inserted
    ? cappedPreview({ ...inserted, rows: [] }, inserted.rows, input, undefined, hidden)
    : cappedPreview(before, after.rows, input, after.changes, hidden);

  const columns = insert?.raw.columns ?? before.columns;
  const filled = [...(insert?.databaseFilledColumns ?? []), ...generated];

  return {
    affected,
    previewed: true,
    ...(identity === undefined ? undefined : { identity }),
    ...(changes === undefined ? undefined : { changes }),
    ...preview,
    params,
    databaseFilledColumns: preview.columns.filter((_, i) =>
      names(filled, columns[i]?.name ?? "", input.source.engine)
    ),
    previewFacts: {
      capped:
        affected > Math.max(preview.before.length, preview.after.length) &&
        (before.columns.length > 0 || inserted !== undefined),
      truncated: before.raw?.truncated === true || after.truncated || preview.truncated,
      readByKey: !insert && table.primaryKey.length > 0,
      sequences: insert?.sequences ?? false,
    },
    note: "",
    target: { schema: table.schema, table: table.table },
  };
}

function notPreviewedNote(ddl: boolean, preflight: WritePreflight) {
  if (ddl) return "Not previewed: this statement changes the schema";

  if (preflight === "unverified-triggers")
    return `Not previewed: this database user can't see whether a table has triggers. ${verifyTriggerAccess}`;

  if (preflight === "triggers") return "Not previewed: this table has triggers";

  return undefined;
}

function checkPreviewApproval(input: WriteInput, preflight: WritePreflight) {
  if (input.previewed === false) return;
  const requestAgain = "Request approval to run without preview.";

  if (preflight === "unverified-triggers") throw writeError(`${unverifiedTriggers}.`, requestAgain);

  if (
    preflight === "triggers" &&
    (input.previewed === true ||
      input.expected !== undefined ||
      input.expectedIdentity !== undefined)
  )
    throw writeError(`This table now has triggers. ${requestAgain}`);
}

/** The statement as its approval shows it, refused when it can't be shown as it runs (V-556). */
function approvalStatement(
  input: WriteInput,
  plan: Plan,
  mode: LexicalMode,
  table: WriteTable | undefined,
  params: ReadonlyArray<DataValue>
) {
  const shown = approvalText(input.sql, mode, {
    known: knownCredentials(input.connection),
    credentials: literalRanges(plan, mode, table),
    names: table ? [table.schema, table.table, ...table.columns] : [],
    routine: definesRoutine(plan, mode),
  });

  return { ...shown, hiddenParams: hiddenParams(input.params ?? [], params) };
}

interface Prepared {
  readonly plan: Plan;
  readonly mode: LexicalMode;
  readonly table: WriteTable | undefined;
  /** Columns set when the statement runs, whose previewed value is provisional. */
  readonly generated: ReadonlyArray<string>;
}

/** Runs the statement on its resolved table; `finish` adds the row fence and what it returns. */
async function runStatement(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  { plan, table }: Prepared,
  finish?: (sql: string) => { sql: string; params: ReadonlyArray<Param> }
) {
  if (active.stopped) throw writeError("The write was cancelled.");

  const named = table
    ? plan.sql.slice(0, plan.targetStart) + table.sql + plan.sql.slice(plan.targetEnd)
    : plan.sql;

  const { sql, params } = finish?.(named) ?? { sql: named, params: [] };

  const query = tx<
    Array<unknown> & { count: number }
  >`${tx.unsafe(sql, [...bindValues(input.params ?? [], input.source.engine), ...params])}`;

  active.query = query;

  const result = await query.catch(function refused(error) {
    // Naming the target in full moved what follows it by this much.
    const prefix = " ".repeat(Math.max(0, named.length - plan.sql.length));

    throw queryError(error, [], { location: { sql: plan.sql, prefix }, agent: active.agent });
  });

  return {
    rows: result,
    affected: Schema.decodeUnknownSync(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))(
      result.count ?? 0
    ),
  };
}

/** An UPDATE or DELETE held to the rows its WHERE picked, or undefined when it reached others. */
async function changeRows(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  prepared: Prepared & { readonly table: WriteTable }
) {
  const { plan, mode, table, generated } = prepared;
  const { engine } = input.source;

  const written =
    plan.keyword === "UPDATE"
      ? updatedColumns(plan.sql, mode).filter((column) => !names(generated, column, engine))
      : undefined;

  // Fails as the database words it, at the statement's own position.
  if (written?.some((column) => !names(table.columns, column, engine))) {
    await runStatement(tx, active, input, prepared);

    return undefined;
  }

  const locked = await lockRows(
    tx,
    active,
    input,
    table,
    whereParams(plan, mode, input.params ?? []),
    written
  );

  const before = await shownRows(tx, active, input, table, locked);

  if (before === undefined) return undefined;
  checkPreviewKeys(before.raw, table.primaryKey);

  const { rows, affected } = await runStatement(tx, active, input, prepared, (sql) => {
    // With no row to hold, the statement runs as written: it fails as itself, or must change none.
    const fence = locked.count === 0 ? undefined : locked.fence?.(input.params?.length ?? 0);
    const held = fence === undefined ? sql : fenced(sql, plan.where, fence);

    return {
      sql: engine === "postgres" ? held + returning(table, written) : held,
      params: fence?.params ?? [],
    };
  });

  checkDrift(input, affected, locked.identity);
  const digests = await writtenDigests(tx, active, input, table, locked, written, rows);
  const changes = changesOf(locked, affected, digests, written === undefined);

  if (changes === undefined) return undefined;

  const after =
    written === undefined
      ? { rows: [], truncated: false }
      : await afterRows(tx, active, input, table, before);

  return { affected, identity: locked.identity, changes, before, after };
}

async function insertRows(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  prepared: Prepared & { readonly table: WriteTable }
) {
  const { plan, mode, table, generated } = prepared;
  const existing = await identityRows(tx, active, input, table, { sql: "", params: [] }, true);
  const { affected } = await runStatement(tx, active, input, prepared);

  const insert = await insertEvidence(
    tx,
    active,
    input,
    table,
    plan,
    mode,
    existing,
    affected,
    generated
  );

  checkDrift(input, affected, insert.identity);

  return {
    affected,
    identity: insert.identity,
    before: noRows,
    after: { rows: [], truncated: false },
    insert,
  };
}

const noRows: ShownRows = { columns: [], rows: [] };

const unpreviewed = (note: string, params: DataValue[]): WritePreview => ({
  affected: 0,
  columns: [],
  before: [],
  after: [],
  previewed: false,
  note,
  params,
});

const VARIES =
  "Not previewed: this statement can pick other rows or values each time it runs, so a preview wouldn't show what it does";

async function write(tx: TransactionSQL, active: Active, input: WriteInput): Promise<WritePreview> {
  const mode = await configure(tx, serverEngine(input.source.engine), input.timeoutMs ?? 30000);
  const plan = writePlan(input.sql, input.source, mode);
  const table = plan.target ? await writeTable(tx, input.source, plan.target) : undefined;

  checkUpdatedKey(input, plan, table, mode);

  const preflight = await writePreflight(tx, input.source, table, plan.sql, mode);
  const { unprovable, generated } = await varying(tx, plan, mode, table);
  const noPreview = notPreviewedNote(plan.ddl, preflight) ?? (unprovable ? VARIES : undefined);
  const known = knownCredentials(input.connection);
  const params = writeParams(plan, mode, input.params ?? [], known, table);

  const statement = input.dryRun
    ? { statement: approvalStatement(input, plan, mode, table, params) }
    : undefined;

  if (noPreview && input.dryRun) return { ...statement, ...unpreviewed(noPreview, params) };

  checkPreviewApproval(input, preflight);

  // The user approved this run without a preview, or it has no table to compare rows of.
  if (table === undefined || input.previewed === false || preflight !== "clear") {
    const { affected } = await runStatement(tx, active, input, { plan, mode, table, generated });
    checkDrift(input, affected, undefined);

    return {
      ...unpreviewed("", params),
      affected,
      ...(table ? { target: { schema: table.schema, table: table.table } } : undefined),
    };
  }

  const prepared = { plan, mode, table, generated };

  const change =
    plan.keyword === "INSERT"
      ? await insertRows(tx, active, input, prepared)
      : await changeRows(tx, active, input, prepared);

  if (change === undefined) {
    if (input.dryRun) return { ...statement, ...unpreviewed(VARIES, params) };
    throw drifted("The write reached other rows than the ones it previewed.");
  }

  if ("changes" in change) checkChanges(input, change.changes);

  return { ...statement, ...writePreview(input, table, change, params, generated) };
}

/** Only agents call `execute`, so its errors never quote a row (V-525); grid edits are the user's. */
const forAgent = (input: WriteInput): WriteInput => ({ ...input, redact: true });

export async function executeWrite(pools: DataPools, call: WriteInput, signal: AbortSignal) {
  const input = forAgent(call);
  let preview: WritePreview | undefined;

  try {
    return await executeTransaction(pools, input, signal, "", async (tx, active) => {
      const result = await write(tx, active, input);

      if (input.dryRun) {
        preview = result;
        throw rolledBack();
      }

      return result;
    });
  } catch (error) {
    // executeTransaction maps driver errors after rollback; only our completed preview sets this slot.
    if (
      preview !== undefined &&
      !signal.aborted &&
      error instanceof DataError &&
      error.message === rolledBack().message
    )
      return preview;
    throw error;
  }
}

export function writeEffect(pools: DataPools, input: WriteInput) {
  let running: ReturnType<typeof executeWrite> | undefined;

  return Effect.tryPromise({
    try: (signal) =>
      (running = executeWrite(
        pools,
        input,
        input.signal ? AbortSignal.any([signal, input.signal]) : signal
      )),
    catch: (error) =>
      queryError(error, knownCredentials(input.connection), {
        agent: agentStatement(forAgent(input)),
      }),
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.promise(async () => {
        await running?.catch(() => {});
      })
    )
  );
}

const onRow = (error: DataError, key: ReadonlyArray<DataValue>) =>
  new DataError({ ...Schema.encodeSync(DataError)(error), row: [...key] });

async function editRow(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  mode: Awaited<ReturnType<typeof configure>>,
  statement: ReturnType<typeof editStatements>[number],
  matched: Set<string>
) {
  const plan = writePlan(statement.sql, input.source, mode);
  await writePreflight(tx, input.source, table, plan.sql, mode);

  const keys = await identityRows(
    tx,
    active,
    input,
    table,
    whereParams(plan, mode, statement.params)
  );

  if (keys.length !== 1 || matched.has(rawIdentity(keys[0]!)))
    throw writeError(
      "These edits contain a missing or repeated database row.",
      "Reload the table and stage each row once."
    );
  matched.add(rawIdentity(keys[0]!));

  const query = tx<
    Array<never> & { count: number }
  >`${tx.unsafe(statement.sql, bindValues(statement.params, input.source.engine))}`;

  active.query = query;
  const result = await query;

  if (result.count !== 1)
    throw writeError(
      `An edit affected ${result.count ?? 0} rows instead of one. All edits were rolled back.`,
      "Reload the table and stage the edits again."
    );
}

export async function executeEdits(
  pools: DataPools,
  input: Omit<WriteInput, "dryRun" | "sql"> & { edits: EditInput },
  signal: AbortSignal
) {
  return executeTransaction(pools, input, signal, "", async (tx, active) => {
    const mode = await configure(tx, serverEngine(input.source.engine), input.timeoutMs ?? 30000);
    const requested = input.edits;

    const table = await writeTable(tx, input.source, {
      schema: requested.table.schema,
      table: requested.table.name,
    });

    if (
      !table.primaryKey.length ||
      JSON.stringify(table.primaryKey) !== JSON.stringify(requested.primaryKey)
    )
      throw writeError(
        "The table's primary key does not match these edits.",
        "Reload the table before editing it."
      );
    refuseFloatKeys(table);
    const statements = editStatements(requested, input.source.engine);
    const write = { ...input, sql: "", dryRun: false };
    await checkEdits(tx, active, write, table, statements);
    const matched = new Set<string>();

    for (const statement of statements) {
      if (active.stopped) throw writeError("The commit was cancelled.");

      try {
        await editRow(
          tx,
          active,
          { ...write, sql: statement.sql },
          table,
          mode,
          statement,
          matched
        );
      } catch (error) {
        throw onRow(queryError(error, knownCredentials(input.connection)), statement.key);
      }
    }

    return {
      affected: statements.length,
      written: await readWritten(tx, active, write, table, statements),
      target: { schema: table.schema, table: table.table },
    };
  });
}

export function editsEffect(pools: DataPools, input: Parameters<typeof executeEdits>[1]) {
  let running: ReturnType<typeof executeEdits> | undefined;

  return Effect.tryPromise({
    try: (signal) =>
      (running = executeEdits(
        pools,
        input,
        input.signal ? AbortSignal.any([signal, input.signal]) : signal
      )),
    catch: (error) => queryError(error, knownCredentials(input.connection)),
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.promise(async () => {
        await running?.catch(() => {});
      })
    )
  );
}
