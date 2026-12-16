/**
 * A composer's attachments in React: one store per Host, Workspace and session, so chips staged
 * for one place never ride along to another. Null where the Host can't stage them; chips already
 * staged stay through a reconnect, and only picking new files waits for the Host (ENG-1660).
 */
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useLiveHost } from "../runtime/hosts.tsx";
import {
  attachAccess,
  type Attachments,
  attachmentsOf,
  attachmentStore,
  type StageTarget,
  stagePicked,
} from "./attach.ts";
import { pickAttachments, readBytes } from "./pick.ts";
import { keepStaged } from "../attachments/index.ts";

export type { Attachments } from "./attach.ts";

export const useAttachments = (target: StageTarget | null): Attachments => {
  const live = useLiveHost(target?.connection ?? null);

  const key =
    target === null
      ? null
      : `${target.connection.hostId}:${target.workspaceId}:${target.sessionId ?? ""}`;

  // Whether this place's Host stages files, as its last connection said.
  const [known, setKnown] = useState<{ readonly key: string | null; readonly able: boolean }>({
    key: null,
    able: false,
  });

  const capabilities = live?.capabilities ?? null;
  const { able, pick: canPick } = attachAccess(capabilities, known.key === key && known.able);

  // Remembered while connected, so a reconnect keeps the chips already staged.
  if (capabilities !== null && (known.key !== key || known.able !== able)) setKnown({ key, able });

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

  return useMemo(
    () => attachmentsOf(store, chips, { able, pick: canPick }, pick),
    [store, chips, able, canPick, pick]
  );
};

const NONE: ReadonlyArray<never> = [];

const noSubscribe = () => () => undefined;

const noChips = () => NONE;
