/**
 * Open files and their editors: loading (with a kept draft), edits, saving
 * against the version on disk, disk changes (reload in place or the
 * conflict), and drafts kept across restarts. One CodeMirror view per open
 * file, alive while any tab shows it.
 */
import { readRefactorState, intervene } from "../refactors/drafts.ts";
import {
  discardRefactorBuffer,
  refactorDocument,
  restoreRefactorDocument,
} from "./refactorBuffers.ts";
import { EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { harnessHue } from "@polaris/ui";
import {
  type EditorFile,
  editorFile,
  onRegistrationsChanged,
  registeredCompartment,
  registeredExtensions,
} from "../cm/extensions.ts";
import {
  createFileState,
  fileCompartment,
  languageCompartment,
  lineEnding,
  lineEndingCompartment,
  readOnlyCompartment,
  vimCompartment,
} from "./editorState.ts";
import { clearFlash, FLASH_MS, reloadPlan, normalized, reloadChanges } from "../cm/reload.ts";
import { SaveCoordinator, type SaveReason } from "../formatting/index.ts";
import { cursorOf } from "../cm/cursor.ts";
import { loadLanguage } from "../cm/languages.ts";
import { currentMode, vimExtension } from "../cm/vim.ts";
import {
  type BufferEffect,
  type BufferEvent,
  type BufferModel,
  canSave,
  type DiskText,
  type FileVersion,
  loaded,
  sameVersion,
  step,
} from "../model/buffer.ts";
import { type Draft, draftMatches, fileKey, workspaceKey } from "../model/drafts.ts";
import { createDraftStore, type DraftStore } from "../model/draftStore.ts";
import { indentLabel, type Indent, lineSeparatorOf } from "../model/indent.ts";
import { languageFor, type LanguageId } from "../model/language.ts";
import type { Unreadable } from "../model/notices.ts";
import type { FileTarget } from "../files/port.ts";
import { editorStore, modelOf, patchBuffer, setBufferModel } from "./store.ts";
import { agentReload, staleAgent } from "./agent.ts";
import type { EditorLanguageLifetime } from "../lsp/lifecycle.ts";

import type { EditorConfig } from "./configuration.ts";

export type { EditorConfig, EditorPrefs } from "./configuration.ts";

/** Edits settle this long before the exact dirty check and the draft write. */
const SETTLE_MS = 300;

/** "Autosave after a short pause" (spec §3). */
export const AUTOSAVE_MS = 1000;

const DELETED = "This file was deleted on disk.";

export interface OpenBuffer {
  languageLifetime: EditorLanguageLifetime | null;
  revision: number;
  draftRevisionOffset: number;
  refactor: boolean;
  save: SaveCoordinator | null;
  /** These three change when the file is renamed under its editor (`moveBuffer`). */
  key: string;
  file: EditorFile;
  target: FileTarget;
  view: EditorView | null;
  indent: Indent | null;
  unwatch: (() => void) | null;
  settle: ReturnType<typeof setTimeout> | null;
  autosave: ReturnType<typeof setTimeout> | null;
  flash: ReturnType<typeof setTimeout> | null;
  scroll: StateEffect<unknown> | null;
  reveal: { readonly line: number; readonly column: number } | null;
  readonly onEdit: (file: EditorFile) => void;
  readonly onDirectory: () => void;
  /** Set for an open the user asked for: it can't be read, so the caller drops the tab and says why. */
  readonly onUnreadable: ((reason: Unreadable) => void) | null;
}

let config: EditorConfig | null = null;

const open = new Map<string, OpenBuffer>();

let vim: Extension = [];

let store: DraftStore | null = null;

export const configureEditor = (next: EditorConfig | null) => {
  config = next;
  store = next === null ? null : createDraftStore(next.kv, next.spill ?? null);
};

const drafts = (): DraftStore => {
  if (store === null) throw new Error("the editor isn't configured");

  return store;
};

export const editorDraftStore = () => drafts();

export const isConfigured = () => config !== null;

/** Read the language owner already retained by open buffers, including after a dev hot reload. */
export const configuredLanguageRuntime = () => config?.languageRuntime;

export const hostOf = (hostKey: string) => ({
  label: need().hostLabel(hostKey),
  home: need().hostHome(hostKey),
});

const need = (): EditorConfig => {
  if (config === null) throw new Error("the editor isn't configured");

  return config;
};

export const bufferOf = (key: string): OpenBuffer | undefined => open.get(key);

export const viewOf = (key: string): EditorView | null => open.get(key)?.view ?? null;

const textOf = (view: EditorView) => view.state.sliceDoc();

/** Who changed a file on disk, if an agent session is known to be editing it. */
const changedBy = (file: EditorFile): string | null => {
  const kind = editorStore
    .getState()
    .agentFiles[workspaceKey(file.hostKey, file.workspaceId)]?.get(file.path);

  return kind === undefined ? null : harnessHue(kind).name;
};

const keepDraft = (buffer: OpenBuffer) => {
  const model = modelOf(buffer.key);

  if (model === null || buffer.view === null) return false;
  const { hostKey, path } = buffer.file;

  let kept = true;

  if (model.dirty && buffer.refactor) return true;

  if (model.dirty)
    kept = drafts().write({ hostKey, path, text: textOf(buffer.view), base: model.version });
  else drafts().drop(hostKey, path);

  if (editorStore.getState().buffers[buffer.key]?.unkept === kept)
    patchBuffer(buffer.key, { unkept: !kept });

  return kept;
};

const applyEffect = (buffer: OpenBuffer, effect: BufferEffect) => {
  const view = buffer.view;

  if (effect === null || view === null) return;
  const separator = lineSeparatorOf(effect.text);

  // The disk switched line endings (QCHECK): adopt them first, so the reload and later saves keep them.
  if (separator !== view.state.lineBreak) {
    view.dispatch({ effects: lineEndingCompartment.reconfigure(lineEnding(separator)) });
  }

  const plan = reloadPlan(view.state, effect.text);

  if (plan === null) return;
  const active = editorStore.getState().active?.view === view;
  const top = view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;
  const agent = agentReload(buffer.file, plan.spans, active);

  view.dispatch({ ...plan.spec, effects: [plan.spec.effects ?? [], ...agent.effects].flat() });

  // After the change: these positions are in the reloaded doc.
  if (agent.follow !== null) {
    view.dispatch({ effects: EditorView.scrollIntoView(agent.follow, { y: "center" }) });
  } else if (plan.rewrote) {
    const line = view.state.doc.line(Math.min(top, view.state.doc.lines));

    view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start" }) });
  }

  if (buffer.flash !== null) clearTimeout(buffer.flash);
  buffer.flash = setTimeout(() => {
    buffer.flash = null;
    buffer.view?.dispatch(clearFlash);
  }, FLASH_MS);
};

/** Steps the buffer's model and applies what follows; false when the file isn't loaded. */
const send = (buffer: OpenBuffer, event: BufferEvent): BufferModel | null => {
  const model = modelOf(buffer.key);

  if (model === null) return null;
  const next = step(model, event);

  setBufferModel(buffer.key, next.model);
  applyEffect(buffer, next.effect);
  keepDraft(buffer);

  return next.model;
};

/** Exact: compares the whole text, after edits settle (the dirty dot shows at once on any edit). */
const settleDirty = (buffer: OpenBuffer) => {
  buffer.settle = null;
  const model = modelOf(buffer.key);

  if (model === null || buffer.view === null) return;
  send(buffer, { kind: "edited", dirty: textOf(buffer.view) !== model.base });
};

const scheduleAutosave = (buffer: OpenBuffer) => {
  if (buffer.autosave !== null) clearTimeout(buffer.autosave);
  buffer.autosave = need().prefs().autosave
    ? setTimeout(() => {
        buffer.autosave = null;
        void saveBuffer(buffer.key, "autosave");
      }, AUTOSAVE_MS)
    : null;
};

const onEdited = (buffer: OpenBuffer) => {
  buffer.refactor = false;
  const model = modelOf(buffer.key);

  if (model !== null && !model.dirty) setBufferModel(buffer.key, { ...model, dirty: true });
  buffer.onEdit(buffer.file);

  if (buffer.settle !== null) clearTimeout(buffer.settle);
  buffer.settle = setTimeout(() => settleDirty(buffer), SETTLE_MS);

  if (!buffer.refactor) scheduleAutosave(buffer);
};

let cursorTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * The status bar and breadcrumbs follow the cursor after the keystroke has painted: one
 * report per burst, so typing's own frame only carries the editor's work (QCHECK latency).
 */
const reportCursor = (update: ViewUpdate) => {
  if (editorStore.getState().active?.view !== update.view || cursorTimer !== null) return;
  cursorTimer = setTimeout(() => {
    cursorTimer = null;
    const view = editorStore.getState().active?.view;

    if (view !== undefined) editorStore.setState({ cursor: cursorOf(view.state) });
  }, 0);
};

const updateListener = (buffer: OpenBuffer) =>
  EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      buffer.revision++;
      buffer.save?.invalidate();
      buffer.languageLifetime?.edited();
    }

    const edited = update.transactions.some((tr) => tr.docChanged && !tr.isUserEvent("reload"));

    if (edited) onEdited(buffer);

    if (update.selectionSet || update.docChanged || update.focusChanged) reportCursor(update);
  });

