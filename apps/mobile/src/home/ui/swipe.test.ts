import { describe, expect, test } from "bun:test";
import { Command } from "@polaris/protocol";
import { sessionMenu } from "../../menus/model.ts";
import { ROWS } from "./galleryRows.testing.ts";
import { rotorActions, swipeActions } from "./swipe.ts";

const working = ROWS.find(([name]) => name === "working")?.[1];

if (working === undefined) throw new Error("no working row fixture");

describe("a session row's swipe actions", () => {
  test("Pin from the leading edge and Archive from the trailing one send the menu's commands", () => {
    const { leading, trailing } = swipeActions(sessionMenu(working));

    expect(leading?.title).toBe("Pin to top");
    expect(leading?.action).toMatchObject({
      kind: "send",
      command: Command.cases.PinSession.make({ sessionId: working.session.id, pinned: true }),
    });
    expect(trailing?.title).toBe("Archive");
    expect(trailing?.action).toMatchObject({ kind: "send", failure: "Couldn't archive" });
  });

  test("a pinned, archived session swipes to undo both", () => {
    const row = {
      ...working,
      session: {
        ...working.session,
        pinnedAt: "2026-12-15T09:00:00.000Z",
        state: "archived" as const,
      },
    };

    const { leading, trailing } = swipeActions(sessionMenu(row));

    expect([leading?.title, trailing?.title]).toEqual(["Unpin", "Unarchive"]);
  });

  test("VoiceOver's rotor offers the same two, by their titles", () => {
    expect(rotorActions(swipeActions(sessionMenu(working)))).toEqual([
      { name: "pin", label: "Pin to top" },
      { name: "archive", label: "Archive" },
    ]);
  });

  test("a menu without them swipes nowhere", () => {
    expect(swipeActions([])).toEqual({ leading: null, trailing: null });
  });
});
