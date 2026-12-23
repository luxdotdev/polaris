/**
 * The Editor in the app: started the first time an editor pane mounts, with
 * the Daemon's files, drafts in `localStorage`, Settings → Editor, and the
 * vim commands wired to tabs and saving.
 */
import { editPlaces } from "../../../routes/history.ts";
import { editorPlaces, trackPlaces } from "../navigation/places.ts";
import { runNavigation } from "../navigation/run.ts";
import { bindAppRefactors } from "./refactors.ts";
import { indexedDbGroups } from "../refactors/storage.ts";
import type { GroupStore } from "../refactors/group.ts";
import { createAppFormatting } from "../formatting/bridge.ts";
import { settingsStore } from "../../settings/index.ts";
import type { AppState } from "../../../store/store.ts";
import { createBridgeFiles } from "../files/bridge.ts";
import type { EditorFiles } from "../files/port.ts";
import type { KeyValue } from "../model/drafts.ts";
import type { SpillStore } from "../model/draftStore.ts";
import { indexedDbSpill } from "./idbSpill.ts";
import { setVimHandlers } from "../cm/vim.ts";
import { setInlineDiagnostics } from "../cm/inlineDiagnostics.ts";
import { bindOriginsApp } from "../origins/data.ts";
import { setInlineBlame } from "../origins/extension.tsx";
import { setWordWrap } from "../cm/wordWrap.ts";
import { closeTab, saveFile, startEditor } from "./actions.ts";
import {
  configuredLanguageRuntime,
  dirtyKeys,
  isConfigured,
  saveAll,
  setVim,
  unkeptKeys,
} from "./buffers.ts";
import { polaris } from "../../bridge.ts";
import { editorStore } from "./store.ts";
import { bindLanguageSettingsRefresh, openFinder } from "../api.ts";
import { EditorLanguageCoordinator } from "../lsp/integration.ts";
import type { LanguageIdentityLookup } from "../lsp/lifecycle.ts";
import { LanguageQueries } from "../lsp/queries.ts";
import { bindAppLanguageIdentities } from "../lsp/identityComposition.ts";
import { installPredictions } from "../prediction/runtime.ts";

export let editorLanguages: EditorLanguageCoordinator | null = null;

export let editorLanguageQueries: LanguageQueries | null = null;

export const getEditorLanguages = () => configuredLanguageRuntime()?.coordinator ?? editorLanguages;

const prefs = () => {
  const { editorVim, editorAutosave } = settingsStore.getState().sessions;

  return { vim: editorVim, autosave: editorAutosave };
};

const storage = (): KeyValue | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export interface StartInput {
  readonly languageIdentity?: LanguageIdentityLookup;
  readonly subscribeApp?: (changed: () => void) => () => void;
  readonly app: () => AppState;
  /** Previews pass fake files; the app uses the Daemon's. */
  readonly files?: EditorFiles;
  readonly groups?: GroupStore;
  readonly kv?: KeyValue | null;
  readonly canWrite?: (hostKey: string) => boolean;
  /** Where big drafts go when `kv` is given (previews); the app uses IndexedDB. */
  readonly spill?: SpillStore | null;
}

const splitKey = (key: string) => {
  const at = key.indexOf("\u0000");

  return { hostKey: key.slice(0, at), path: key.slice(at + 1) };
};

/** Tells main which files have unsaved edits, so quitting asks only when one does; returns its undo. */
const publishDirty = () => {
  let last = "";

  const publish = () => {
    const keys = dirtyKeys();
    const sig = `${keys.join("\n")}|${[...unkeptKeys()].join("\n")}`;

    if (sig === last) return;
    last = sig;
    const unkept = unkeptKeys();

    void polaris().request("editor.publishDirty", {
      files: keys.map((key) => ({ ...splitKey(key), unkept: unkept.has(key) })),
    });
  };

  const stopStore = editorStore.subscribe((state, previous) => {
    if (state.buffers !== previous.buffers) publish();
  });

  const stopEvents = polaris().onAppEvent((event) => {
    if (event.kind !== "editor-save-all") return;
    void saveAll("quit").then((ok) => polaris().request("editor.savedAll", { ok }));
  });

  return () => {
    stopStore();
    stopEvents();
  };
};

