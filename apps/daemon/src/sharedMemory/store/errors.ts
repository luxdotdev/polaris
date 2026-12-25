import { SharedMemoryError } from "@polaris/protocol";

type StoreReason = Extract<
  SharedMemoryError["reason"],
  "missing-source" | "not-found" | "conflict" | "protected" | "capacity" | "storage"
>;

const failures: Record<StoreReason, { readonly message: string; readonly fix: string }> = {
  "missing-source": {
    message: "This change needs a source Turn.",
    fix: "Try again from a current Turn.",
  },
  "not-found": { message: "Lesson not found.", fix: "Choose a lesson available in this scope." },
  conflict: {
    message: "The lesson or request has changed.",
    fix: "Check the current lesson and use a new request for a new change.",
  },
  protected: {
    message: "This change conflicts with protected memory.",
    fix: "Review the change in Settings.",
  },
  capacity: {
    message: "Shared memory has reached a pilot limit.",
    fix: "You can still read, edit or forget lessons in Settings.",
  },
  storage: {
    message: "Shared Memory storage is unavailable.",
    fix: "Check the Daemon can open its private store with SQLite FTS5.",
  },
};

export const memoryError = (reason: StoreReason) =>
  new SharedMemoryError({ reason, ...failures[reason] });