export const revealLine = (view: EditorView, line: number, column: number) => {
  const doc = view.state.doc;
  const at = doc.line(Math.max(1, Math.min(line, doc.lines)));
  const pos = Math.min(at.from + Math.max(0, column - 1), at.to);

  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "nearest", yMargin: 80 }),
  });
};

interface StartingPoint {
  readonly text: string;
  readonly model: BufferModel;
}

/** The text to show and the model, from the disk and any kept draft. */
const startingPoint = (draft: Draft | null, disk: DiskText): StartingPoint => {
  if (draft === null || draft.text === disk.text) return { text: disk.text, model: loaded(disk) };

  // A draft made on an older disk: keep the edits, and show the disk's change as a conflict.
  if (!draftMatches(draft, disk.version)) {
    return {
      text: draft.text,
      model: { ...loaded(disk), dirty: true, conflict: { theirs: disk, by: null } },
    };
  }

  return { text: draft.text, model: { ...loaded(disk), dirty: true } };
};

const mount = (buffer: OpenBuffer, disk: DiskText, readOnly: boolean, draft: Draft | null) => {
  const { text, model } = startingPoint(draft, disk);

  const { state, indent } = createFileState({
    file: buffer.file,
    text,
    readOnly,
    vim,
    onUpdate: updateListener(buffer),
  });

  buffer.view = new EditorView({ state });
  buffer.indent = indent;
  setBufferModel(buffer.key, model);
  buffer.languageLifetime =
    need().languages?.mount({
      file: buffer.file,
      root: buffer.target.root,
      view: buffer.view,
      revision: () => buffer.revision,
    }) ?? null;

  if (buffer.reveal !== null) revealLine(buffer.view, buffer.reveal.line, buffer.reveal.column);
  buffer.reveal = null;
  const view = buffer.view;

  const detectedLanguage = languageFor(buffer.file.path, text.slice(0, 200).split("\n")[0]);
  void loadLanguage(detectedLanguage).then((ext) => {
    if (
      buffer.view !== view ||
      editorStore.getState().buffers[buffer.key]?.language !== detectedLanguage
    )
      return;
    view.dispatch({ effects: languageCompartment.reconfigure(ext) });
    patchBuffer(buffer.key, { grammar: true });
  });
};

