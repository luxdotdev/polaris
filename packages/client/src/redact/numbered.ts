/** Capture groups by number: JSC builds a `groups` object per match, which triples a match's cost. */

// A backreference by name, an escape, a character class, a named group, or a plain group.
const part = /\\k<(\w+)>|\\.|\[(?:\\.|[^\]\\])*\]|\(\?<([A-Za-z]\w*)>|\((?!\?)/gs;

export type Numbered = {
  readonly source: string;
  /** The number of the group with this name, or -1: `match[-1]` is undefined like an unset group. */
  readonly at: (name: string) => number;
};

/** The same pattern with its group names dropped, and each name's group number. */
export const numbered = (source: string): Numbered => {
  const numbers = new Map<string, number>();
  let count = 0;

  const plain = source.replace(part, (found, reference?: string, name?: string) => {
    if (reference !== undefined) return `\\${numbers.get(reference) ?? 0}`;

    if (!found.startsWith("(")) return found;
    count++;

    if (name === undefined) return found;
    numbers.set(name, count);

    return "(";
  });

  return { source: plain, at: (name) => numbers.get(name) ?? -1 };
};
