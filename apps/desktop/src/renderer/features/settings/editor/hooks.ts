/** Reads and writes for Settings → Editor; each hook owns its lifetime and ignores late replies. */
import * as P from "@polaris/protocol";
import { Schema } from "effect";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { LanguageApi } from "../../../../shared/api.ts";
import { languageIpcError } from "../../../../shared/languageError.ts";
import { LanguageSubscriptionItems } from "../../../../shared/languages.ts";
import {
  type Change,
  openRecord,
  readInto,
  recordKey,
  recordStore,
  recordViewOf,
  stepRecord,
} from "./record.ts";
import { readRecord, updateRecord, type SettingsRecord, type SettingsScope } from "./records.ts";

export type Committed = (scope: SettingsScope) => void;

/** One scope's record, kept outside the component, with changes written one at a time. */
export const useRecord = (
  api: LanguageApi | undefined,
  hostKey: string | null,
  scope: SettingsScope | null,
  committed: Committed
) => {
  const key = hostKey === null || scope === null ? null : recordKey(hostKey, scope);
  const snapshot = useSyncExternalStore(recordStore.subscribe, () => recordStore.get(key ?? ""));

  useEffect(() => {
    if (!api || hostKey === null || scope === null || key === null) return;

    return openRecord(api, hostKey, scope);
  }, [api, hostKey, scope, key]);

  const update = useCallback(
    (change: Change) => {
      if (!api || hostKey === null || key === null) return;
      stepRecord(api, hostKey, key, { type: "change", change }, committed);
    },
    [api, hostKey, key, committed]
  );

  const retry = useCallback(() => {
    if (api && hostKey !== null && scope !== null) readInto(api, hostKey, scope);
  }, [api, hostKey, scope]);

  return { view: recordViewOf(api !== undefined && key !== null, snapshot), update, retry };
};

type LanguageRecords = Partial<Record<P.LanguageSyntaxId, SettingsRecord>>;

const NO_RECORDS: LanguageRecords = {};

/** `read` over what is held, except where a write that answered first left a newer revision. */
const withRead = (held: LanguageRecords, read: ReadonlyArray<SettingsRecord>): LanguageRecords => {
  const revisions = new Map(Object.entries(held).map(([language, r]) => [language, r.revision]));
  const newest = read.filter((r) => r.revision >= (revisions.get(scopeLanguage(r)) ?? 0));

  return { ...held, ...Object.fromEntries(newest.map((r) => [scopeLanguage(r), r])) };
};

/** Language-scope records for every row's languages (a stable array), so switches show what's stored. */
export const useLanguageRecords = (
  api: LanguageApi | undefined,
  hostKey: string | null,
  languages: ReadonlyArray<P.LanguageSyntaxId>,
  committed: Committed
) => {
  // By Host, so a late reply never lands on another Host's rows.
  const [held, setHeld] = useState<Readonly<Record<string, LanguageRecords>>>({});
  const records = held[hostKey ?? ""] ?? NO_RECORDS;

  useEffect(() => {
    if (!api || hostKey === null) return;
    let live = true;

    void Promise.all(
      languages.map((language) =>
        readRecord(api, hostKey, P.LanguageSettingsScope.cases.Language.make({ language }))
      )
    ).then(
      (values) =>
        live && setHeld((h) => ({ ...h, [hostKey]: withRead(h[hostKey] ?? NO_RECORDS, values) })),
      () => undefined
    );

    return () => {
      live = false;
    };
  }, [api, hostKey, languages]);

  const toggle = useCallback(
    async (ids: ReadonlyArray<P.LanguageSyntaxId>, on: boolean) => {
      if (!api || hostKey === null) return;

      const change: Change = (settings) => {
        const { providers: _providers, ...rest } = settings;

        return on ? rest : { ...rest, providers: [] };
      };

      const written = await Promise.all(
        ids.map(async (language) => {
          const scope = P.LanguageSettingsScope.cases.Language.make({ language });
          const current = records[language] ?? (await readRecord(api, hostKey, scope));

          return updateRecord(api, hostKey, current, change);
        })
      );

      setHeld((h) => ({ ...h, [hostKey]: withRead(h[hostKey] ?? NO_RECORDS, written) }));
      written.forEach((v) => committed(v.scope));
    },
    [api, hostKey, records, committed]
  );

  return { records, toggle };
};

const scopeLanguage = (record: SettingsRecord) =>
  P.LanguageSettingsScope.match(record.scope, {
    App: () => "app",
    Language: (scope) => scope.language,
    Host: () => "host",
    Workspace: () => "workspace",
  });

export interface HostLanguages {
  readonly catalog: P.LanguageCatalog | null;
  /** The Host's installation and Prerequisite facts per tool (`languages.host.state`). */
  readonly availability: ReadonlyArray<P.LanguageHostToolState>;
  readonly failed: boolean;
}

const EMPTY: HostLanguages = { catalog: null, availability: [], failed: false };

/** The picked Host's catalog and installation state, kept current by its feed. */
export const useHostLanguages = (
  api: LanguageApi | undefined,
  hostKey: string | null
): HostLanguages => {
  const [state, setState] = useState<HostLanguages>(EMPTY);

  useEffect(() => {
    setState(EMPTY);

    if (!api || hostKey === null) return;
    let live = true;
    let unsubscribe = () => {};

    const received = (host: P.LanguageHostState) => {
      if (live) setState((s) => ({ ...s, availability: host.tools }));
    };

    const load = async () => {
      const reply = await api.request("languages.catalog", { hostKey });

      if (!reply.ok) throw languageIpcError(reply.error);
      const catalog = Schema.decodeUnknownSync(P.LanguageCatalog)(reply.value);

      if (!live) return;
      setState({ catalog, availability: [], failed: false });

      // An empty list is the whole catalog; the feed opens with a full snapshot.
      unsubscribe = api.subscribe(
        "languages.host.state.watch",
        { hostKey, toolIds: [], refresh: false },
        {
          items: (items) =>
            items.forEach((item) =>
              received(
                Schema.decodeUnknownSync(LanguageSubscriptionItems["languages.host.state.watch"])(
                  item
                )
              )
            ),
          end: () => undefined,
        }
      );
    };

    load().catch(() => live && setState({ ...EMPTY, failed: true }));

    return () => {
      live = false;
      unsubscribe();
    };
  }, [api, hostKey]);

  return state;
};
