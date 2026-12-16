/**
 * Combines browser-local handlers with core and domain Daemon-forwarded handlers behind
 * `PolarisApi.request`. Hidden/main-only methods return `{ ok: false, error: Unsupported }`.
 */
import type { DeveloperMode } from "@polaris/protocol";
import type {
  Plain,
  RequestInput,
  RequestMethod,
  RequestOutput,
  Result,
} from "../../../desktop/src/shared/api.ts";
import {
  coreDaemonHandlers,
  fail,
  type HostLookup,
  ok,
  type PartialHandlers,
} from "./coreRequests.ts";
import { domainDaemonHandlers } from "./domainRequests.ts";
import { unsupportedError } from "./errors.ts";
import { REQUEST_CLASSIFICATION } from "./classification.ts";
import type { BrowserLocalState } from "./localState.ts";

export interface RequestRouterDeps {
  readonly lookup: HostLookup;
  readonly local: BrowserLocalState;
  readonly developerModes: () => Readonly<Record<string, Plain<DeveloperMode>>>;
  readonly version: string;
}

const localHandlers = ({
  lookup,
  local,
  developerModes,
  version,
}: RequestRouterDeps): PartialHandlers => ({
  "settings.get": async () => ok(local.settingsView()),
  "settings.setTheme": async ({ theme }) => {
    local.patchAppearance({ theme });

    return ok(null);
  },
  "settings.setDensity": async ({ density }) => {
    local.patchAppearance({ density });

    return ok(null);
  },
  "settings.setAppearance": async ({ patch }) => {
    local.patchAppearance(patch);

    return ok(null);
  },
  "settings.setSessions": async ({ patch }) => {
    local.patchSessions(patch);

    return ok(null);
  },
  "settings.setProductTelemetry": async ({ value }) => {
    local.setProductTelemetry(value);

    return ok(null);
  },
  "clientSettings.set": async ({ key, value }) => local.setClientSetting(key, value),
  "clientSettings.undo": async () => ok(null),
  "clientSettings.activity": async () => ok(null),
  "cache.get": async () => ok(local.getCache()),
  "cache.put": async ({ host }) => {
    local.putCache(host);

    return ok(null);
  },
  "cache.flushed": async () => ok(null),
  "shell.openExternal": async ({ url }) => local.openExternal(url),
  "host.retryNow": async ({ hostKey }) => {
    const connection = lookup(hostKey);

    if (connection === undefined)
      return fail({ code: "UnknownHost", message: `no Host "${hostKey}"` });
    connection.retryNow();

    return ok(null);
  },
  "clipboard.write": ({ text }) => local.writeClipboard(text),
  "clipboard.writeSecret": ({ text }) => local.writeClipboard(text),
  "onboarding.welcomeSeen": async () => {
    local.markWelcomeSeen();

    return ok(null);
  },
  "developerMode.hosts": async () => ok(developerModes()),
  "needsYou.publish": async ({ count }) => {
    if (typeof document !== "undefined")
      document.title = count > 0 ? `(${count}) Polaris` : "Polaris";

    return ok(null);
  },
  "selfTraces.state": async () => ok({ enabled: false, version }),
});

export const createRequestHandler = (deps: RequestRouterDeps) => {
  const table: PartialHandlers = {
    ...localHandlers(deps),
    ...coreDaemonHandlers(deps.lookup, (hostKey, sessionDefaults) =>
      deps.local.emit({ kind: "session-defaults", hostKey, sessionDefaults })
    ),
    ...domainDaemonHandlers(deps.lookup),
  };

  return <M extends RequestMethod>(
    method: M,
    input: RequestInput<M>
  ): Promise<Result<RequestOutput<M>>> => {
    const handler = table[method];

    if (handler === undefined || REQUEST_CLASSIFICATION[method].web === "hidden")
      return Promise.resolve(fail(unsupportedError(method)));

    return handler(input);
  };
};
