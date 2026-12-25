/** The card a real server's write opens shows the statement that then runs (V-556). */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { databaseUrl, writeFixture } from "./writeFixes.testing.ts";
import { withAgent } from "./writeService.testing.ts";

for (const engine of ["postgres", "mysql"] as const)
  test.skipIf(!databaseUrl(engine))(
    `${engine}: the card shows the code beside a credential, and hides only the credential (V-556)`,
    async () => {
      const f = writeFixture(engine);
      const { admin, name: t } = f;
      const param = engine === "postgres" ? "$1" : "?";

      try {
        await admin.unsafe(`CREATE TABLE ${t}(id int PRIMARY KEY, token varchar(64))`);
        await admin.unsafe(`INSERT INTO ${t} VALUES (1,'a'),(2,'b')`);

        await withAgent(f, ({ ask }) =>
          Effect.gen(function* () {
            const broad = `DELETE FROM ${t} WHERE token=token/**/OR/**/true`;
            const card = yield* ask(broad);

            expect(card.detail?.split("\n")).toEqual([
              "Dry run · rolled back · 2 rows",
              broad,
              "Test write",
            ]);
            expect(card.dataWrite?.statement).toEqual({
              text: broad,
              hidden: [],
              hiddenParams: [],
            });
            // An older Client reads `sql`, which the wire scrubs again.
            expect(card.dataWrite?.sql).toStartWith("-- Part of this statement can't be shown");

            const secret = yield* ask(`UPDATE ${t} SET token='tok_1' WHERE token=${param}`, ["a"]);

            const text = `UPDATE ${t} SET token=[redacted] WHERE token=${param}`;
            const start = text.indexOf("[redacted]");
            expect(secret.dataWrite?.statement).toEqual({
              text,
              hidden: [{ start, end: start + "[redacted]".length }],
              hiddenParams: [0],
            });
            expect(JSON.stringify(secret)).not.toContain("tok_1");

            const long = yield* Effect.flip(
              ask(`UPDATE ${t} SET token='${"x".repeat(32_000)}' WHERE id=1 OR true`)
            );

            expect(long.message).toContain("too long to show for approval");
          })
        );
      } finally {
        await admin.unsafe(`DROP TABLE IF EXISTS ${t}`);
        await f.close();
      }
    },
    60_000
  );
