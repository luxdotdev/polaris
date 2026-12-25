import { expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect } from "effect";
import { heldItem } from "./heldItem.ts";
import { registerLiveRedaction } from "./liveRedaction.ts";
import { type Json, REDACTED } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const SLOW = { timeout: 120_000 };

const char = gen.constantFrom(...Array.from("abkszAKZ0189+/=_-.:!$'\\"));

const secret = gen
  .array(char, { minLength: 6, maxLength: 20 })
  .map((chars) => `tk-${chars.join("")}`);

/** A way to print a secret, and how many characters come before what gives it away. */
const encodings: ReadonlyArray<readonly [(value: string) => string, number]> = [
  [(value) => value, 0],
  [encodeURIComponent, 0],
  [(value) => JSON.stringify(value), 1],
  [(value) => Buffer.from(value).toString("base64"), 0],
  [(value) => Buffer.from(`user:${value}`).toString("base64"), 7],
  [(value) => Buffer.from(value).toString("hex"), 0],
  [(value) => [...Buffer.from(value)].join(", "), 0],
];

const LEAD = "the key is ";

/** One running item of each kind that shows growing text, and the text of it a Client sees. */
const tool = (output: Json) =>
  TurnItem.cases.ToolCall.make({
    id: "t1",
    startedAt: null,
    name: "deploy",
    input: { note: "ship it" },
    output,
    status: "running",
  });

type Show = (text: string) => string;

const shownOutput = (item: TurnItem) => (TurnItem.guards.ToolCall(item) ? item.output : null);

const shownText = (item: TurnItem) => ("text" in item ? item.text : "");

const kinds: ReadonlyArray<readonly [string, Show]> = [
  [
    "AssistantMessage",
    (text) =>
      shownText(heldItem(TurnItem.cases.AssistantMessage.make({ id: "a", text, startedAt: null }))),
  ],
  [
    "Reasoning",
    (text) =>
      shownText(
        heldItem(TurnItem.cases.Reasoning.make({ id: "r", text, startedAt: null, endedAt: null }))
      ),
  ],
  ["ToolCall", (text) => String(shownOutput(heldItem(tool(text))))],
  [
    "ToolCall content",
    (text) => {
      const output = shownOutput(heldItem(tool([{ type: "text", text }])));
      expect(output).toMatchObject([{ type: "text" }]);

      // SAFETY: the tool's output is the content list given above, its strings held or not.
      return (output as ReadonlyArray<{ readonly text: string }>)[0]!.text;
    },
  ],
];

/** Runs `body` while `value` is live, with its redaction. */
const whileLive = (value: string, body: (redact: Show) => void) => {
  const live = sessionRedaction([value])!;

  Effect.runSync(
    Effect.scoped(
      registerLiveRedaction(() => live).pipe(Effect.andThen(Effect.sync(() => body(live.text))))
    )
  );
};

propTest(
  "no snapshot of a running item shows the start of a secret, and none takes text back",
  SLOW,
  property(
    secret,
    gen.constantFrom(...encodings),
    gen.constantFrom(...kinds),
    gen.array(gen.int({ min: 1, max: 9 }), { minLength: 1, maxLength: 20 }),
    (value, [encode, lead], [kind, show], steps) => {
      const text = `${LEAD}${encode(value)} and\nthe build is done.\n`;

      whileLive(value, (redact) => {
        const whole = redact(text);
        let before = "";

        for (let end = 0, step = 0; end < text.length; step++) {
          end = Math.min(text.length, end + steps[step % steps.length]!);
          // What the Engine hands on: the snapshot redacted, then held.
          const shown = show(redact(text.slice(0, end)));

          const [clear = ""] = shown.split(REDACTED);

          expect(text).toStartWith(clear);
          expect(clear.length, `${kind} after ${end} characters: ${shown}`).toBeLessThanOrEqual(
            LEAD.length + lead
          );

          // Without a marker yet, a longer snapshot never shows less.
          if (shown === clear) expect(shown).toStartWith(before);

          before = shown;
        }

        expect(before, "released once the text moves on").toBe(whole);
      });
    }
  )
);

test("prose shows up to the word being written, and nothing waits while no secret is live", () => {
  const prose = "The build passed on the first try. Next we sh";

  for (const [kind, show] of kinds) {
    expect(show(prose), kind).toBe(prose);
    whileLive("sk_live_9fQ2xLmT7vB4cZ81", () => {
      expect(show(prose), kind).toBe("The build passed on the first try. Next we ");
      expect(show(`${prose}ip it.\n`), kind).toBe(
        "The build passed on the first try. Next we ship it.\n"
      );
    });
  }
});

test("a structured result keeps its words and a call its input, but not the start of a secret", () => {
  whileLive("tskey-auth-k3y", () => {
    const output = [
      { type: "text", text: "done." },
      { status: "started", id: "tskey-au" },
    ];

    const input = { path: "/srv/app/list", note: "print the list", key: "tskey-auth" };

    expect(heldItem(TurnItem.cases.ToolCall.make({ ...tool(output), input }))).toMatchObject({
      input: { path: "/srv/app/list", note: "print the list", key: "" },
      output: [
        { type: "text", text: "done." },
        { status: "started", id: "" },
      ],
    });
    // Output that is text itself is still being written, so even one character waits.
    expect(heldItem(tool("t"))).toMatchObject({ output: "" });
  });
});

test("the other text a running item shows doesn't end in the start of a secret either", () => {
  const cut = "use tskey-auth";
  const patch = { diff: `@@ -0,0 +1,1 @@\n+${cut}\n`, added: 1, removed: 0, truncated: false };
  const changes = [{ path: `/srv/${cut}`, kind: "add" as const, patch }];
  const step = { text: cut, status: "pending" as const, detail: cut };

  const items = [
    TurnItem.cases.ToolCall.make({ ...tool(null), title: cut }),
    TurnItem.cases.FileChange.make({ id: "f", startedAt: null, changes, status: "running" }),
    TurnItem.cases.Plan.make({ id: "p", startedAt: null, steps: [step], explanation: cut }),
    TurnItem.cases.Error.make({ id: "e", startedAt: null, message: cut }),
    TurnItem.cases.CommandExecution.make({
      id: "c",
      startedAt: null,
      command: cut,
      sentCommand: cut,
      cwd: "/srv",
      output: cut,
      exitCode: null,
      status: "running",
      changes,
    }),
  ];

  whileLive("tskey-auth-k3y", () => {
    for (const item of items) {
      const shown = JSON.stringify(heldItem(item));
      expect(shown).toContain("use ");
      expect(shown).not.toContain("tskey");
    }
  });
});
