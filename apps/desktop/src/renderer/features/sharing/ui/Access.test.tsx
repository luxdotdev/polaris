/** 14-7: who has access offers Try again only where trying again could help. */
import "../../../test/dom.testing.ts";
import { RefusableView } from "@polaris/view-state";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { Access } from "./Access.tsx";

afterEach(cleanup);

type Shares = RefusableView<ReadonlyArray<ShareView>, IpcError>;

const error: IpcError = { code: "Unavailable", message: "Host away" };

const shown = (shares: Shares) => {
  const { container } = render(
    <Access
      hostKey="local"
      setsRole
      shares={shares}
      onChanged={() => undefined}
      onRetry={() => undefined}
    />
  );

  return within(container);
};

test.each([
  ["Failed", RefusableView.Failed({ error, last: Option.none<ReadonlyArray<ShareView>>() }), true],
  [
    "Refused",
    RefusableView.Refused({ error, last: Option.none<ReadonlyArray<ShareView>>() }),
    false,
  ],
] as const)("a %s read says so; Try again shows: %p", (_, shares, retry) => {
  const page = shown(shares);

  expect(page.getByTestId("share-access-failed").textContent).toContain("Couldn't read");
  expect(page.queryByRole("button", { name: "Try again" }) !== null).toBe(retry);
});
