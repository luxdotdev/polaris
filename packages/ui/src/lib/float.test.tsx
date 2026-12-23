import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";

import { Dialog, DialogOverlay, DialogPortal } from "../components/ui/dialog";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/ui/tooltip";

afterEach(cleanup);

const classesOf = (slot: string) =>
  document.querySelector(`[data-slot="${slot}"]`)?.className ?? "";

describe("floating layer motion", () => {
  test.each([
    [
      "popover",
      () => (
        <Popover open>
          <PopoverTrigger>Usage</PopoverTrigger>
          <PopoverContent>Spend</PopoverContent>
        </Popover>
      ),
    ],
    [
      "hover-card",
      () => (
        <HoverCard open>
          <HoverCardTrigger>Usage</HoverCardTrigger>
          <HoverCardContent>Spend</HoverCardContent>
        </HoverCard>
      ),
    ],
  ])("a %s fades and scales in from its trigger's side, and closes at once", (slot, layer) => {
    render(layer());
    const classes = classesOf(`${slot}-content`);

    expect(classes).toContain("data-[state=open]:fade-in-0");
    expect(classes).toContain("data-[state=open]:zoom-in-[0.96]");
    expect(classes).toContain("origin-(--radix-popper-transform-origin)");
    expect(classes).not.toContain("data-[state=closed]");
  });

  test("a tooltip fades in only on a delayed open, without scaling, and closes at once", () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>Copy</TooltipTrigger>
          <TooltipContent>Copy path</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
    const classes = classesOf("tooltip-content");

    expect(classes).toContain("data-[state=delayed-open]:fade-in-0");
    expect(classes).not.toContain("zoom-in");
    expect(classes).not.toContain("instant-open");
    expect(classes).not.toContain("data-[state=closed]");
  });

  test("a closing dialog scrim lets clicks through", () => {
    render(
      <Dialog open>
        <DialogPortal>
          <DialogOverlay />
        </DialogPortal>
      </Dialog>
    );

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');

    expect(overlay?.className).toContain("data-[state=closed]:pointer-events-none!");
  });
});
