/**
 * A language server's request to the editor (`workspace/configuration`, folders, an edit to
 * apply), answered for the coordinator's open editors on that Host.
 */
import * as P from "@polaris/protocol";
import { Match } from "effect";
import type { LanguageApi } from "../../../../shared/api.ts";
import { editProposal } from "./bindings.ts";
import type { Entry } from "./entry.ts";
import type { LanguageIdentityLookup } from "./lifecycle.ts";
import type { PreparedLanguageEdit } from "./preparation.ts";
import { respondResourceReceiptRequest } from "./resourceReceipts.ts";
import { configurationItems } from "./serverConfiguration.ts";
import { offerServerEdit } from "./serverEdits.ts";

/** What the coordinator lends a request: its editors, identities and each Host's capabilities. */
export interface ServerRequestHost {
  readonly entries: () => Iterable<Entry>;
  readonly identity: LanguageIdentityLookup;
  readonly capabilities: (hostKey: string) => ReadonlyArray<P.Capability>;
}

export const answerServerRequest = async (
  on: ServerRequestHost,
  api: LanguageApi,
  hostKey: string,
  settings: typeof P.LanguageEffectiveSettings.Type,
  event: Extract<P.LanguageContextEvent, { _tag: "ServerRequest" }>
) => {
  if (await respondResourceReceiptRequest(api, hostKey, event)) return;

  const offer = (kind: "legacy" | "tree", proposal: PreparedLanguageEdit) => {
    const entries = [...on.entries()].filter((entry) => entry.input.file.hostKey === hostKey);

    const buffers = entries.map((entry) => entry.read());
    const signatures = entries.map((entry) => entry.providerSignature);
    const identity = on.identity(hostKey);

    return offerServerEdit({
      context: event.request.context,
      proposal,
      kind,
      treeNegotiated: P.languageRpcAllowed("languages.tree.edit.decide", on.capabilities(hostKey)),
      providers: entries.flatMap((entry) => entry.features.options.providers()),
      buffers,
      current: () =>
        identity !== null &&
        JSON.stringify(identity) === JSON.stringify(on.identity(hostKey)) &&
        entries.every(
          (entry, index) =>
            !entry.disposed &&
            entry.providerSignature === signatures[index] &&
            entry.read().doc === buffers[index]?.doc &&
            entry.read().version === buffers[index]?.version
        ),
      offer: editProposal,
    });
  };

  const result = await Match.value(event.payload).pipe(
    Match.tag("Configuration", ({ items }) =>
      configurationItems(event.request.context, settings, items)
    ),
    Match.tag("WorkspaceFolders", () => [
      {
        uri: `file://${encodeURI(event.request.context.projectRoot)}`,
        name: event.request.context.projectRoot.split("/").pop() ?? "Workspace",
      },
    ]),
    Match.tag("ApplyEdit", ({ proposal }) => offer("legacy", proposal)),
    Match.tag("TreeApplyEdit", ({ proposal }) => offer("tree", proposal)),
    Match.tag("Unsupported", () => undefined),
    Match.orElse(() => null)
  );

  void api
    .request("languages.server.respond", {
      hostKey,
      context: event.request.context,
      response: P.LanguageJsonRpcResponse.make({
        jsonrpc: "2.0",
        id: event.request.request.id,
        ...(result === undefined
          ? { error: { code: -32601, message: "Unsupported language server request." } }
          : { result }),
      }),
    })
    .catch(() => undefined);
};