const onDiskChange = async (buffer: OpenBuffer, version: FileVersion | null) => {
  // The watch alone says whether the file is there, so a restore with the same bytes clears it too.
  if (editorStore.getState().buffers[buffer.key]?.deleted !== (version === null))
    patchBuffer(buffer.key, { deleted: version === null });

  if (version === null) {
    buffer.save?.invalidate();

    return;
  }

  const model = modelOf(buffer.key);

  if (model === null || buffer.view === null) return;

  // The file is there again, so a save refused for its deletion no longer stands.
  if (model.error === DELETED) setBufferModel(buffer.key, { ...model, error: null });

  if (model.version !== null && sameVersion(model.version, version)) return;
  buffer.save?.invalidate();
  const result = await need().files.read(buffer.target);

  if (result.kind !== "text" || buffer.view === null) return;
  send(buffer, {
    kind: "disk",
    disk: result,
    doc: textOf(buffer.view),
    by: changedBy(buffer.file),
  });
};

const watchUnreadable = (buffer: OpenBuffer) => {
  if (buffer.unwatch !== null) return;
  buffer.unwatch = need().files.watch(buffer.target, () => void load(buffer));
};

const loads = new WeakMap<OpenBuffer, number>();

const load = async (buffer: OpenBuffer) => {
  const generation = (loads.get(buffer) ?? 0) + 1;
  loads.set(buffer, generation);
  const current = () => open.get(buffer.key) === buffer && loads.get(buffer) === generation;
  const { files } = need();

  try {
    const result = await files.read(buffer.target);

    if (!current()) return;

    if (result.kind === "missing" && buffer.onUnreadable !== null) {
      buffer.onUnreadable(result);

      return;
    }

    if (result.kind !== "text") {
      patchBuffer(buffer.key, { status: result, deleted: false, draft: false });
      watchUnreadable(buffer);

      return;
    }

    const legacy = await drafts().read(buffer.file.hostKey, buffer.file.path);
    const groups = need().groups;
    const restored = await readRefactorState(groups, buffer.file.hostKey, buffer.file.path, legacy);

    if (!current()) return;
    mount(
      buffer,
      result,
      editorStore.getState().buffers[buffer.key]?.readOnly ?? false,
      restored.draft
    );

    restoreRefactorDocument(buffer, restored.document);

    buffer.unwatch?.();
    buffer.unwatch = files.watch(buffer.target, (version) => void onDiskChange(buffer, version));
  } catch (cause) {
    if (!current()) return;
    const message = cause instanceof Error ? cause.message : String(cause);

    if (/EISDIR|is a directory/i.test(message)) {
      buffer.onDirectory();

      return;
    }

    if (buffer.onUnreadable === null)
      patchBuffer(buffer.key, { status: { kind: "error", message }, draft: false });
    else buffer.onUnreadable({ kind: "error", message });
  }
};

