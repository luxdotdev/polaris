/**
 * Rename (F2): a one-line field anchored under the symbol, styled like the dialog card's input.
 * ↵ asks the language server; a single answer goes straight to edit acceptance.
 */
import { cn, REVEAL_MOTION } from "@polaris/ui";
import { useEffect, useState, type KeyboardEvent } from "react";
import type { LanguageQueries } from "../lsp/queries.ts";
import { editorLanguageQueries } from "../runtime/app.ts";
import { viewOf } from "../runtime/buffers.ts";
import {
  cancelRename,
  dropRename,
  editRename,
  type RenamePhase,
  renameKey,
  submitRename,
  useRenamePhase,
} from "./rename.ts";
import { useRenameField, type RenameField as Field } from "./store.ts";

const PHASE_TEXT: Readonly<Record<RenamePhase, string>> = {
  editing: "↵ Rename",
  asking: "Renaming…",
  none: "Nothing to rename here. If the file just opened, try again in a moment.",
  handedOn: "Renaming…",
  cancelled: "",
};

type Lookup = Pick<LanguageQueries, "lookup">;

const Form = ({ field, queries }: { readonly field: Field; readonly queries: Lookup | null }) => {
  const key = renameKey(field);
  const [name, setName] = useState(field.initial);
  const phase = useRenamePhase(key);
  const focusFile = () => viewOf(field.key)?.focus();

  // Unmounted while asking (another tab shows, the file closes): the answer runs nothing.
  useEffect(() => () => dropRename(key), [key]);

  const submit = () => {
    if (queries === null || name.trim() === "" || name === field.initial) {
      if (cancelRename(key)) focusFile();

      return;
    }

    void submitRename(key, field.key, name.trim(), queries, focusFile);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();

      if (cancelRename(key)) focusFile();
    }

    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Rename symbol"
      data-testid="rename-field"
      className={cn(
        REVEAL_MOTION,
        "rounded-row border-hairline bg-surface-raised shadow-float fixed z-50 flex w-72 flex-col border"
      )}
      style={{ left: field.left, top: field.bottom + 4 }}
    >
      <input
        autoFocus
        aria-label="New name"
        value={name}
        spellCheck={false}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setName(event.currentTarget.value);
          editRename(key);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => void cancelRename(key, "blur")}
        className="text-code text-text-strong caret-text-strong placeholder:text-text-faint h-9 bg-transparent px-3 font-mono outline-hidden"
      />
      <p className="border-hairline text-caption text-text-subtle flex justify-between border-t px-3 py-1.5">
        <span role="status">{PHASE_TEXT[phase]}</span>
        <span>esc</span>
      </p>
    </div>
  );
};

export const RenameField = ({ queries }: { readonly queries?: Lookup }) => {
  const field = useRenameField();

  return field === null ? null : (
    <Form key={renameKey(field)} field={field} queries={queries ?? editorLanguageQueries} />
  );
};
