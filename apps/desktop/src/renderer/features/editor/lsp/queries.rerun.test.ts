import { afterEach, expect, test } from "bun:test";
import type { EditorLanguageCoordinator } from "./integration.ts";
import { LanguageQueries } from "./queries.ts";
import {
  LanguagePanelState,
  LanguageTooling,
  languageStore,
  queryLoading,
  setTooling,
  type LanguageViewState,
} from "./state.ts";

let watching: LanguageQueries | null = null;

/** The queries under test, unwatched afterwards however the test ends. */
const queriesOn = (coordinator: Pick<EditorLanguageCoordinator, "get">) => {
  // SAFETY: LanguageQueries reads only `get`, and these tests' file is unknown to it.
  watching = new LanguageQueries(coordinator as EditorLanguageCoordinator);

  return watching;
};

afterEach(() => {
  watching?.unwatch();
  watching = null;
  languageStore.setState({ files: {} });
});

const ready = LanguageTooling.Ready({ providers: ["typescript-language-server"], methods: [] });

const file: LanguageViewState = {
  language: "typescript",
  manual: null,
  tooling: ready,
  panel: LanguagePanelState.Closed(),
};

test("a panel cleared by a provider swap asks the replacement once it is ready", async () => {
  const coordinator: Pick<EditorLanguageCoordinator, "get"> = { get: () => undefined };

  const queries = queriesOn(coordinator);

  const runs: string[] = [];
  languageStore.setState({ files: { a: file } });

  await queries.run("a", "problems");
  queryLoading("a", "Problems");
  queries.run = async (_key, command) => void runs.push(command);

  // Trust replaced the provider: the panel waits while it synchronizes, then the new one is ready.
  setTooling("a", LanguageTooling.Synchronizing());
  expect(runs).toEqual([]);
  setTooling("a", ready);
  expect(runs).toEqual(["problems"]);

  queries.close("a");
  setTooling("a", LanguageTooling.Synchronizing());
  setTooling("a", ready);
  expect(runs).toEqual(["problems"]);
});

test("a provider swapped for another ready one asks it again, once", async () => {
  const coordinator: Pick<EditorLanguageCoordinator, "get"> = { get: () => undefined };

  const queries = queriesOn(coordinator);
  const runs: string[] = [];
  languageStore.setState({ files: { a: file } });

  await queries.run("a", "references");
  queries.run = async (key, command) => {
    runs.push(command);
    queryLoading(key, "References");
  };

  queryLoading("a", "References");
  setTooling("a", LanguageTooling.Ready({ providers: ["vtsls"], methods: [] }));
  setTooling("a", LanguageTooling.Ready({ providers: ["vtsls"], methods: [] }), true);

  expect(runs).toEqual(["references"]);
});
