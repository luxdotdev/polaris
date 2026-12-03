import * as P from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import type { LanguageApi, PolarisApi } from "../../../../shared/api.ts";
import { placeFor } from "../../../routes/editor.ts";
import type { AppState } from "../../../store/store.ts";
import { polaris } from "../../bridge.ts";
import type { EditorFile } from "../cm/extensions.ts";
import { languageFor } from "../model/language.ts";
import { showOpenFailure } from "../ui/toasts.ts";
import type { Indent } from "../model/indent.ts";
import type { FormatSettings, FormattingPort } from "./index.ts";

type BoundPort = Pick<FormattingPort, "settings" | "format"> & {
  /** A server serving the file formats documents (`textDocument/formatting`). */
  readonly canFormat?: () => boolean;
};

interface FormatterBinding {
  readonly port: BoundPort;
}

const bindings = new Map<string, FormatterBinding>();

const keyOf = (file: Pick<EditorFile, "hostKey" | "workspaceId" | "path">) =>
  `${file.hostKey}\u0000${file.workspaceId}\u0000${file.path}`;

/** E1 owns context generation/capabilities and removes the binding on context replacement. */
export const bindFormatter = (file: EditorFile, port: BoundPort) => {
  const key = keyOf(file);
  const binding = { port };

  bindings.set(key, binding);

  return () => {
    if (bindings.get(key) === binding) bindings.delete(key);
  };
};

/**
 * Which provider formats: the chosen one (unavailable is an error), or with none chosen the first
 * that formats documents; null when none does, so the text stays as typed.
 */
export const formattingProvider = <
  A extends {
    readonly capabilities: P.LanguageProviderCapabilities;
    readonly context: { readonly providerId: string };
  },
>(
  formatter: P.LanguageFormatterSelection,
  providers: ReadonlyArray<A>
): A | null => {
  if (Predicate.isTagged(formatter, "None"))
    return providers.find((p) => formatsDocuments([p])) ?? null;

  const chosen = Predicate.isTagged(formatter, "Provider")
    ? providers.find((p) => p.context.providerId === formatter.providerId)
    : providers[0];

  if (chosen === undefined) throw new Error("The selected formatter is unavailable.");

  return chosen;
};

/** Some server serving the file formats documents (`textDocument/formatting`). */
export const formatsDocuments = (
  providers: ReadonlyArray<{ readonly capabilities: P.LanguageProviderCapabilities }>
) => providers.some((p) => p.capabilities.methods.includes("textDocument/formatting"));

/** Format document with no formatter chosen asks the file's own server. */
export const explicitFormatter = (formatter: P.LanguageFormatterSelection, providerId: string) =>
  Predicate.isTagged(formatter, "None")
    ? P.LanguageFormatterSelection.cases.Provider.make({ providerId })
    : formatter;

/** LSP formatting options from the file's own indentation; two spaces when it has none. */
export const formattingOptions = (indent: Indent | null | undefined) => ({
  tabSize: indent?.width ?? 2,
  insertSpaces: !(indent?.tabs ?? false),
});

/** The preflight's formatter and options for one provider and the file's indentation. */
export const formatterRequest = (
  formatter: P.LanguageFormatterSelection,
  providerId: string,
  indent: Indent | null | undefined
) => ({
  formatter: explicitFormatter(formatter, providerId),
  options: formattingOptions(indent),
});

/** Whether Format document can run for an open file now. */
export const canFormatFile = (file: Pick<EditorFile, "hostKey" | "workspaceId" | "path">) =>
  bindings.get(keyOf(file))?.port.canFormat?.() ?? false;

export const readFormatSettings = async (
  file: EditorFile,
  app: AppState,
  api: LanguageApi | undefined = polaris().languages
): Promise<FormatSettings> => {
  if (api === undefined)
    return { formatOnSave: true, formatter: P.LanguageFormatterSelection.cases.None.make({}) };

  const language = languageFor(file.path);
  const hostId = app.hosts.find((host) => host.key === file.hostKey)?.status.host?.hostId;

  const workspaceId = Schema.decodeUnknownSync(P.WorkspaceId)(file.workspaceId);

  const scopes: P.LanguageSettingsScope[] = [
    P.LanguageSettingsScope.cases.App.make({}),
    P.LanguageSettingsScope.cases.Language.make({ language }),
  ];

  if (hostId !== undefined)
    scopes.push(
      P.LanguageSettingsScope.cases.Host.make({ hostId }),
      P.LanguageSettingsScope.cases.Workspace.make({ hostId, workspaceId, language: null }),
      P.LanguageSettingsScope.cases.Workspace.make({ hostId, workspaceId, language })
    );

  const records = await Promise.all(
    scopes.map(async (scope) => {
      const result = await api.request("languages.settings.get", { hostKey: file.hostKey, scope });

      if (!result.ok) throw new Error(result.error.message);

      if (JSON.stringify(result.value.scope) !== JSON.stringify(scope))
        throw new Error("Formatter Settings changed scope while saving.");

      return result.value.settings;
    })
  );

  const settings: P.LanguageSettingsPatch = {};

  for (const record of records) Object.assign(settings, record);

  return {
    formatOnSave: settings.formatOnSave ?? true,
    formatter: settings.formatter ?? P.LanguageFormatterSelection.cases.None.make({}),
  };
};

/** Settings remain Client-local; selected missing/old/disconnected Host tools fail explicitly. */
export const createAppFormatting = (
  app: () => AppState,
  bridge: () => PolarisApi = polaris
): FormattingPort => {
  const captured = new WeakMap<AbortSignal, FormatterBinding | undefined>();

  return {
    canFormat: (file) => bindings.has(keyOf(file)),
    settings: (file, signal) => {
      const binding = bindings.get(keyOf(file));

      captured.set(signal, binding);
      const model = app().hostModels[file.hostKey];

      if (binding === undefined && model !== undefined && placeFor(model, file.path) === null)
        return Promise.resolve({
          formatOnSave: false,
          formatter: P.LanguageFormatterSelection.cases.None.make({}),
        });

      return (
        binding?.port.settings(file, signal) ?? readFormatSettings(file, app(), bridge().languages)
      );
    },
    format: async (snapshot, formatter, signal) => {
      if (signal.aborted) throw new Error("Formatting cancelled.");
      const binding = bindings.get(keyOf(snapshot.file));

      if (binding === undefined || binding !== captured.get(signal))
        throw new Error("The selected formatter is unavailable on this Host.");

      const text = await binding.port.format(snapshot, formatter, signal);

      if (signal.aborted || bindings.get(keyOf(snapshot.file)) !== binding)
        throw new Error("Formatter context changed while saving.");

      return text;
    },
    failure: (file, message) =>
      showOpenFailure({
        title: `Saving unformatted: ${file.path.split("/").pop() ?? file.path}`,
        message: `${message} Saving your text without formatting.`,
      }),
  };
};
