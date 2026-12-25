/** Refuses a PostgreSQL read that reaches a catalog before any of it runs, or as if it hadn't (V-560). */
import type { SQL, TransactionSQL } from "bun";
import type { ServerFailure } from "./agentError.ts";
import { catalogReadRefused } from "./catalogRead.ts";
import type { LexicalMode } from "./guard.ts";
import {
  checkPostgresCatalogLocks,
  heldLocks,
  reviewedPostgresFunctions,
  type CatalogPlan,
} from "./postgresCatalogFacts.ts";
import { catalogReaders, relationsSpelled } from "./postgresCatalogReach.ts";
import { mixedCode, mixedRead, spellings } from "./postgresMixedRead.ts";
import { postgresRelations } from "./readRelations.ts";
import type { ReadCatalog } from "./readVisibility.ts";

/** Polaris's own catalog reads, rolled back so their locks can't pass for the statement's (V-567). */
export async function inspected<A>(
  tx: TransactionSQL,
  work: (inner: SQL) => Promise<A>
): Promise<A> {
  const release = new Error("release catalog inspection locks");
  const answers: A[] = [];

  await tx
    .savepoint(async (inner) => {
      answers.push(await work(inner));
      throw release;
    })
    .catch(function rolledBack(error) {
      if (error !== release) throw error;
    });

  const [answer] = answers;

  if (answer === undefined) throw release;

  return answer;
}

interface Watched {
  readonly sql: string;
  readonly mode: LexicalMode;
  readonly plan: CatalogPlan;
  /** The functions outside `pg_catalog` it calls itself. */
  readonly called: ReadonlyArray<string>;
}

const sameLocks = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => {
  const held = new Set(a);

  return new Set(b).size === held.size && b.every((id) => held.has(id));
};

/** The error is about the statement's own text, which the server reads before any row. */
const aboutText = ({ position, where }: ServerFailure) =>
  position !== undefined && where === undefined;

export function watchPostgresRead(tx: TransactionSQL, { sql, mode, plan, called }: Watched) {
  let held: ReadonlyArray<string> | undefined;
  let listed: ReadCatalog | undefined;
  /** The refusal or the fault in the statement's text that an agent may be told as it is. */
  let told = false;

  const readers = catalogReaders(tx, mode, called);

  const runs = async (
    inner: SQL,
    functions: ReadonlyArray<string>,
    locks: ReadonlyArray<string>,
    rules: boolean
  ) => {
    const [found] = await inner<Array<{ runs: boolean }>>`SELECT ${mixedCode(inner, {
      sql,
      projected: plan.sql,
      mode,
      held: locks,
      reviewed: reviewedPostgresFunctions(),
      only: { functions, called, rules },
    })} AS runs`;

    return found?.runs !== false;
  };

  // A savepoint of the transaction nests in the one `inspected` opened.
  const relations = () =>
    tx
      .savepoint((list) => postgresRelations(list, plan.sql, mode))
      .catch(function unlisted() {
        return undefined;
      });

  const refuseCatalogs = async (locks: ReadonlyArray<string>) => {
    await checkPostgresCatalogLocks(tx, sql, mode, plan, locks);
    const reached = await relations();

    if (reached?.catalogView === true) throw catalogReadRefused();

    return reached;
  };

  /** Refuses functions whose text reads a catalog, before the statement can start one. */
  const refuseReaders = async (inner: SQL, locks: ReadonlyArray<string>) => {
    const { certain } = await readers(locks);

    if (certain.length > 0 && (await runs(inner, certain, locks, false)))
      throw catalogReadRefused();
  };

  /** What a statement that failed would have been refused for, had it not. */
  const couldRead = (inner: SQL) =>
    held === undefined
      ? relationsSpelled(inner, spellings(sql, mode)).then(function guessed(spelled) {
          return suspects(inner, spelled);
        })
      : suspects(inner, held);

  const suspects = async (inner: SQL, locks: ReadonlyArray<string>) => {
    const { possible } = await readers(locks);

    return runs(inner, possible, locks, true);
  };

  return {
    /** Before the statement: planning alone can run a function it calls. */
    starting: () =>
      called.length === 0
        ? Promise.resolve()
        : inspected(tx, async (inner) => {
            await refuseReaders(inner, []);

            return true;
          }),
    refused: (failure: ServerFailure) => {
      told = aboutText(failure);
    },
    planned: async () => {
      try {
        await inspected(tx, async (inner) => {
          held = await heldLocks(tx);
          listed = await refuseCatalogs(held);
          await refuseReaders(inner, held);

          return true;
        });
      } catch (error) {
        told = true;
        throw error;
      }
    },
    /** Rethrows the statement's error, or refuses as a statement that reached a catalog would be. */
    failed: async (error: Error): Promise<never> => {
      if (told) throw error;

      const reads = await inspected(tx, async (inner) => ({
        catalog: await couldRead(inner),
      })).catch(function unknown() {
        return { catalog: true };
      });

      if (!reads.catalog) throw error;

      throw plan.ids.length > 0 ? mixedRead() : catalogReadRefused();
    },
    /** What the finished statement reached: a function locks what it reads only as it runs. */
    settled: async (): Promise<ReadCatalog | undefined> => {
      const locks = await heldLocks(tx);

      if (held !== undefined && listed !== undefined && sameLocks(held, locks)) return listed;

      return refuseCatalogs(locks);
    },
  };
}
