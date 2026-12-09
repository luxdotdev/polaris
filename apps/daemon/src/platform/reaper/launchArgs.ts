import { fileURLToPath } from "node:url";
import { isEmbeddedPath } from "../detect.ts";

export const DARWIN_BOOTSTRAP = "polaris-darwin-bootstrap";

export const DARWIN_OWNER_READY = "polaris-darwin-owner-ready";

export const supervisorArgs = () =>
  isEmbeddedPath(import.meta.path)
    ? ["process-supervisor"]
    : [
        "--no-env-file",
        fileURLToPath(new URL("../../main.ts", import.meta.url)),
        "process-supervisor",
      ];
