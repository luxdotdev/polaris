/**
 * Entry point for `@polaris/web`: creates a Relay bridge with injected credentials (currently a
 * dev fake until W2 supplies the real OIDC/BFF + WebCrypto credentials) and mounts the renderer.
 */
import "./styles.css";
import { createHostSource, createRelayBridge } from "./bridge/index.ts";
import { createFakeCredentials } from "./fakeCredentials.ts";
import { mountWebApp } from "./mount.tsx";

const root = document.getElementById("root");

if (root !== null) {
  const hosts = createHostSource();
  const credentials = createFakeCredentials();
  const bridge = createRelayBridge({ credentials, hosts });

  mountWebApp(root, bridge);
}
