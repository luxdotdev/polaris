// Absent is not null: replay never fills a missing TurnStarted stamp from a later assignment.
module quota_ownership {
  type OwnerStamp = MissingStamp | Standalone | AttemptStamp(int)
  type Assignment = NoWorker | Ineligible | Eligible(int)
  type NativeCapacity = NoAssignment | Unavailable | Pinned(int)

  // A report admitted as standalone has no worker pin, even if a controller holds capacity by commit.
  pure def capacityAtCommit(observed: NativeCapacity, live: NativeCapacity): NativeCapacity =
    if (live == NoAssignment or live == observed) live else Unavailable

  pure def adoptsFromLimit(stamp: OwnerStamp, live: NativeCapacity): bool = match stamp {
    | MissingStamp => false
    | Standalone => live != Unavailable
    | AttemptStamp(id) => live == Pinned(id)
  }

  pure def resetEligible(stamp: OwnerStamp, current: Assignment, optedIn: bool, coordinator: bool): bool = match stamp {
    | MissingStamp => false
    | Standalone => current == NoWorker and (optedIn or coordinator)
    | AttemptStamp(id) => current == Eligible(id)
  }
}
