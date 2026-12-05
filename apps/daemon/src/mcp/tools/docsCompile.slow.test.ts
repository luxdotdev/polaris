import { expect, test } from "bun:test";
import { join } from "node:path";
import { Schema } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { DAEMON_BUILD_OPTIONS } from "../../../../../scripts/daemonBundle.ts";

const Result = Schema.fromJsonString(
  Schema.Struct({
    isError: Schema.Boolean,
    content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
  })
);

test("compiled lazy docs chunk embeds the bundle and answers offline with the compiled version", async () => {
  const root = newTempDir("pl-docs-bin-", { short: true });

  try {
    const binary = join(root, "docs-smoke");

    const build = await Bun.build({
      ...DAEMON_BUILD_OPTIONS,
      entrypoints: [join(import.meta.dir, "../fixtures/docsCompile.ts")],
      compile: { outfile: binary },
      define: { "process.env.POLARIS_BUILD_VERSION": JSON.stringify("0.11.9-smoke") },
    });

    expect(build.success).toBe(true);
    const child = Bun.spawn([binary], { cwd: root, stdout: "pipe", stderr: "pipe" });
    const output = await new Response(child.stdout).text();
    const errors = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(errors).toBe("");
    const answer = Schema.decodeUnknownSync(Result)(output);
    expect(answer.isError).toBe(false);
    expect(answer.content[0]?.text).toStartWith("Polaris docs 0.11.9-smoke\n");
    expect(answer.content[0]?.text).toContain("https://polaris.lux.dev/docs/mobile-attention");
    expect(answer.content[0]?.text.length).toBeLessThanOrEqual(8000);
  } finally {
    removeTempDir(root);
  }
}, 30_000);