export interface OpenInput {
  readonly file: EditorFile;
  readonly root: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly onEdit: (file: EditorFile) => void;
  /** The path was a folder: the caller drops its tab. */
  readonly onDirectory: () => void;
  readonly onUnreadable?: (reason: Unreadable) => void;
}

/** The file's buffer, loading it if new; reveals `line` once it has loaded. */
export const ensureBuffer = (input: OpenInput): OpenBuffer => {
  const key = fileKey(input.file.hostKey, input.file.path);
  const reveal = input.line === null ? null : { line: input.line, column: input.column ?? 1 };
  const existing = open.get(key);

  if (existing !== undefined) {
    if (reveal !== null && existing.view !== null)
      revealLine(existing.view, reveal.line, reveal.column);
    else if (reveal !== null) existing.reveal = reveal;

    return existing;
  }

  const buffer: OpenBuffer = {
    languageLifetime: null,
    revision: 0,
    draftRevisionOffset: 0,
    refactor: false,
    save: null,
    key,
    file: input.file,
    target: { hostKey: input.file.hostKey, path: input.file.path, root: input.root },
    view: null,
    indent: null,
    unwatch: null,
    settle: null,
    autosave: null,
    flash: null,
    scroll: null,
    reveal,
    onEdit: input.onEdit,
    onDirectory: input.onDirectory,
    onUnreadable: input.onUnreadable ?? null,
  };

  const draft = drafts().has(input.file.hostKey, input.file.path);

  open.set(key, buffer);
  editorStore.setState((s) => ({
    buffers: {
      ...s.buffers,
      [key]: {
        status: { kind: "loading" },
        language: languageFor(input.file.path),
        deleted: false,
        readOnly: !need().canWrite(input.file.hostKey),
        draft,
        grammar: false,
        unkept: false,
      },
    },
  }));
  void load(buffer);

  return buffer;
};

/** Closes a file's editor; a dirty buffer's draft stays for next time. */
export const releaseBuffer = (key: string) => {
  const buffer = open.get(key);

  if (buffer === undefined) return;
  buffer.save?.invalidate();
  buffer.languageLifetime?.dispose();
  buffer.languageLifetime = null;

  if (buffer.settle !== null) {
    clearTimeout(buffer.settle);
    settleDirty(buffer);
  }

  for (const timer of [buffer.autosave, buffer.flash]) if (timer !== null) clearTimeout(timer);
  buffer.unwatch?.();
  buffer.view?.destroy();
  open.delete(key);
  editorStore.setState((s) => {
    const { [key]: _gone, ...buffers } = s.buffers;

    return { buffers, active: s.active?.view === buffer.view ? null : s.active };
  });
};

