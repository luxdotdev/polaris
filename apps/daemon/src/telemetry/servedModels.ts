/**
 * The Model list polaris.lux.dev serves (ADR 0172): fetched on the sender's hourly tick, at most
 * once a day, and kept beside the Report queue. Until it has one, the Daemon folds by its build.
 */
import {
  ServedModel,
  ServedModelList,
  TELEMETRY_MODELS_URL,
  TELEMETRY_MODELS,
} from "@polaris/telemetry/report";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";
import type { TelemetryFetch } from "@polaris/telemetry/send";
import { Option, Schema } from "effect";

const DAY_MS = 86_400_000;

const MAX_BYTES = 65_536;

const TIMEOUT_MS = 10_000;

const SavedList = Schema.fromJsonString(
  Schema.Struct({ fetchedAt: Schema.Number, models: ServedModelList.fields.models })
);

const decodeSaved = Schema.decodeUnknownOption(SavedList);

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(ServedModelList));

const KNOWN: ReadonlySet<string> = new Set(TELEMETRY_MODELS);

interface Loaded {
  readonly fetchedAt: number;
  readonly models: ReadonlyMap<string, ServedModel>;
}

const loaded = (fetchedAt: number, models: ReadonlyArray<ServedModel>): Loaded => ({
  fetchedAt,
  models: new Map(models.flatMap((id) => (KNOWN.has(id) ? [] : [[id, id] as const]))),
});

export interface ServedModelsOptions {
  readonly path: string;
  readonly now: () => number;
  readonly request?: TelemetryFetch;
  readonly url?: string;
}

export const servedModels = ({
  path,
  now,
  request = fetch,
  url = TELEMETRY_MODELS_URL,
}: ServedModelsOptions) => {
  let list: Loaded | undefined;

  const read = (): Loaded => {
    if (list !== undefined) return list;

    try {
      const saved = decodeSaved(readPrivateFile(path, MAX_BYTES));

      if (Option.isSome(saved)) list = loaded(saved.value.fetchedAt, saved.value.models);
    } catch {
      // An unreadable file counts as no list, and the next fetch replaces it.
    }

    return (list ??= loaded(0, []));
  };

  const fetchList = async (signal: AbortSignal) => {
    const response = await request(url, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });

    if (!response.ok) return Option.none();
    const text = await response.text();

    return text.length > MAX_BYTES ? Option.none() : decodeAnswer(text);
  };

  return {
    current: () => read().models,
    /** Fetches a list older than a day. A failure keeps the one it has; the next tick tries again. */
    refresh: async (signal: AbortSignal) => {
      const at = now();
      const age = at - read().fetchedAt;

      if (age >= 0 && age < DAY_MS) return;

      try {
        const answer = await fetchList(signal);

        if (Option.isNone(answer) || signal.aborted) return;
        list = loaded(at, answer.value.models);
        replacePrivateFile(path, JSON.stringify({ fetchedAt: at, models: answer.value.models }));
      } catch {
        // Offline, or a disk that can't be written: telemetry never fails for this.
      }
    },
  };
};

export type ServedModels = ReturnType<typeof servedModels>;

/** Loads this module once, when something first folds or sends. */
export type LoadServedModels = () => Promise<ServedModels>;
