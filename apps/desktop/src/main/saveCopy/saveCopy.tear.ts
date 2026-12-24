import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { FileContent } from "@polaris/protocol";
import { Effect } from "effect";
import { fixture } from "./saveCopy.testing.ts";

type Act = "cancel" | "drop" | "finish" | "race" | "compete" | "replace" | "edit";

const openCopy = async () => {
  const app = await fixture();
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const connection = new AbortController();
  writeFileSync(app.destination, "old");

  const id = await app.start({
    signal: connection.signal,
    stat: () => Effect.succeed({ kind: "file", size: 3, modifiedAt: "a" }),
    read: () =>
      Effect.promise(async () => {
        waiting.resolve();
        await release.promise;

        return { size: 3, content: FileContent.cases.Inline.make({ text: "new" }) };
      }),
  });

  await waiting.promise;

  return { app, id, connection, release, first: "" };
};

type Snapshot = {
  first: string;
  terminal: string[];
  contents: string;
  files: string[];
  canReveal: boolean;
};

const transfer = host<Awaited<ReturnType<typeof openCopy>>, Act, null, Snapshot>({
  open: openCopy,
  async act(state, act) {
    const { app, id, connection, release } = state;

    if (!state.first && act === "compete") {
      await app.start({
        read: () =>
          Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
      });
      await app.done;
      const owner = app.nextTerminal();
      release.resolve();
      await owner;
    }

    if (!state.first && act === "replace") {
      const incoming = `${app.destination}.new`;
      writeFileSync(incoming, "other");
      renameSync(incoming, app.destination);
      release.resolve();
    }

    if (!state.first && act === "edit") {
      writeFileSync(app.destination, "edited");
      release.resolve();
    }

    state.first ||= act;

    if (act === "finish" || act === "race") release.resolve();

    if (act === "drop") connection.abort();

    if (act === "cancel" || act === "race") await app.cancel(id);
    await app.done;

    return null;
  },
  observe({ app, first }) {
    return {
      first,
      terminal: app.events.filter((e) => e.state !== "saving").map((e) => e.error ?? e.state),
      contents: readFileSync(app.destination, "utf8"),
      files: readdirSync(app.root),
      canReveal: app.copies.hasSaved(app.destination),
    };
  },
  close: ({ app }) => app.close(),
});

export default test<Act, undefined, { transfer: typeof transfer }>({
  id: "save-copy",
  maxSteps: 4,
  hosts: { transfer },
  choices: () => [
    choice<Act>("cancel"),
    choice<Act>("drop"),
    choice<Act>("finish"),
    choice<Act>("race"),
    choice<Act>("compete"),
    choice<Act>("replace"),
    choice<Act>("edit"),
  ],
  act(w, action) {
    w.hosts.transfer.send(action);
  },
  check(w) {
    const { first, terminal, contents, files, canReveal } = w.snapshots.transfer;

    expect(canReveal, "only-completed-saves-reveal").toEqual(terminal.includes("saved"));

    if (!first) return;
    expect(files, "no-partials").toEqual(["chosen"]);

    if (first === "compete") {
      expect(terminal, "only-owner-saves").toEqual(["write-failed", "saved"]);
      expect(contents, "owner-bytes").toEqual("new");

      return;
    }

    expect(terminal.length, "single-terminal-event").toEqual(1);

    if (first === "replace" || first === "edit") {
      expect(terminal, "replacement-refused").toEqual(["write-failed"]);
      expect(contents, "replacement-preserved").toEqual(first === "edit" ? "edited" : "other");

      return;
    }

    expect(contents, "only-success-replaces").toEqual(terminal[0] === "saved" ? "new" : "old");

    if (first === "cancel") expect(terminal, "cancel-wins").toEqual(["cancelled"]);

    if (first === "drop") expect(terminal, "offline-wins").toEqual(["host-offline"]);

    if (first === "finish") expect(terminal, "finish-wins").toEqual(["saved"]);
  },
});
