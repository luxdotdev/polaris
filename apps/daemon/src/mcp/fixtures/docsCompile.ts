/** The compiled smoke must answer without access to a server or the source bundle. */
import { docsTool } from "../tools/docs.ts";

globalThis.fetch = new Proxy(globalThis.fetch, {
  apply: () => {
    throw new Error("The docs tool must work offline");
  },
});

console.log(JSON.stringify(await docsTool().call({ question: "phone notifications" })));
