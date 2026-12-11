/** SR-02's Editing card: Vim, autosave, format on save, inline diagnostics and blame, a switch each. */
import * as P from "@polaris/protocol";
import { SettingsButton, SettingsCard, SettingsToggleRow, SettingsWell } from "@polaris/ui";
import { currentKeyPlatform, shortcutLabel } from "../../../../shared/chord.ts";
import { commandShortcut, digitChord } from "../../../../shared/keymap.ts";
import type { ReactNode } from "react";
import { RecordView, shownRecord } from "./record.ts";
import { withKey } from "./records.ts";

const vimCaption = () => {
  const chip = shortcutLabel(digitChord(0, currentKeyPlatform()) ?? "Ctrl+1");

  return `:w, :q, :wq, :e · ${commandShortcut("editor.findFile")} and ${chip}…9 still work`;
};

type Change = (settings: P.LanguageSettingsPatch) => P.LanguageSettingsPatch;

export interface EditorKeys {
  readonly vim: boolean;
  readonly autosave: boolean;
  readonly onVim: (on: boolean) => void;
  readonly onAutosave: (on: boolean) => void;
  readonly inlineDiagnostics: boolean;
  readonly onInlineDiagnostics: (on: boolean) => void;
  readonly inlineBlame: boolean;
  readonly onInlineBlame: (on: boolean) => void;
  /** The commit messages' Harness and Model chips; absent in tests. */
  readonly commitMessages?: ReactNode;
}

/** What the card says about the App-scope record, beside its switches. */
const statusOf = (view: RecordView) =>
  RecordView.$match(view, {
    Unavailable: () => "Format on save needs a newer Polaris",
    Reading: () => undefined,
    ReadFailed: () => "Couldn't read these preferences",
    Ready: () => undefined,
    SaveFailed: () => "Couldn't save the last change · try again",
  });

export const Preferences = ({
  view,
  onChange,
  onRetry,
  keys,
}: {
  /** The App-scope language settings record. */
  readonly view: RecordView;
  readonly onChange: (change: Change) => void;
  readonly onRetry: () => void;
  readonly keys: EditorKeys;
}) => {
  const record = shownRecord(view);
  const formatOnSave = record?.settings.formatOnSave ?? true;

  const on = [
    keys.vim,
    keys.autosave,
    formatOnSave,
    keys.inlineDiagnostics,
    keys.inlineBlame,
  ].filter(Boolean).length;

  return (
    <SettingsCard
      title="Editing"
      aside={`${on} of 5 on`}
      status={statusOf(view)}
      action={
        RecordView.$is("ReadFailed")(view) ? (
          <SettingsButton onClick={onRetry}>Try again</SettingsButton>
        ) : undefined
      }
    >
      <SettingsWell>
        <SettingsToggleRow
          title="Vim mode"
          caption={vimCaption()}
          checked={keys.vim}
          onCheckedChange={keys.onVim}
        />
        <SettingsToggleRow
          title="Autosave after a short pause"
          caption="Saves automatically after you stop typing"
          checked={keys.autosave}
          onCheckedChange={keys.onAutosave}
        />
        <SettingsToggleRow
          title="Format on save"
          caption="Each language's formatter, with the workspace's config"
          disabled={record === null}
          checked={formatOnSave}
          onCheckedChange={(next) => onChange(withKey("formatOnSave", next))}
        />
        <SettingsToggleRow
          title="Inline diagnostics"
          caption="Each line's worst problem at its end"
          checked={keys.inlineDiagnostics}
          onCheckedChange={keys.onInlineDiagnostics}
        />
        <SettingsToggleRow
          title="Inline blame"
          caption="The cursor line's author, time and the sessions that wrote it"
          checked={keys.inlineBlame}
          onCheckedChange={keys.onInlineBlame}
        />
      </SettingsWell>
    </SettingsCard>
  );
};