const savingNow = async (buffer: OpenBuffer, view: EditorView, model: BufferModel) => {
  const text = textOf(view);
  const target = buffer.target;

  send(buffer, { kind: "save-started", text });

  try {
    const result = await need().files.write(target, text, model.version);

    if (open.get(buffer.key) !== buffer || buffer.view !== view) return false;

    if (buffer.target !== target) {
      send(buffer, { kind: "save-failed", message: "The file moved while saving. Try again." });

      return false;
    }

    if (result.kind === "written") {
      const savedRevision = buffer.revision;

      if (text === textOf(view)) buffer.languageLifetime?.saved(savedRevision, result.version);
      send(buffer, { kind: "saved", version: result.version, doc: textOf(view) });

      if (need().groups !== undefined)
        await intervene(
          need().groups!,
          buffer.file.hostKey,
          buffer.file.path,
          refactorDocument(buffer)
        );

      return !modelOf(buffer.key)?.dirty && modelOf(buffer.key)?.conflict === null;
    }

    if (result.kind === "unsupported") {
      // The banner says the Daemon can't save; the edits stay, unsaved.
      send(buffer, { kind: "save-failed", message: "" });
      setReadOnly(buffer.key, true);

      return false;
    }

    if (result.current === null) {
      send(buffer, { kind: "save-failed", message: DELETED });
      patchBuffer(buffer.key, { deleted: true });

      return false;
    }

    send(buffer, { kind: "save-rejected", current: result.current, by: changedBy(buffer.file) });

    return false;
  } catch (cause) {
    if (open.get(buffer.key) !== buffer || buffer.view !== view) return false;
    send(buffer, {
      kind: "save-failed",
      message: cause instanceof Error ? cause.message : String(cause),
    });

    return false;
  }
};

/** Saves one file; true when it is saved (or had nothing to save). */
const writeBuffer = async (key: string): Promise<boolean> => {
  const buffer = open.get(key);
  const model = modelOf(key);

  if (buffer?.view === null || buffer === undefined || model === null) return false;

  if (editorStore.getState().buffers[key]?.readOnly) return false;

  if (buffer.settle !== null) {
    clearTimeout(buffer.settle);
    settleDirty(buffer);
  }

  const settled = modelOf(key) ?? model;

  if (!settled.dirty) return true;

  if (!canSave(settled)) return false;

  return savingNow(buffer, buffer.view, settled);
};

const coordinator = (buffer: OpenBuffer) =>
  new SaveCoordinator(
    {
      snapshot: (reason, clean = false) => {
        const model = modelOf(buffer.key);
        const status = editorStore.getState().buffers[buffer.key];

        if (
          buffer.view === null ||
          model === null ||
          !(clean ? model.saving === null && model.conflict === null : canSave(model)) ||
          status?.readOnly ||
          status?.deleted
        )
          return null;

        return {
          file: buffer.file,
          text: textOf(buffer.view),
          version: buffer.revision,
          diskVersion: model.version,
          reason,
          indent: buffer.indent,
        };
      },
      current: (snapshot) => {
        const model = modelOf(buffer.key);
        const status = editorStore.getState().buffers[buffer.key];

        return (
          open.get(buffer.key) === buffer &&
          buffer.view !== null &&
          buffer.file === snapshot.file &&
          buffer.revision === snapshot.version &&
          model !== null &&
          model.version === snapshot.diskVersion &&
          model.conflict === null &&
          !status?.deleted &&
          !status?.readOnly
        );
      },
      apply: (text) => {
        const view = buffer.view;

        if (view === null) return;
        view.dispatch({
          changes: reloadChanges(view.state.doc.toString(), normalized(view.state, text)),
          userEvent: "input.format",
        });
      },
      write: () =>
        open.get(buffer.key) === buffer ? writeBuffer(buffer.key) : Promise.resolve(false),
    },
    need().formatting
  );

/** Every save path awaits the same preflight; newer dirty text prevents close/quit success. */
const saverOf = (key: string) => {
  const buffer = open.get(key);

  return buffer === undefined ? null : (buffer.save ??= coordinator(buffer));
};

export const saveBuffer = (key: string, reason: SaveReason = "manual"): Promise<boolean> =>
  saverOf(key)?.save(reason) ?? Promise.resolve(false);

/** Formats an open file now, without saving it; true when its text changed. */
export const formatBuffer = (key: string): Promise<boolean> =>
  saverOf(key)?.format() ?? Promise.reject(new Error("The file isn't open."));

