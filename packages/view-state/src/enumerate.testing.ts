/**
 * Proof by exhaustion for a `viewOf`: runs a check over every combination of its inputs'
 * domains and names each combination that failed.
 */

/** Each input's every value, by input name; `D` is one combination. */
export type Domains<D> = { readonly [K in keyof D]: ReadonlyArray<D[K]> };

/** One combination of `T`'s domains: each input takes one of its values. */
export type CombinationOf<T extends Record<string, ReadonlyArray<unknown>>> = {
  -readonly [K in keyof T]: T[K][number];
};

/**
 * Every combination of the domains' values, the first domain varying slowest. Inline arrays keep
 * their literals (`["none", "open"]` is `"none" | "open"`); an empty domain throws.
 */
export const combinations = <const T extends Record<string, ReadonlyArray<unknown>>>(
  domains: T
): ReadonlyArray<CombinationOf<T>> => {
  let rows: ReadonlyArray<Partial<CombinationOf<T>>> = [{}];

  // SAFETY: Object.keys of `domains` lists exactly T's (string) keys.
  for (const name of Object.keys(domains) as Array<keyof T & string>) {
    const values: ReadonlyArray<unknown> = domains[name] ?? [];

    if (values.length === 0) throw new Error(`The domain "${name}" is empty: nothing to check.`);
    rows = rows.flatMap((row) => values.map((value) => ({ ...row, [name]: value })));
  }

  // SAFETY: after the loop each row holds one value of its domain for every key of T.
  return rows as ReadonlyArray<CombinationOf<T>>;
};

const describe = <D extends object>(combination: D) =>
  Object.entries(combination)
    .map(([name, value]) => `${name}=${JSON.stringify(value) ?? String(value)}`)
    .join(", ");

const MAX_NAMED = 5;

/**
 * Runs `check` on every combination and throws one error naming the failed ones (the first
 * five, and how many in all). Throw or `expect` inside `check` to fail a combination.
 */
export const forEveryCombination = <const T extends Record<string, ReadonlyArray<unknown>>>(
  domains: T,
  check: (combination: CombinationOf<T>) => void
): number => {
  const all = combinations(domains);
  const failed: Array<string> = [];

  for (const combination of all) {
    try {
      check(combination);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      failed.push(`${describe(combination)}\n    ${reason.split("\n").join("\n    ")}`);
    }
  }

  if (failed.length > 0) {
    const named = failed.slice(0, MAX_NAMED).map((f) => `  ${f}`);

    throw new Error(`${failed.length} of ${all.length} combinations failed:\n${named.join("\n")}`);
  }

  return all.length;
};
