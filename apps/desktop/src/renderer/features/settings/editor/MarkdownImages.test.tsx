import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import * as P from "@polaris/protocol";
import type { LanguageApi } from "../../../../shared/api.ts";
import { MarkdownImages } from "./MarkdownImages.tsx";

const HOST = P.HostId.make("host-1");

const WORKSPACE = P.WorkspaceId.make("ws-1");

const policy = {
  hostId: HOST,
  workspaceId: WORKSPACE,
  externalImages: "ask",
  scripts: "disabled",
  html: "sanitized",
  mermaid: "strict",
  maxMediaBytes: 1024,
} as const;

const FAILED = "Couldn't read or save this workspace's choice.";

/** A reply as the bridge answers, its value left for the card to decode. */
type Reply =
  | { readonly ok: true; readonly value: object }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

type Answer = () => Promise<Reply>;

const renderRow = (
  get: Answer,
  set: Answer = () => Promise.resolve({ ok: true, value: policy })
) => {
  const api: LanguageApi = {
    // SAFETY: this card sends only the two preview policy requests, answered by `get` and `set`.
    request: ((method: string) =>
      method === "languages.preview.policy.get" ? get() : set()) as LanguageApi["request"],
    subscribe: () => () => undefined,
  };

  render(
    <MarkdownImages
      api={api}
      hostKey="local"
      hostId={HOST}
      workspaces={[{ id: WORKSPACE, name: "app" }]}
      onSaved={() => undefined}
    />
  );
};

const page = () => within(document.body);

afterEach(cleanup);

describe("Markdown preview images", () => {
  const READS: ReadonlyArray<readonly [string, Answer]> = [
    ["rejected", () => Promise.reject(new Error("socket closed"))],
    ["not a policy", () => Promise.resolve({ ok: true, value: { hostId: HOST } })],
    ["refused", () => Promise.resolve({ ok: false, error: { code: "language", message: "no" } })],
  ];

  test.each(READS)("a read that is %s says so, never waits disabled in silence", async (_, get) => {
    renderRow(get);

    expect(await page().findByText(FAILED)).toBeTruthy();
  });

  test("a save that rejects says so", async () => {
    renderRow(
      () => Promise.resolve({ ok: true, value: policy }),
      () => Promise.reject(new Error("socket closed"))
    );

    const select = await page().findByRole("combobox", { name: "External images in app" });

    await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
    await act(async () => fireEvent.keyDown(select, { key: "ArrowDown" }));
    await act(async () =>
      fireEvent.keyDown(page().getByRole("option", { name: "Allow" }), { key: "Enter" })
    );

    expect(await page().findByText(FAILED)).toBeTruthy();
  });
});
