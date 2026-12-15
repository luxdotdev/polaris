/** The Models each card's Harness would start on, asked once per Host and Harness. */
import type { HarnessKind, Model } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { modelsFor, rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";

export const useCardModels = (
  api: NewSessionApi,
  hostId: string | null,
  kinds: ReadonlyArray<HarnessKind>
): ((kind: HarnessKind) => ReadonlyArray<Model>) => {
  const [listed, setListed] = useState<Readonly<Record<string, ReadonlyArray<Model>>>>({});
  // The Harnesses as one string: a new array of the same ones asks nothing again.
  const key = kinds.join(",");

  useEffect(() => {
    if (hostId === null) return;
    let live = true;

    for (const kind of key === "" ? [] : key.split(","))
      // A Harness that won't list its Models keeps "Default" on its card.
      void api
        .models(hostId, kind)
        .then((answer) => {
          rememberModels(hostId, kind, answer.models);

          if (live) setListed((was) => ({ ...was, [`${hostId}/${kind}`]: answer.models }));
        })
        .catch(() => undefined);

    return () => {
      live = false;
    };
  }, [api, hostId, key]);

  return (kind) =>
    hostId === null ? [] : modelsFor(hostId, kind, listed[`${hostId}/${kind}`] ?? []);
};