export const keepMine = (key: string) => {
  const buffer = open.get(key);

  if (buffer !== undefined) send(buffer, { kind: "keep-mine" });
};

export const takeTheirs = (key: string) => {
  const buffer = open.get(key);

  if (buffer !== undefined) send(buffer, { kind: "take-theirs" });
};

/** The view and file shown in a pane, for the status bar and other features. */
export const activate = (key: string | null) => {
  const buffer = key === null ? undefined : open.get(key);
  const previous = editorStore.getState().active;

  if (previous?.view === buffer?.view) return;

  editorStore.setState({
    active: buffer?.view == null ? null : { ...buffer.file, view: buffer.view },
    indent: buffer?.indent == null ? "Spaces 2" : indentLabel(buffer.indent),
    cursor: buffer?.view == null ? null : cursorOf(buffer.view.state),
    vimMode:
      buffer?.view == null || !need().prefs().vim
        ? editorStore.getState().vimMode
        : currentMode(buffer.view),
  });
};

/** Shows a file's editor in a pane, scrolled where it was; false while it is still loading. */
export const attachView = (key: string, parent: HTMLElement): boolean => {
  const buffer = open.get(key);
  const view = buffer?.view ?? null;

  if (buffer === undefined || view === null) return false;

  if (view.dom.parentElement !== parent) parent.replaceChildren(view.dom);

  if (buffer.scroll !== null) view.dispatch({ effects: buffer.scroll });
  buffer.scroll = null;
  view.requestMeasure();
  activate(key);

  return true;
};

/** Takes a file's editor out of its pane, remembering the scroll. */
export const detachView = (key: string) => {
  const buffer = open.get(key);
  const view = buffer?.view ?? null;

  if (buffer === undefined || view === null) return;

  if (view.dom.isConnected) {
    buffer.scroll = view.scrollSnapshot();
    view.dom.remove();
  }

  if (editorStore.getState().active?.view === view) activate(null);
};

/** Every open file whose view exists, for reconfiguring them all. */
const views = () =>
  [...open.values()].flatMap((b) => (b.view === null ? [] : [{ buffer: b, view: b.view }]));

/** Turns vim mode on or off in every open editor (Settings → Editor → Vim mode). */
export const setVim = async (on: boolean) => {
  const next = on ? await vimExtension() : [];

  if (on !== need().prefs().vim) return;
  vim = next;

  for (const { view } of views()) view.dispatch({ effects: vimCompartment.reconfigure(next) });

  editorStore.setState({ vimMode: on ? "normal" : null });
};

export const setReadOnly = (key: string, readOnly: boolean) => {
  const view = open.get(key)?.view;

  patchBuffer(key, { readOnly });
  view?.dispatch({
    effects: readOnlyCompartment.reconfigure(readOnly ? EditorState.readOnly.of(true) : []),
  });
};

/** Reconfigure the one authoritative view; local syntax remains available without a language Host. */
export const applyBufferLanguage = async (key: string, language: LanguageId) => {
  const buffer = open.get(key);
  const view = buffer?.view;

  if (buffer === undefined || view == null) return;
  patchBuffer(key, { language, grammar: false });
  const extension = await loadLanguage(language);

  if (
    open.get(key) !== buffer ||
    buffer.view !== view ||
    editorStore.getState().buffers[key]?.language !== language
  )
    return;
  view.dispatch({ effects: languageCompartment.reconfigure(extension) });
  patchBuffer(key, { grammar: true });
};

// The agent stopped editing a file, or started a new Turn: last Turn's marks go.
editorStore.subscribe((state, previous) => {
  if (state.agentEdits === previous.agentEdits) return;

  for (const { buffer, view } of views()) {
    const stale = staleAgent(buffer.file, view.state);

    if (stale !== null) view.dispatch({ effects: stale });
  }
});

onRegistrationsChanged(() => {
  for (const { buffer, view } of views()) {
    view.dispatch({
      effects: registeredCompartment.reconfigure(registeredExtensions(buffer.file)),
    });
  }
});

/** Files whose unsaved edit couldn't be kept on this Mac, for the quit prompt. */
export const unkeptKeys = (): ReadonlySet<string> =>
  new Set(
    Object.entries(editorStore.getState().buffers)
      .filter(([, b]) => b.unkept)
      .map(([key]) => key)
  );

