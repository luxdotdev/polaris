import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { emptyLog, type LogbookLog } from "./logbook.ts";
import { LogbookView, logbookViewOf, shownLog } from "./logbookView.ts";

const LOG: LogbookLog = { attempts: [], entries: [], cursor: 4 };

const ERROR: IpcError = { code: "Unknown", message: "Stream closed" };

test("the Logbook shows entries, Reading or Read again from one view, never stuck (02-1)", () => {
  forEveryCombination(
    {
      reach: ["live", "unsupported", "offline"],
      value: ["none", "pages"],
      end: ["open", "clean", "error"],
    },
    (input) => {
      const view = logbookViewOf(input.reach, {
        value: input.value === "pages" ? Option.some(LOG) : Option.none(),
        end:
          input.end === "open"
            ? Option.none()
            : Option.some(input.end === "error" ? Option.some(ERROR) : Option.none()),
      });

      const live = input.reach === "live";
      const ended = input.end !== "open";

      // Entries (and so the note field) show only while the Host serves the Logbook.
      expect(shownLog(view) === LOG).toBe(live && input.value === "pages");
      expect(LogbookView.$is("Reading")(view)).toBe(live && input.value === "none" && !ended);
      expect(LogbookView.$is("Stopped")(view) || LogbookView.$is("Failed")(view)).toBe(
        live && ended
      );
      expect(LogbookView.$is("Offline")(view)).toBe(input.reach === "offline");
      expect(LogbookView.$is("Unsupported")(view)).toBe(input.reach === "unsupported");
      // Only a failure before any page hides the log (and so the note field) behind why.
      expect(LogbookView.$is("Failed")(view)).toBe(
        live && input.value === "none" && input.end === "error"
      );
      expect(LogbookView.$is("Live")(view)).toBe(live && input.value === "pages" && !ended);
    }
  );
});

test.each<[string, LogbookView]>([
  ["fails before any page", LogbookView.Failed({ error: ERROR })],
  ["ends cleanly before any page", LogbookView.Stopped({ log: emptyLog, error: null })],
  ["fails after its pages", LogbookView.Stopped({ log: LOG, error: ERROR })],
  ["ends cleanly after its pages", LogbookView.Stopped({ log: LOG, error: null })],
])("a feed that %s carries what it had and why it stopped (02-1)", (name, expected) => {
  const pages = name.endsWith("its pages");
  const error = name.startsWith("fails") ? Option.some(ERROR) : Option.none();

  const view = logbookViewOf("live", {
    value: pages ? Option.some(LOG) : Option.none(),
    end: Option.some(error),
  });

  expect(view).toEqual(expected);
});
