import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

afterEach(cleanup);

test.each([true, false])("dropdown portal uses the supplied container: %s", async (supplied) => {
  const target = document.createElement("main");
  document.body.append(target);

  const view = render(
    <DropdownMenu open>
      <DropdownMenuTrigger>Page actions</DropdownMenuTrigger>
      <DropdownMenuContent container={supplied ? target : undefined}>
        <DropdownMenuItem>Ask Polaris</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  try {
    const content = await view.findByRole("menu");

    expect(target.contains(content)).toBe(supplied);
    expect(view.container.contains(content)).toBe(false);
    expect(content.parentElement?.parentElement).toBe(supplied ? target : document.body);
  } finally {
    cleanup();
    target.remove();
  }
});
