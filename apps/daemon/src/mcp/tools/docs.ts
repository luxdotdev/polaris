import { answerDocs, DocsInput, docsAnnotations, docsDescription } from "@polaris/docs/tool";
import { Effect } from "effect";
import { VERSION } from "../../service/platform.ts";
import { sessionTool, text } from "./session.ts";
import { rejection, type BoundTool } from "./shared.ts";

/** No bundle parsing, I/O or timers until a caller asks for docs. */
export const docsTool = (): BoundTool => ({
  ...sessionTool("docs", docsDescription, DocsInput, (input) =>
    Effect.tryPromise({
      try: () => import("./docsBundle.ts"),
      catch: () =>
        rejection(
          "E-DOCS-BUNDLE",
          "The embedded docs bundle could not be loaded.",
          "Reinstall this Daemon release, then call docs again."
        ),
    }).pipe(
      Effect.map(({ bundle }) => {
        const answer = answerDocs(bundle, input, { version: VERSION });

        if (answer.structured !== undefined)
          return {
            ...text([answer.text]),
            isError: answer.isError,
            structuredContent: answer.structured,
          };

        return { ...text([answer.text]), isError: answer.isError };
      })
    )
  ),
  annotations: docsAnnotations,
});
