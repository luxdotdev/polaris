import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import type { CrashPrompt } from "../../shared/crashPrompt.ts";
import { CRASH_PROMPTS_FILE, type CrashNotice, createCrashPrompts } from "./prompt.ts";

const DAY = 24 * 60 * 60 * 1000;

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const freshDir = () => {
  const root = mkdtempSync(join(tmpdir(), "polaris-crash-prompts-"));

  roots.push(root);

  return root;
};

const SIG_A = CrashSignature.make("7f3ac21e000000000000000000000000");

const SIG_B = CrashSignature.make("0123456789abcdef0123456789abcdef");

const notice = (overrides: Partial<CrashNotice> = {}): CrashNotice => ({
  hostKey: "host-vm",
  hostLabel: "Linux VM",
  process: "client",
  signature: SIG_A,
  origin: "this-computer",
  ...overrides,
});

/** An app run over `dir`; `clock.at` moves time, `shown` collects what reached the window. */
const launch = (dir: string, clock: { at: number }, crashReports = false) => {
  const shown: Array<CrashPrompt> = [];

  const prompts = createCrashPrompts({
    dir,
    now: () => clock.at,
    crashReports: () => crashReports,
    show: (prompt) => shown.push(prompt),
  });

  return { prompts, shown };
};

test("a signature prompts once per Host per week, across restarts", () => {
  const dir = freshDir();
  const clock = { at: Date.UTC(2026, 11, 1) };
  const first = launch(dir, clock);

  expect(first.prompts.offer(notice())).toBe(true);
  clock.at += DAY;
  expect(first.prompts.offer(notice())).toBe(false);

  const second = launch(dir, clock);

  clock.at += 5 * DAY;
  expect(second.prompts.offer(notice())).toBe(false);
  clock.at += DAY;
  expect(second.prompts.offer(notice())).toBe(true);
  expect([...first.shown, ...second.shown]).toHaveLength(2);
});

test("another signature, or the same one on another Host, still prompts", () => {
  const clock = { at: Date.UTC(2026, 11, 1) };
  const { prompts, shown } = launch(freshDir(), clock, true);

  const daemonCrash = (overrides: Partial<CrashNotice> = {}) =>
    notice({
      process: "daemon",
      telemetry: { state: "sending", tiers: { crashReports: true } },
      ...overrides,
    });

  prompts.offer(daemonCrash());
  expect(prompts.offer(daemonCrash({ signature: SIG_B }))).toBe(true);
  expect(prompts.offer(daemonCrash({ hostKey: "host-laptop", hostLabel: "Laptop" }))).toBe(true);
  expect(shown.map((p) => [p.hostLabel, p.signature, p.crashReports])).toEqual([
    ["Linux VM", SIG_A, true],
    ["Linux VM", SIG_B, true],
    ["Laptop", SIG_A, true],
  ]);
});

test("Don't ask about crashes persists across restarts", () => {
  const dir = freshDir();
  const clock = { at: Date.UTC(2026, 11, 1) };
  const first = launch(dir, clock);

  first.prompts.optOut();
  expect(first.prompts.offer(notice())).toBe(false);

  clock.at += 30 * DAY;
  const second = launch(dir, clock);

  expect(second.prompts.optedOut()).toBe(true);
  expect(second.prompts.offer(notice({ signature: SIG_B }))).toBe(false);
  expect([...first.shown, ...second.shown]).toEqual([]);
});

test("an unreadable state file starts over rather than failing", () => {
  const dir = freshDir();

  writeFileSync(join(dir, CRASH_PROMPTS_FILE), "{not json");
  const { prompts } = launch(dir, { at: Date.UTC(2026, 11, 1) });

  expect(prompts.offer(notice())).toBe(true);
});

const signature = (i: number) => CrashSignature.make(i.toString(16).padStart(32, "0"));

const daemon = (hostKey: string, i: number) =>
  notice({ hostKey, process: "daemon", signature: signature(i) });

test("a Host's Daemon prompts three times a week, whatever signatures it reports", () => {
  const dir = freshDir();
  const clock = { at: Date.UTC(2026, 11, 1) };
  const { prompts } = launch(dir, clock);

  expect([1, 2, 3, 4].map((i) => prompts.offer(daemon("host-vm", i)))).toEqual([
    true,
    true,
    true,
    false,
  ]);
  expect(prompts.offer(daemon("other", 4))).toBe(true);
  const restart = launch(dir, clock);
  expect(restart.prompts.offer(daemon("host-vm", 5))).toBe(false);
  expect(restart.prompts.offer(notice({ signature: signature(5) }))).toBe(true);
  clock.at += 7 * DAY;
  expect(restart.prompts.offer(daemon("host-vm", 5))).toBe(true);
});

test("Hosts that fill their share of the file never silence the app's own crashes", () => {
  const clock = { at: Date.UTC(2026, 11, 1) };
  const { prompts } = launch(freshDir(), clock);
  const admitted: Array<boolean> = [];

  for (let host = 0; host < 400; host++)
    for (let i = 0; i < 3; i++) admitted.push(prompts.offer(daemon(`host-${host}`, i)));

  expect(admitted).toContain(false);
  expect(prompts.offer(notice())).toBe(true);
});

test("Daemon prompts use the affected Host's sending state, not the opposite Client preference", () => {
  for (const local of [false, true]) {
    const { prompts, shown } = launch(freshDir(), { at: Date.now() }, local);

    for (const state of ["sending", "held", "off"] as const) {
      prompts.offer(
        notice({
          hostKey: state,
          process: "daemon",
          telemetry: { state, tiers: { crashReports: !local } },
        })
      );
    }

    prompts.offer(notice({ process: "daemon" }));
    expect(shown.map((p) => p.crashReports)).toEqual([!local, false, false, undefined]);
  }
});
