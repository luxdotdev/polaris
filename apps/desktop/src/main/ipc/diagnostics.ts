/** Settings → Hosts' Export diagnostics: the Host's bundle plus this app's crash log, saved as a zip. */
import { Effect } from "effect";
import type { RequestInput } from "../../shared/contract.ts";
import { type DiagnosticsSaver, exportDiagnostics } from "../diagnostics/index.ts";

export const diagnosticsHandlers = (saver: DiagnosticsSaver | undefined) => ({
  "diagnostics.export": ({ hostKey }: RequestInput<"diagnostics.export">) =>
    saver === undefined
      ? Effect.fail({ code: "Unsupported", message: "Export diagnostics is not available here" })
      : exportDiagnostics(hostKey, saver),
});
