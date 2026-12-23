import { expect, test } from "bun:test";
import { ROOT_SCREEN_OPTIONS, SETTINGS_PAGES } from "./presentation.ts";
import { testRouter } from "./router.testing.ts";
import { movesOver } from "./moves.ts";

test.each([...SETTINGS_PAGES])(
  "$name has the system's header, with a title and a back button",
  (page) => {
    const shown = { ...ROOT_SCREEN_OPTIONS, ...page.options };

    expect(shown.headerShown).toBe(true);
    expect(shown.title).not.toBe("");
    // Unnamed, the button and its long-press menu read the route below, "(tabs)".
    expect(shown.headerBackTitle).toBe("Back");
    // iOS gives the button an empty VoiceOver label in the minimal and generic display modes.
    expect(shown).not.toHaveProperty("headerBackButtonDisplayMode");

    const router = testRouter();
    movesOver(router).push({ screen: page.name });

    expect(router.stack().at(-1)).toEqual({ screen: page.name });
  }
);
