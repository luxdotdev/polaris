/**
 * Keeping Pierre's items in step with the diff pane's (09-6): appended when they only grew,
 * updated in place when a file's rendering changed, replaced when files moved. What was synced
 * is recorded only once a CodeView instance holds it.
 */

interface Versioned {
  readonly id: string;
  readonly version?: number;
}

/** An item and what its rendering depends on (a change bumps its version). */
export interface Syncable<T extends Versioned> {
  readonly item: T;
  readonly signature: string;
}

/** The slice of Pierre's CodeView handle the sync uses. */
export interface SyncHandle<T> {
  readonly getInstance: () => { readonly setItems: (items: Array<T>) => void } | undefined;
  readonly updateItem: (item: T) => void;
  readonly addItems: (items: Array<T>) => void;
}

export interface Synced {
  order: Array<string>;
  signatures: Map<string, string>;
  versions: Map<string, number>;
}

export const emptySynced = (): Synced => ({
  order: [],
  signatures: new Map(),
  versions: new Map(),
});

const withVersion = <T extends Versioned>(synced: Synced, pane: Syncable<T>): T => {
  const version = (synced.versions.get(pane.item.id) ?? 0) + 1;

  synced.versions.set(pane.item.id, version);
  synced.signatures.set(pane.item.id, pane.signature);

  return { ...pane.item, version };
};

/** Replaces Pierre's items with `items`; without an instance it holds nothing, and neither does `synced`. */
export const replace = <T extends Versioned>(
  handle: SyncHandle<T>,
  synced: Synced,
  items: ReadonlyArray<Syncable<T>>
) => {
  const instance = handle.getInstance();

  if (instance === undefined) return;
  synced.order = items.map((p) => p.item.id);
  instance.setItems(items.map((p) => withVersion(synced, p)));
};

/** Brings Pierre's items to `items`: appends when they only grew, else replaces them. */
export const sync = <T extends Versioned>(
  handle: SyncHandle<T>,
  synced: Synced,
  items: ReadonlyArray<Syncable<T>>
) => {
  // No instance holds anything yet: recording items as synced would skip them once it does.
  if (handle.getInstance() === undefined) return;
  const grew = synced.order.every((id, i) => items[i]?.item.id === id);

  if (!grew) return replace(handle, synced, items);

  for (const pane of items.slice(0, synced.order.length)) {
    if (synced.signatures.get(pane.item.id) !== pane.signature) {
      handle.updateItem(withVersion(synced, pane));
    }
  }

  const added = items.slice(synced.order.length);

  if (added.length > 0) {
    synced.order = items.map((p) => p.item.id);
    handle.addItems(added.map((p) => withVersion(synced, p)));
  }
};
