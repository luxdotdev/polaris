/** One mounted editor's language state, as the coordinator keeps it (`integration.ts`). */
import type { Compartment } from "@codemirror/state";
import type { LanguageId } from "../model/language.ts";
import type { LanguageDiagnosticFeed } from "./diagnostics.ts";
import type { LanguageFeatures } from "./features.ts";
import type { EditorLanguageMount } from "./lifecycle.ts";
import type { DiagnosticPull } from "./pull.ts";
import type { EditorLanguageSession } from "./sessions.ts";
import type { LanguageBuffer } from "./types.ts";

export interface Entry {
  readonly input: EditorLanguageMount;
  readonly features: LanguageFeatures;
  readonly diagnostics: LanguageDiagnosticFeed;
  readonly pull: DiagnosticPull;
  readonly compartment: Compartment;
  readonly read: () => LanguageBuffer;
  groups: EditorLanguageSession[];
  disabled: ReadonlyMap<string, readonly string[]>;
  detach: (() => void)[];
  unformat: (() => void) | null;
  controller: AbortController;
  language: LanguageId;
  manual: LanguageId | null;
  stamp: string;
  providerSignature: string;
  paintScheduled: boolean;
  disposed: boolean;
}
