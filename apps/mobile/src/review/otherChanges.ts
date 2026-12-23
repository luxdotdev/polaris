/** Words for what else changed during a Turn in a checkout its Agent Session shares (ADR 0153). */
import type { ChangedBy, OtherChange, OtherChanges } from "@polaris/protocol";

const nameOf = ({ sessionId, title }: ChangedBy) =>
  title.trim() || (sessionId === null ? "another agent session" : "an untitled agent session");

const namesOf = (by: ReadonlyArray<ChangedBy>) => by.map(nameOf).join(", ");

export const alsoChangedText = (by: ReadonlyArray<ChangedBy>) => `Also changed by ${namesOf(by)}`;

/** Who changed a file left out of the diff. */
export const changedByText = ({ by }: OtherChange) =>
  by.length === 0 ? "Not recorded by a session" : namesOf(by);

/** "3 other files changed during this turn"; null when none did. */
export const otherChangesTitle = (others: OtherChanges | null): string | null => {
  const count = others === null ? 0 : others.files.length + others.more;

  return count === 0
    ? null
    : `${count} other ${count === 1 ? "file" : "files"} changed during this turn`;
};
