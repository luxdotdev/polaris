/**
 * Where a Service answers: its `<name>.origin` variable in the Requests environment
 * (`http-client.env.json`, ADR 0098), else the local origin its scripts, code or Dockerfile imply.
 */
import type { OriginSource, ServiceFramework } from "@polaris/protocol";

/** The Requests variable that sets a Service's origin: `api.origin` for the Service `api`. */
export const originVariable = (name: string) => `${name}.origin`;

/** An absolute http(s) URL without a trailing slash, or undefined for anything else. */
const baseUrl = (value: string | undefined) => {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const parsed = new URL(value);

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;

  const base = `${parsed.origin}${parsed.pathname}`;
  let end = base.length;

  while (end > 0 && base[end - 1] === "/") end -= 1;

  return base.slice(0, end);
};

const SCRIPT_PORT = /(?:\s-p|--port)[\s=]+(\d{2,5})\b|\bPORT=(\d{2,5})\b/;

const CODE_PORT =
  /\.listen\(\s*(\d{2,5})\b|\bport\s*:\s*(\d{2,5})\b|\bPORT\s*\?\?\s*(\d{2,5})\b|\bPORT\s*\|\|\s*(\d{2,5})\b/;

const EXPOSE = /^[ \t]*EXPOSE[ \t]+(\d{2,5})/im;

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
  name: string,
  environment: Readonly<Record<string, string>>,
  evidence: OriginEvidence
): ServiceOrigin => {
  const set = baseUrl(environment[originVariable(name)]);

  if (set !== undefined) return { origin: set, originSource: "environment" };
  const inferred = inferredOrigin(evidence);

  return inferred === undefined
    ? { origin: null, originSource: null }
    : { origin: inferred, originSource: "inferred" };
};
