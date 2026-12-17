/**
 * Runs a renderer test as one Client (ENG-1705): the Desktop App, with every capability, or the
 * Web App, with its capability set on whatever bridge the test installed (a fake one if none).
 */
import { WEB_CLIENT_CAPABILITIES } from "../../shared/api.ts";
import { rawBridge, standInBridge } from "../features/bridge.ts";
import { installFakeBridge } from "./bridge.testing.ts";

export type TestClient = "Desktop App" | "Web App";

export const CLIENTS: Array<TestClient> = ["Desktop App", "Web App"];

/** Makes the bridge `client`'s; call after installing any fake bridge, and `standInBridge(null)` after. */
export const actAs = (client: TestClient) => {
  if (client === "Desktop App") return;

  if (rawBridge() === null) installFakeBridge();
  const api = rawBridge();

  if (api !== null) standInBridge({ ...api, capabilities: WEB_CLIENT_CAPABILITIES });
};
