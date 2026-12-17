/** Where an ⌥-drop copies files: the session's folder, or nowhere without terminals to run `cp`. */
import { hasClientCapability } from "../bridge.ts";

export const workspaceCopyTarget = (
  path: string,
  shown: string
): { readonly path: string; readonly shown: string } | null =>
  hasClientCapability("terminal") ? { path, shown } : null;
