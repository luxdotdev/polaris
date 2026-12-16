/**
 * Entry point for `@polaris/web`: the first run (sign-in, the passkey step, Your hosts), then the
 * Desktop App's renderer over the Relay. The Account Server is a dev fake until W2's client lands.
 */
import "./styles.css";
import { createFakeAuth } from "./ui/fakeAuth.ts";
import { previewOptions } from "./ui/preview.tsx";
import { startWebApp } from "./ui/start.tsx";

const root = document.getElementById("root");

if (root !== null) {
  const preview = import.meta.env.DEV ? previewOptions(location.hash) : null;

  startWebApp(root, preview ?? { auth: createFakeAuth() });
}
