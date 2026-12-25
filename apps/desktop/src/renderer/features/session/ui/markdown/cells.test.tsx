import "../../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "bun:test";
import Streamed from "./Streamed.tsx";

// Another DOM test file may have unregistered happy-dom already.
beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(cleanup);

test("prose and long code get a long cell's width, through nested markup; short cells don't", () => {
  const { container } = render(
    <TooltipProvider>
      <Streamed
        text={[
          "| # | Severity | Command | Finding |",
          "| --- | --- | --- | ---: |",
          "| 1 | **High** | `bun run build --filter site --force` | It scrolls past *seventeen* sections |",
        ].join("\n")}
        live={false}
      />
    </TooltipProvider>
  );

  const cells = [...container.querySelectorAll("td")];

  expect(cells.map((cell) => cell.hasAttribute("data-long"))).toEqual([false, false, true, true]);
  expect(cells[3]?.getAttribute("align") ?? cells[3]?.style.textAlign).toBe("right");
});
