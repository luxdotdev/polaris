/**
 * A composer's attachments in React: one store per Host, Workspace and session, so chips staged
 * for one place never ride along to another. Null where the Host can't stage them; chips already
 * staged stay through a reconnect, and only picking new files waits for the Host (ENG-1660).
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useLiveHost } from "../runtime/hosts.tsx";
import { attachmentStore, type StageTarget, stagePicked } from "./attach.ts";
import { type Attachments, attachmentsOf, attachmentsViewOf } from "./attachmentsView.ts";
import { pickAttachments, readBytes } from "./pick.ts";
import { keepStaged } from "../attachments/index.ts";

export type { Attachments } from "./attachmentsView.ts";

const NONE: ReadonlyArray<never> = [];

export const useAttachments = (target: StageTarget | null): Attachments => {
  const live = useLiveHost(target?.connection ?? null);

  const place = target === null ? "none" : "set";
  const host = live === null ? "away" : "live";
  const stages = live?.capabilities.includes("attachments.stage") ?? false;
  const view = useMemo(() => attachmentsViewOf({ place, host, stages }), [place, host, stages]);

  const key =
    target === null
      ? null
      : `${target.connection.hostId}:${target.workspaceId}:${target.sessionId ?? ""}`;

  // The store is keyed by place; `target` is read only when the key changes.
  const store = useMemo(
    () =>
      target === null
        ? null
        : attachmentStore((picked) =>
            stagePicked(target, picked, readBytes).then((attachment) => {
              if (picked.isImage) void keepStaged(attachment.id, picked.uri);

              return attachment;
            })
          ),
    [key]
  );

  const chips = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.chips ?? noChips);

  const pick = useCallback(() => {
    if (store === null) return;
    void pickAttachments().then(store.add, () => undefined);
  }, [store]);

  return useMemo(() => {
    const held = attachmentsOf(view, store, chips, pick);

    // Keep staged chips removable and sendable, but don't offer pick or paste while away.
    return host === "away" && held.input !== null
      ? { ...held, input: { ...held.input, pick: null } }
      : held;
  }, [view, store, chips, pick, host]);
};

const noSubscribe = () => () => undefined;

const noChips = () => NONE;
