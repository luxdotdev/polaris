/**
 * A file's language while its tools can't be started (no language identity for the Host yet):
 * read from the Host's configuration and shown in the buffer and status, unless the entry moved on.
 */
import type { LanguageApi } from "../../../../shared/api.ts";
import { fileKey } from "../model/drafts.ts";
import type { previewDocument } from "../runtime/markdown.ts";
import { applyBufferLanguage } from "../runtime/buffers.ts";
import { readLanguageConfiguration } from "./configuration.ts";
import type { Entry } from "./entry.ts";
import { setLanguage } from "./state.ts";

export const applyLocalConfiguration = (
  api: LanguageApi | undefined,
  entry: Entry,
  document: ReturnType<typeof previewDocument>,
  stamp: string
) => {
  if (api === undefined || document === null) return;
  const key = fileKey(entry.input.file.hostKey, entry.input.file.path);
  void readLanguageConfiguration(api, {
    hostKey: entry.input.file.hostKey,
    hostId: document.hostId,
    workspaceId: document.checkout.workspaceId,
    path: entry.input.file.path,
    manual: entry.manual,
    firstLine: entry.read().doc.line(1).text,
    signal: entry.controller.signal,
  })
    .then((configuration) => {
      if (entry.disposed || stamp !== entry.stamp) return;
      entry.language = configuration.language;
      void applyBufferLanguage(key, entry.language);
      setLanguage(key, entry.language, entry.manual);
    })
    .catch(() => undefined);
};
