declare module "../vendor/specs/*.mjs" {
  import type { FigSpec } from "./figTypes.ts";

  const spec: FigSpec;
  export default spec;
}
