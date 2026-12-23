import { describe, expect, test } from "bun:test";
import { getModalRouteKeys } from "expo-router/build/react-navigation/native-stack/utils/getModalRoutesKeys.js";
import { leaveScreen } from "../navigation/moves.ts";
import { ROOT_SCREEN_OPTIONS, threadOptions } from "../navigation/presentation.ts";
import { type TestRouter, testRouter } from "../navigation/router.testing.ts";
import { formSheetOptions } from "./options.ts";
import { presentSheet, SHEET_ROUTE, type SheetRegistry, sheetRegistry } from "./registry.ts";

const presentation = { detents: [1], initialIndex: 0, dismissible: true, scrim: true };

const CONSTELLATION = "/constellation/h/c";

/** When a closed sheet's screen hears of it: at once, or a frame after the owner's commit. */
type Timing = "at once" | "a frame later";

/**
 * The app over the real Expo stack reducer: each `FormSheet` (open and close, as its effect
 * does) and each `SheetScreen` (mounted with its route, leaving once its sheet closed).
 */
const app = (timing: Timing) => {
  const router = testRouter();
  const registry: SheetRegistry = sheetRegistry();
  const mounted = new Map<string, { id: string; generation: number; left: boolean }>();
  const closed: Array<string> = [];
  /** Syncs for a frame later, run by `settle`. */
  const frames: Array<() => void> = [];
  let syncing = false;
  let again = false;

  // A screen leaving moves the stack again: the screens re-render once this pass is done.
  const sync = () => {
    if (syncing) {
      again = true;

      return;
    }

    syncing = true;

    do {
      again = false;
      pass();
    } while (again);

    syncing = false;
  };

  const pass = () => {
    const routes = router.sheetScreens();

    for (const route of routes)
      if (!mounted.has(route.key)) {
        mounted.set(route.key, { ...route, left: false });
        registry.shown(route.id, route.generation);
      }

    for (const [key, screen] of mounted)
      if (!routes.some((route) => route.key === key)) {
        mounted.delete(key);
        registry.dismissed(screen.id, screen.generation);
      }

    for (const [key, screen] of mounted) {
      const entry = registry.get(screen.id);
      const current = entry?.open === true && entry.generation === screen.generation;

      if (!current && !screen.left) {
        screen.left = true;
        leaveScreen(router.screen(key));
      }
    }
  };

  router.subscribe(sync);
  registry.subscribe(() => (timing === "at once" ? sync() : void frames.push(sync)));

  const open = (id: string) => {
    const onClose = () => closed.push(id);
    const generation = registry.open(id, { presentation, onClose, children: null });

    presentSheet(registry, id, generation, router.push);
  };

  /** Runs the deferred presents, then each frame's late syncs, until nothing is left. */
  const settle = async () => {
    await Promise.resolve();

    while (frames.length > 0) {
      for (const frame of frames.splice(0)) frame();
      await Promise.resolve();
    }
  };

  return { router, registry, open, close: registry.close, closed, settle };
};

const sheetsIn = (names: ReadonlyArray<string>) =>
  names.filter((name) => name.startsWith(SHEET_ROUTE)).length;

const most = (router: TestRouter) => Math.max(...router.commits().map(sheetsIn));

describe("one sheet taking another's place (F5b)", () => {
  const CASES: Array<{ readonly timing: Timing; readonly order: "close first" | "open first" }> = [
    { timing: "at once", order: "close first" },
    { timing: "at once", order: "open first" },
    { timing: "a frame later", order: "close first" },
    { timing: "a frame later", order: "open first" },
  ];

  test.each(CASES)(
    "Tasks → Task ($order, the old screen hears $timing): never two sheets presented",
    async ({ timing, order }) => {
      const { router, open, close, closed, settle } = app(timing);

      router.push(CONSTELLATION);
      open("tasks");
      await settle();

      // One shared choice: in one commit the Tasks sheet closes and the Task sheet opens.
      if (order === "close first") {
        close("tasks");
        open("task");
      } else {
        open("task");
        close("tasks");
      }

      await settle();

      expect(most(router)).toBe(1);
      expect(router.names()).toEqual([
        "(tabs)",
        "constellation/[hostId]/[constellationId]",
        `${SHEET_ROUTE} task`,
      ]);
      expect(closed).toEqual([]);
    }
  );

  test("Tasks → Task → Review claim: each replacement waits for the one before to go", async () => {
    const { router, open, close, settle } = app("a frame later");

    router.push(CONSTELLATION);
    open("tasks");
    await settle();
    open("task");
    close("tasks");
    await settle();
    open("claim");
    close("task");
    await settle();

    expect(router.commits().map(sheetsIn)).toEqual([0, 1, 0, 1, 0, 1]);
    expect(router.names().at(-1)).toBe(`${SHEET_ROUTE} claim`);
  });

  test("a sheet closed again before its turn is never presented", async () => {
    const { router, open, close, settle } = app("a frame later");

    open("tasks");
    await settle();
    open("task");
    close("tasks");
    close("task");
    await settle();

    expect(router.names()).toEqual(["(tabs)"]);
    expect(router.commits().flat()).not.toContain(`${SHEET_ROUTE} task`);
  });

  test("a sheet opened over one that stays open is presented over it", async () => {
    const { router, open, settle } = app("at once");

    open("review");
    await settle();
    open("critical");
    await settle();

    expect(router.names()).toEqual(["(tabs)", `${SHEET_ROUTE} review`, `${SHEET_ROUTE} critical`]);
  });
});

describe("a screen pushed while a sheet is still below it (F5b)", () => {
  test("a thread is a card, not a modal it would inherit from the closing sheet", () => {
    const routes = [
      { key: "tabs", name: "(tabs)" },
      { key: "inbox", name: SHEET_ROUTE },
      { key: "thread", name: "thread/[hostId]/[sessionId]" },
      { key: "review", name: "session-review/[hostId]/[sessionId]" },
    ];

    const descriptors = {
      tabs: { options: ROOT_SCREEN_OPTIONS },
      inbox: { options: { ...ROOT_SCREEN_OPTIONS, ...formSheetOptions(undefined, "#000") } },
      thread: { options: { ...ROOT_SCREEN_OPTIONS, ...threadOptions(false) } },
      review: { options: ROOT_SCREEN_OPTIONS },
    };

    // SAFETY: getModalRouteKeys reads only each route's key and its descriptor's options.
    expect(getModalRouteKeys(routes as never, descriptors as never)).toEqual(["inbox"]);
  });
});
