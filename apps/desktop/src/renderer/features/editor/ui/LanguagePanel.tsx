import { Button } from "@polaris/ui";
import { LANGUAGE_NAMES, LANGUAGES, type LanguageId } from "../model/language.ts";
import { fileKey } from "../model/drafts.ts";
import { editorLanguages, editorLanguageQueries } from "../runtime/app.ts";
import type { ReactNode } from "react";
import { useLanguage, type LanguageRow } from "../lsp/state.ts";
import { PanelView, panelViewOf } from "../lsp/panelView.ts";
import { viewOf } from "../runtime/buffers.ts";

export const LanguageSelector = ({
  hostKey,
  path,
  language,
}: {
  readonly hostKey: string;
  readonly path: string;
  readonly language: LanguageId;
}) => {
  const key = fileKey(hostKey, path);
  const state = useLanguage(key);

  return (
    <label className="text-caption text-text-subtle flex w-full items-center justify-between gap-2">
      <span>Language mode</span>
      <select
        aria-label="File language"
        title="Choose a language for this open file"
        value={state?.manual ?? "auto"}
        onChange={(event) => {
          const value = event.currentTarget.value;
          const selected = Object.keys(LANGUAGES).find((id) => id === value);
          editorLanguages?.select(key, selected === undefined ? null : languageId(selected));
        }}
        className="bg-bg text-text-default focus-visible:outline-starlight rounded-control max-w-48 focus-visible:outline-2"
      >
        <option value="auto">Auto · {LANGUAGE_NAMES[language]}</option>
        {Object.entries(LANGUAGES).map(([id, value]) => (
          <option key={id} value={id}>
            {value.name}
          </option>
        ))}
      </select>
    </label>
  );
};

const languageId = (id: string): LanguageId => {
  for (const key of Object.keys(LANGUAGES))
    if (key === id) {
      // SAFETY: the value was selected from the typed language metadata keys.
      return key as LanguageId;
    }

  return "plain";
};

/**
 * The results panel under the code (Problems, Definitions, References, Code actions…), opened
 * by the language commands (`navigation/commands.ts`). It renders `panelViewOf` (04-12).
 */
export const LanguagePanel = ({
  hostKey,
  path,
}: {
  readonly hostKey: string;
  readonly path: string;
}) => {
  const key = fileKey(hostKey, path);
  const state = useLanguage(key);
  const view = state === undefined ? PanelView.Closed() : panelViewOf(state.tooling, state.panel);

  return PanelView.$match(view, {
    Closed: () => null,
    Loading: ({ title }) => (
      <PanelFrame title={title} panelKey={key}>
        <p role="status" className="text-caption text-text-subtle px-row-x py-gap">
          Loading…
        </p>
      </PanelFrame>
    ),
    Unavailable: ({ title, why }) => (
      <PanelFrame title={title} panelKey={key}>
        <p role="status" className="text-caption text-text-subtle px-row-x py-gap">
          {why}
        </p>
      </PanelFrame>
    ),
    Stale: ({ title }) => (
      <PanelFrame title={title} panelKey={key}>
        <p className="text-caption text-text-subtle px-row-x py-gap">
          The file changed. Run the command again for current results.
        </p>
      </PanelFrame>
    ),
    Empty: ({ title }) => (
      <PanelFrame title={title} panelKey={key}>
        <p className="text-caption text-text-subtle px-row-x py-gap">
          No results for this document. The provider may not support this feature.
        </p>
      </PanelFrame>
    ),
    Rows: ({ title, rows }) => (
      <PanelFrame title={title} panelKey={key}>
        <PanelRows panelKey={key} rows={rows} />
      </PanelFrame>
    ),
    Notice: ({ title, rows }) => (
      <PanelFrame title={title} panelKey={key}>
        <PanelRows panelKey={key} rows={rows} />
      </PanelFrame>
    ),
  });
};

const closeOf = (key: string) => {
  editorLanguageQueries?.close(key);
  viewOf(key)?.focus();
};

const PanelFrame = ({
  title,
  panelKey,
  children,
}: {
  readonly title: string;
  readonly panelKey: string;
  readonly children: ReactNode;
}) => (
  <section
    aria-label={title}
    className="border-hairline bg-surface-raised max-h-64 shrink-0 overflow-auto border-t"
    onKeyDown={(event) => {
      if (event.key === "Escape") closeOf(panelKey);
    }}
  >
    <div className="text-caption text-text-default min-h-row px-row-x flex items-center justify-between">
      <h2>{title}</h2>
      <Button size="sm" variant="ghost" onClick={() => closeOf(panelKey)}>
        Close
      </Button>
    </div>
    {children}
  </section>
);

const PanelRows = ({
  panelKey,
  rows,
}: {
  readonly panelKey: string;
  readonly rows: readonly LanguageRow[];
}) => (
  <ul className="text-caption">
    {rows.map((row, index) => (
      <li key={index} className="border-hairline border-t">
        <button
          type="button"
          onClick={() => void editorLanguageQueries?.navigate(panelKey, row)}
          disabled={row.run === undefined && row.range === undefined}
          className="text-text-default hover:bg-fill-hover focus-visible:outline-starlight px-row-x py-gap flex w-full flex-col items-start gap-1 text-left focus-visible:outline-2"
        >
          <span className="max-w-[min(100%,72ch)] break-words whitespace-pre-wrap">
            {row.label}
          </span>
          <span className="text-text-subtle max-w-full truncate">{row.detail}</span>
        </button>
      </li>
    ))}
  </ul>
);
