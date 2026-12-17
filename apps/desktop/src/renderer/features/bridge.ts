/**
 * The bridge the renderer talks through: `window.polaris` in Electron, or a stand-in
 * installed by the Web App (`apps/web`) or fixture previews (`preview/`).
 */
import {
  type ClientCapabilities,
  type ClientCapability,
  type PolarisApi,
  type IpcError,
  resolveClientCapabilities,
} from "../../shared/api.ts";
import { readPlatformFrom } from "../../shared/platform.ts";
import { traceRequests } from "./selfTraces/actions.ts";

let standIn: PolarisApi | null = null;

/** The raw bridge without trace wrapping, or null when mounted alone in a test. */
export const rawBridge = (): PolarisApi | null =>
  standIn ??
  (typeof window !== "undefined" && "polaris" in window ? (window.polaris ?? null) : null);

readPlatformFrom(() => rawBridge()?.platform);

/** Its requests join the user action in progress, if any (selfTraces/actions.ts). */
export const polaris = (): PolarisApi => traceRequests(standIn ?? window.polaris);

/** Web App and previews: install a bridge implementation in place of `window.polaris`. */
export const standInBridge = (api: PolarisApi | null) => {
  standIn = api;
};

/** False where nothing stands behind the bridge: a component mounted alone in a test. */
export const hasBridge = (): boolean => rawBridge() !== null;

/** What this Client supports; absent overrides default to the full Desktop App set. */
export const clientCapabilities = (): ClientCapabilities =>
  resolveClientCapabilities(rawBridge()?.capabilities);

/** Whether this Client supports `capability`. */
export const hasClientCapability = (capability: ClientCapability): boolean =>
  clientCapabilities()[capability];

/** Reopening on the same connection cannot lift a grant refusal or add a missing feature. */
export const feedRefused = (error: IpcError | null) =>
  error?.code === "NotGranted" || error?.code === "Unsupported";