/** Starts the Editor once per window; later calls do nothing. */
export const ensureEditor = ({
  app,
  files,
  kv,
  spill,
  canWrite,
  groups,
  languageIdentity,
  subscribeApp,
}: StartInput) => {
  if (isConfigured()) {
    const retained = configuredLanguageRuntime();
    editorLanguages = retained?.coordinator ?? editorLanguages;
    editorLanguageQueries = retained?.queries ?? editorLanguageQueries;
    editorLanguages?.refreshHosts();

    return;
  }

  if (languageIdentity === undefined && subscribeApp !== undefined) {
    const disposeIdentities = bindAppLanguageIdentities({
      hosts: () => app().hosts,
      api: () => polaris().languages,
      subscribe: subscribeApp,
    });

    globalThis.addEventListener("pagehide", disposeIdentities, { once: true });
  }

  editPlaces.current = editorPlaces;
  globalThis.addEventListener("pagehide", trackPlaces(), { once: true });

  editorLanguages = new EditorLanguageCoordinator(app, undefined, languageIdentity);
  editorLanguageQueries = new LanguageQueries(editorLanguages);
  bindLanguageSettingsRefresh((hostKey, workspaceId) =>
    editorLanguages?.refreshSettings(hostKey, workspaceId)
  );
  editorLanguages.setCommands((key, action) => runNavigation(key, action, editorLanguageQueries));
  subscribeApp?.(() => editorLanguages?.refreshHosts());

  bindOriginsApp(app);

  const has = (hostKey: string, capability: string) =>
    app()
      .hosts.find((h) => h.key === hostKey)
      ?.status.capabilities.some((c) => c === capability) ?? false;

  const editorFiles = files ?? createBridgeFiles(has);
  const groupStore = groups ?? (kv === undefined ? indexedDbGroups() : undefined);
  const draftStorage = kv === undefined ? storage() : kv;

  startEditor({
    languageRuntime: { coordinator: editorLanguages, queries: editorLanguageQueries },
    languages: editorLanguages,
    files: editorFiles,
    groups: groupStore,
    formatting: createAppFormatting(app),
    kv: draftStorage,
    spill: kv === undefined ? indexedDbSpill() : (spill ?? null),
    prefs,
    canWrite: canWrite ?? ((hostKey) => has(hostKey, "files.write")),
    hostLabel: (hostKey) => app().hosts.find((h) => h.key === hostKey)?.label ?? hostKey,
    hostHome: (hostKey) => app().hosts.find((h) => h.key === hostKey)?.status.host?.homeDir ?? null,
  });

  if (groupStore !== undefined) {
    const disposeRefactors = bindAppRefactors({
      app,
      languages: editorLanguages,
      groups: groupStore,
      files: editorFiles,
      kv: draftStorage,
      subscribeApp,
    });

    globalThis.addEventListener("pagehide", disposeRefactors, { once: true });
  }

  setVimHandlers({
    save: (file) => saveFile(file.hostKey, file.path, "vim"),
    // After vim has finished the command: closing destroys the view it is still using.
    close: (file) => setTimeout(() => closeTab(file.hostKey, file.workspaceId, file.path), 0),
    find: openFinder,
    mode: (view, mode) => {
      if (editorStore.getState().active?.view === view) editorStore.setState({ vimMode: mode });
    },
  });

  globalThis.addEventListener("pagehide", publishDirty(), { once: true });
  const removePredictions = installPredictions(app, subscribeApp);
  globalThis.addEventListener("pagehide", removePredictions, { once: true });

  if (prefs().vim) void setVim(true);
  setInlineDiagnostics(settingsStore.getState().sessions.editorInlineDiagnostics);
  setInlineBlame(settingsStore.getState().sessions.editorInlineBlame);
  setWordWrap(settingsStore.getState().appearance.wordWrap);

  const stopSettings = settingsStore.subscribe((state, previous) => {
    if (state.sessions.editorVim !== previous.sessions.editorVim)
      void setVim(state.sessions.editorVim);
    setInlineDiagnostics(state.sessions.editorInlineDiagnostics);
    setInlineBlame(state.sessions.editorInlineBlame);
    setWordWrap(state.appearance.wordWrap);
  });

  globalThis.addEventListener("pagehide", stopSettings, { once: true });
};