/** The files with unsaved edits, open or kept as drafts, for the quit prompt. */
export const dirtyKeys = (): ReadonlyArray<string> =>
  Object.entries(editorStore.getState().buffers)
    .filter(([, b]) => (b.status.kind === "ready" && b.status.model.dirty) || b.draft)
    .map(([key]) => key);

/** Saves every open file with unsaved edits; true when all of them saved. */
export const saveAll = async (reason: SaveReason = "save-all"): Promise<boolean> => {
  const keys = dirtyKeys();

  await Promise.all(keys.map(whenLoaded));
  const results = await Promise.all(keys.map((key) => saveBuffer(key, reason)));

  return results.every(Boolean);
};

/** An open editor follows its file to the new path: view, undo, cursor, dirty state and draft. */
export const rekey = (buffer: OpenBuffer, to: string) => {
  const manual = buffer.languageLifetime?.selectedLanguage() ?? null;
  buffer.save?.invalidate();
  buffer.languageLifetime?.dispose();
  buffer.languageLifetime = null;
  const from = buffer.key;
  const key = fileKey(buffer.file.hostKey, to);

  buffer.key = key;
  buffer.file = { ...buffer.file, path: to };
  buffer.target = { ...buffer.target, path: to };
  open.delete(from);
  open.set(key, buffer);
  buffer.view?.dispatch({
    effects: [
      fileCompartment.reconfigure(editorFile.of(buffer.file)),
      registeredCompartment.reconfigure(registeredExtensions(buffer.file)),
    ],
  });
  buffer.unwatch?.();
  buffer.unwatch = need().files.watch(
    buffer.target,
    (version) => void onDiskChange(buffer, version)
  );
  editorStore.setState((s) => {
    const { [from]: moved, ...buffers } = s.buffers;

    const active =
      s.active !== null && s.active.view === buffer.view ? { ...s.active, path: to } : s.active;

    return { buffers: moved === undefined ? buffers : { ...buffers, [key]: moved }, active };
  });

  if (buffer.view !== null)
    buffer.languageLifetime =
      need().languages?.mount({
        file: buffer.file,
        root: buffer.target.root,
        view: buffer.view,
        revision: () => buffer.revision,
        manual,
      }) ?? null;
};

/** A renamed file keeps its editor, or (not loaded yet) its draft, at the new path. */
export const moveBuffer = async (hostKey: string, from: string, to: string) => {
  const buffer = open.get(fileKey(hostKey, from));
  const draft = await drafts().read(hostKey, from);

  if (buffer !== undefined) rekey(buffer, to);

  if (buffer?.view != null) keepDraft(buffer);
  // The renamed file holds the same bytes, so a kept draft still applies to its version.
  else if (draft !== null)
    drafts().write({ hostKey, path: to, text: draft.text, base: draft.base });
  drafts().drop(hostKey, from);
};

/** Unsaved edits a close would lose: a dirty buffer, or a kept draft for a file not loaded yet. */
export const hasUnsaved = (hostKey: string, path: string): boolean => {
  const buffer = editorStore.getState().buffers[fileKey(hostKey, path)];

  if (buffer === undefined) return drafts().has(hostKey, path);

  return buffer.status.kind === "ready" ? buffer.status.model.dirty : buffer.draft;
};

/** Closes a file's editor and forgets its unsaved edits ("Don't save"). */
export const discardBuffer = (hostKey: string, path: string, current: () => boolean = () => true) =>
  discardRefactorBuffer(hostKey, path, current, drafts(), need().groups, keepDraft);

/** Resolves once the file has loaded (or couldn't be). */
export const whenLoaded = (key: string): Promise<void> =>
  new Promise((resolve) => {
    const done = () => editorStore.getState().buffers[key]?.status.kind !== "loading";

    if (done()) {
      resolve();

      return;
    }

    const off = editorStore.subscribe(() => {
      if (!done()) return;
      off();
      resolve();
    });
  });

/** Test and preview hook: drop every open buffer. */
export const resetBuffers = () => {
  for (const key of Array.from(open.keys())) releaseBuffer(key);
};

export const editImageAsText = (hostKey: string, path: string) => {
  const buffer = open.get(fileKey(hostKey, path));

  if (buffer === undefined) return;
  buffer.target = { ...buffer.target, asText: true };
  patchBuffer(buffer.key, { status: { kind: "loading" } });
  void load(buffer);
};

export const openBuffers = () => [...open.values()];
