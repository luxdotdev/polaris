import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PolarisApi } from "../../../shared/api.ts";
import { connectSettings, setCommandCompletion, settingsStore } from "./store.ts";

type Answer = { ok: true; value: null } | { ok: false; error: { message: string } };

let previous: boolean;

let disconnect: (() => void) | undefined;

beforeEach(() => {
  previous = settingsStore.getState().commandCompletion;
});

afterEach(() => {
  disconnect?.();
  settingsStore.setState({ commandCompletion: previous });
});

const connect = () => {
  settingsStore.setState({ commandCompletion: true });
  const answers: Array<(answer: Answer) => void> = [];

  const api: PolarisApi = {
    request: (method) => {
      if (method === "settings.get") {
        // SAFETY: settings.get stays pending, so its result is never read.
        return new Promise(() => {}) as never;
      }

      // SAFETY: clientSettings.set is the only other request, answered with Answer.
      return new Promise<Answer>((resolve) => answers.push(resolve)) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  disconnect = connectSettings(api);

  return answers;
};

const refuse = { ok: false, error: { message: "refused" } } as const;

const accept = { ok: true, value: null } as const;

test("two quick flips that are both refused end on the confirmed value", async () => {
  const answers = connect();

  const first = setCommandCompletion(false);
  const second = setCommandCompletion(true);

  answers[0]?.(refuse);
  answers[1]?.(refuse);
  await Promise.all([first, second]);

  expect(settingsStore.getState().commandCompletion).toBe(true);
});

test("a stale refusal does not undo a newer accepted write", async () => {
  const answers = connect();

  const first = setCommandCompletion(false);
  const second = setCommandCompletion(true);

  answers[1]?.(accept);
  answers[0]?.(refuse);
  await Promise.all([first, second]);

  expect(settingsStore.getState().commandCompletion).toBe(true);
});

test("a refusal after an earlier accepted write rolls back to that accepted value", async () => {
  const answers = connect();

  const first = setCommandCompletion(false);
  const second = setCommandCompletion(true);

  answers[0]?.(accept);
  answers[1]?.(refuse);
  await Promise.all([first, second]);

  expect(settingsStore.getState().commandCompletion).toBe(false);
});
