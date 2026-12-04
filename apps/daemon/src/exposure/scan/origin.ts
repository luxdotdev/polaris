/**
 * Where a Service answers: the origin `.polaris/services.json` configures for it, else the local
 * one its scripts, code or Dockerfile imply (`http://localhost:<port>`).
 */
import { Option, Schema } from "effect";
import type { OriginSource, ServiceFramework } from "@polaris/protocol";

/** The checkout file that configures Services' origins, keyed by Service id. */
export const SERVICES_CONFIG = ".polaris/services.json";

const ServicesConfig = Schema.Struct({
  services: Schema.Record(
    Schema.String,
    Schema.Struct({ origin: Schema.optionalKey(Schema.String) })
  ),
});

const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(ServicesConfig));

/** An absolute http(s) URL's origin, or undefined for anything else. */
const originOf = (url: string) => {
  try {
    const parsed = new URL(url);

    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
};

/** Each configured Service's origin; an unreadable or malformed file configures none. */
export const configuredOrigins = (text: string | undefined): ReadonlyMap<string, string> => {
  const config = text === undefined ? Option.none() : decodeConfig(text);
  const origins = new Map<string, string>();

  if (Option.isNone(config)) return origins;

  for (const [id, entry] of Object.entries(config.value.services)) {
    const origin = entry.origin === undefined ? undefined : originOf(entry.origin);

    if (origin !== undefined)
      origins.set(id.replace(/^\.\//, "").replace(/\/$/, "") || ".", origin);
  }

  return origins;
};

const SCRIPT_PORT = /(?:\s-p|--port)[\s=]+(\d{2,5})\b|\bPORT=(\d{2,5})\b/;

const CODE_PORT =
  /\.listen\(\s*(\d{2,5})\b|\bport\s*:\s*(\d{2,5})\b|\bPORT\s*\?\?\s*(\d{2,5})\b|\bPORT\s*\|\|\s*(\d{2,5})\b/;

const EXPOSE = /^\s*EXPOSE\s+(\d{2,5})/im;

/** A framework's own development port, when nothing in the Service names one. */
const DEFAULT_PORTS: Partial<Record<ServiceFramework, number>> = { next: 3000 };

const firstPort = (pattern: RegExp, texts: ReadonlyArray<string>) => {
  for (const text of texts) {
    const match = pattern.exec(text);
    const port = match?.slice(1).find((group) => group !== undefined);

    if (port !== undefined) return Number(port);
  }

  return undefined;
};

export interface OriginEvidence {
  readonly frameworks: ReadonlyArray<ServiceFramework>;
  readonly scripts: Readonly<Record<string, string>>;
  readonly sources: ReadonlyArray<string>;
  readonly dockerfile: string | undefined;
}

/** The local origin the Service's development script, code, Dockerfile or framework implies. */
export const inferredOrigin = (evidence: OriginEvidence): string | undefined => {
  const { dev, start, ...rest } = evidence.scripts;
  const scripts = [dev, start, ...Object.values(rest)].filter((script) => script !== undefined);

  const port =
    firstPort(SCRIPT_PORT, scripts) ??
    firstPort(CODE_PORT, evidence.sources) ??
    firstPort(EXPOSE, evidence.dockerfile === undefined ? [] : [evidence.dockerfile]) ??
    evidence.frameworks.flatMap((framework) => DEFAULT_PORTS[framework] ?? [])[0];

  return port === undefined ? undefined : `http://localhost:${port}`;
};

export interface ServiceOrigin {
  readonly origin: string | null;
  readonly originSource: OriginSource | null;
}

export const serviceOrigin = (
  id: string,
  configured: ReadonlyMap<string, string>,
  evidence: OriginEvidence
): ServiceOrigin => {
  const set = configured.get(id);

  if (set !== undefined) return { origin: set, originSource: "configured" };
  const inferred = inferredOrigin(evidence);

  return inferred === undefined
    ? { origin: null, originSource: null }
    : { origin: inferred, originSource: "inferred" };
};
