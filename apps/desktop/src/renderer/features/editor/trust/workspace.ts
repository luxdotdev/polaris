/**
 * Trust by Workspace, with no open file (ENG-1130): the editor's banner and Settings → Workspaces
 * read it with `languages.trust.get` and change it with `languages.trust.set`.
 */
import * as P from "@polaris/protocol";
import type { IpcError, LanguageApi } from "../../../../shared/api.ts";
import { languageIpcError } from "../../../../shared/languageError.ts";
import { refreshTrust } from "./decide.ts";
import { trustScopeKey } from "./model.ts";
import { targetInScope, trustDecided } from "./store.ts";

type Failure = P.LanguageError;

const unavailable = (cause: unknown) => ({
  ok: false as const,
  error: { code: "unavailable", message: String(cause) } satisfies IpcError,
});

/** Reads a Workspace's Trust into the store; the typed error when its Host can't say. */
export const loadWorkspaceTrust = async (
  api: LanguageApi,
  hostKey: string,
  workspaceId: string
): Promise<Failure | null> => {
  const identity = await api.request("languages.identity.get", { hostKey }).catch(unavailable);

  if (!identity.ok) return languageIpcError(identity.error);

  const scope = P.LanguageTrustScope.cases.Workspace.make({
    hostId: identity.value.hostId,
    // SAFETY: the id came from this Host's own Workspace list.
    workspaceId: workspaceId as P.WorkspaceId,
  });

  const read = await api.request("languages.trust.get", { hostKey, scope }).catch(unavailable);

  if (!read.ok) return languageIpcError(read.error);
  trustDecided(hostKey, read.value);

  return null;
};

/**
 * Trusts a Workspace or takes Trust back. Open files of it start over through the store; one of
 * them reads the full status again so the language status names what now runs.
 */
export const setWorkspaceTrust = async (
  api: LanguageApi,
  hostKey: string,
  trust: typeof P.LanguageTrust.Type,
  trusted: boolean
): Promise<Failure | null> => {
  const result = await api
    .request("languages.trust.set", {
      hostKey,
      scope: trust.scope,
      trusted,
      expectedRevision: trust.revision,
    })
    .catch(unavailable);

  if (!result.ok) {
    const error = languageIpcError(result.error);

    if (error.reason === "conflict") {
      const again = await api
        .request("languages.trust.get", { hostKey, scope: trust.scope })
        .catch(unavailable);

      if (again.ok) trustDecided(hostKey, again.value);
    }

    return error;
  }

  trustDecided(hostKey, result.value);
  const target = targetInScope(trustScopeKey(hostKey, result.value.scope));

  if (target !== null) void refreshTrust(api, target).catch(() => undefined);

  return null;
};
