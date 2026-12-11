/**
 * Proof by exhaustion for a `viewOf`: runs a check over every combination of its inputs'
 * domains and names each combination that failed.
 */

/** Each input's every value, by input name; `D` is one combination. */
export type Domains<D> = { readonly [K in keyof D]: ReadonlyArray<D[K]> };

/** Every combination of the domains' values, the first domain varying slowest. */
export const combinations = <D extends object>(domains: Domains<D>): ReadonlyArray<D> => {
  let rows: ReadonlyArray<Partial<D>> = [{}];

  // SAFETY: `domains` is keyed by exactly D's keys (Domains<D> is homomorphic over D).
  for (const name of Object.keys(domains) as Array<keyof D>) {
    const values = domains[name];

    rows = rows.flatMap((row) => values.map((value) => ({ ...row, [name]: value })));
  }

  // SAFETY: after the loop each row holds one value for every key of D.
  return rows as ReadonlyArray<D>;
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
export const forEveryCombination = <D extends object>(
  domains: Domains<D>,
  check: (combination: D) => void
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
