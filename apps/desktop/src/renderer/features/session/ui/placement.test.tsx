import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { PermissionChip } from "./placement.tsx";

afterEach(cleanup);

test("the permission menu's name says what its word sets", () => {
  render(<PermissionChip value="auto" onChange={() => undefined} />);

  expect(screen.getByRole("button", { name: "Permissions: Auto" }).textContent).toBe("Auto");
});
