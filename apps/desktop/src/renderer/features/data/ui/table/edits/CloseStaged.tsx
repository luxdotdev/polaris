/**
 * Closing a Table tab that has staged edits asks first (after the Editor's close dialog):
 * Cancel keeps the tab, "Discard and close" drops the edits with it. ↵ cancels. While a commit
 * is on its way the dialog says "Committing…" and waits: the tab closes once it lands.
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@polaris/ui";
import type { ReactNode } from "react";
import { useEffect } from "react";
import { closeDataTab, type DataSessionKey } from "../../../model/store.ts";
import type { DataTab, DataTabs } from "../../../model/tabs.ts";
import { commitCopy } from "./commitCopy.ts";
import { commitStateOf, isCommitting, useCommitSnapshot } from "./commitFlow.ts";
import { changesLabel, countStaged } from "./staged.ts";
import {
  askClose,
  dropTab,
  editsKey,
  editsOf,
  editsStore,
  NO_EDITS,
  useClosing,
  useTabEdits,
} from "./store.ts";
import { CloseView, closeOf } from "./views.ts";

export interface CloseStagedProps {
  readonly at: DataSessionKey;
  readonly tabs: DataTabs;
  readonly titleOf: (tab: DataTab) => string;
}

const sameSession = (a: DataSessionKey, b: DataSessionKey) =>
  a.sessionId === b.sessionId && a.hostKey === b.hostKey;

const conflictLead = (n: number) =>
  n === 1
    ? "1 staged cell conflicts with the database: resolve it under the table to commit. "
    : `${n} staged cells conflict with the database: resolve each under the table to commit. `;

/** What the commit made of the edits while the close waited, said before the question. */
const leadOf = (view: Extract<CloseView, { _tag: "Discard" }>) => {
  if (view.failed !== null) return `The commit failed: ${commitCopy(view.failed, []).message}. `;

  if (view.conflicts > 0) return conflictLead(view.conflicts);

  return view.committed === null ? "" : `Committed ${changesLabel(view.committed)}. `;
};

const uncommitted = (count: { readonly changes: number }) =>
  count.changes === 1 ? "isn't committed" : "aren't committed";

const Asking = ({ open, children }: { readonly open: boolean; readonly children: ReactNode }) => (
  <Dialog
    open={open}
    onOpenChange={(next) => {
      if (!next) askClose(null);
    }}
  >
    {children}
  </Dialog>
);

export const CloseStaged = ({ at, tabs, titleOf }: CloseStagedProps) => {
  const closing = useClosing();
  const mine = closing !== null && sameSession(closing.at, at);
  const tab = mine ? tabs.tabs.find((t) => t.id === closing.tabId) : undefined;
  const edits = useTabEdits(at, tab?.id ?? "");
  const commit = commitStateOf(useCommitSnapshot(editsKey(at, tab?.id ?? "")));
  const { staged } = tab === undefined ? NO_EDITS : edits;
  const conflicts = [...staged.cells.values()].filter((c) => c.conflict !== undefined).length;

  const view = closeOf({
    asked: tab !== undefined,
    commit,
    staged: countStaged(staged),
    conflicts,
  });

  const tabId = tab?.id;
  const closes = CloseView.$is("Close")(view);
  const { hostKey, sessionId } = at;

  // The commit landed with nothing left staged: the tab closes, as asked.
  useEffect(() => {
    if (tabId === undefined || !closes) return;
    dropTab({ hostKey, sessionId }, tabId);
    closeDataTab(tabId, { hostKey, sessionId });
  }, [hostKey, sessionId, tabId, closes]);

  // Leaving Data mode leaves the question unasked, so it never comes back by itself.
  useEffect(
    () => () => {
      const asked = editsStore.getState().closing;

      if (asked !== null && sameSession(asked.at, { hostKey, sessionId })) askClose(null);
    },
    [hostKey, sessionId]
  );

  const title = tab === undefined ? "this table" : titleOf(tab);

  return CloseView.$match(view, {
    Hidden: () => <Asking open={false}>{null}</Asking>,
    Close: () => null,
    Committing: () => (
      <Asking open>
        <DialogContent data-testid="data-close-staged" data-committing="true">
          <DialogHeader>
            <DialogTitle>Committing changes to {title}…</DialogTitle>
            <DialogDescription>
              The tab closes when the commit lands. If it fails, the changes stay staged here.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" autoFocus onClick={() => askClose(null)}>
              Keep the tab open
            </Button>
          </DialogFooter>
        </DialogContent>
      </Asking>
    ),
    Discard: (discard) => (
      <Asking open>
        <DialogContent data-testid="data-close-staged">
          <DialogHeader>
            <DialogTitle>Discard staged changes to {title}?</DialogTitle>
            <DialogDescription>
              {`${leadOf(discard)}${changesLabel(discard.count)} ${uncommitted(discard.count)}. `}
              Closing the tab discards them.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" autoFocus onClick={() => askClose(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              data-testid="data-close-discard"
              onClick={() => {
                if (tabId === undefined) return;
                dropTab(at, tabId);
                closeDataTab(tabId, at);
              }}
            >
              Discard and close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Asking>
    ),
  });
};

/** The tab strip's close: a tab with staged edits or a commit on its way asks first. */
export const requestCloseTab = (at: DataSessionKey, tabId: string) => {
  const { staged } = editsOf(at, tabId);

  if (staged.cells.size > 0 || isCommitting(editsKey(at, tabId))) return askClose({ at, tabId });
  dropTab(at, tabId);
  closeDataTab(tabId, at);
};
