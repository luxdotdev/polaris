/**
 * Entry point for `@polaris/web`: the first run (sign-in, the passkey step, Your hosts), then the
 * Desktop App's renderer over the Relay.
 */
import "./styles.css";
import { webAuth } from "./auth/webAuth.ts";
import { previewOptions } from "./ui/preview.tsx";
import { startWebApp } from "./ui/start.tsx";

const root = document.getElementById("root");

if (root !== null) {
  const preview = import.meta.env.DEV ? previewOptions(location.hash) : null;

  startWebApp(root, preview ?? { auth: webAuth });
}
