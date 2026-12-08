import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { fxProviderJournal } from "./fxProviderJournal.ts";

const failed = `${JSON.stringify({
  type: "model_call",
  data: {
    purpose: "turn",
    outcome: "completed",
    finish: "provider_error",
    failure: null,
    retry_after_s: null,
  },
})}\n`;

const withJournal = (run: (home: string, path: string, check: () => () => boolean) => void) => {
  const home = newTempDir("fx-provider-journal-");
  const path = join(home, "sessions", "v2", "fake-session", "log.jsonl");

  try {
    mkdirSync(dirname(path), { recursive: true });
    run(home, path, fxProviderJournal(home, "fake-session"));
  } finally {
    removeTempDir(home);
  }
};

test("the last complete model call anywhere in the bounded append wins", () =>
  withJournal((_home, path, sample) => {
    const check = sample();
    writeFileSync(path, `${" ".repeat(400_000)}\n${failed}`);
    expect(check()).toBe(true);
    appendFileSync(path, failed.replace('"provider_error"', '"stop"').trimEnd());
    expect(check()).toBe(false);
    appendFileSync(path, "\n");
    expect(check()).toBe(false);
  }));

test("a replaced journal is not evidence for the prompt that opened its predecessor", () =>
  withJournal((_home, path, sample) => {
    writeFileSync(path, "");
    const check = sample();
    renameSync(path, `${path}.old`);
    writeFileSync(path, failed);
    expect(check()).toBe(false);
  }));

test.skipIf(process.platform === "win32")("an fx journal is not read through a symlink", () =>
  withJournal((home, path, sample) => {
    const check = sample();
    const target = join(home, "ordinary-file.jsonl");
    writeFileSync(target, failed);
    symlinkSync(target, path);
    expect(check()).toBe(false);
  })
);
