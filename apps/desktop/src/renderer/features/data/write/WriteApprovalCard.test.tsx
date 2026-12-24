import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type ApprovalRequest, SessionId } from "@polaris/protocol";
import { Toaster } from "@polaris/ui";
import { Predicate } from "effect";
import { Decisions } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { wellAround } from "../../../test/wells.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { approve, deny } from "../../needs-you/respond.ts";
import { drained } from "../../session/drain.testing.ts";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";
import {
  APP_TARGET,
  BRANCH_TARGET,
  credentialWrite,
  fixtureWrite,
  fixtureWriteApproval,
  fixtureWriteEntry,
  insertWrite,
  notPreviewedWrite,
  worstWrite,
} from "../preview/writeFixtures.ts";
import { answers } from "./answer.ts";
import { type DataWrite, writeName } from "./model.ts";
import { seeWrites } from "./seen.testing.tsx";
import { WriteApprovalCard } from "./WriteApprovalCard.tsx";

let bridge: FakeBridge;

/** Puts the page back after `seeWrites`, whatever the test did. */
let unsee: () => void = () => undefined;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  unsee();
  unsee = () => undefined;
  standInBridge(null);
  answers.clear();
});

const [APP, BRANCH] = FIXTURE_SOURCES;

const card = (request: ApprovalRequest, source = APP) => (
  <WriteApprovalCard
    hostKey="local"
    request={request}
    // SAFETY: fixtureWriteApproval always carries a dataWrite.
    write={request.dataWrite as DataWrite}
    who="Backfill currency"
    source={source}
    outcome={null}
    entry={undefined}
  />
);

const decisions = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

test("Run sends one Allow, never remembered, and the card collapses to what ran", async () => {
  unsee = seeWrites();

  render(card(fixtureWriteApproval()));

  expect(screen.getByTestId("data-write-kicker").textContent).toBe(
    "Dry run · rolled back · 214 rows"
  );
  fireEvent.click(screen.getByTestId("data-write-run"));

  await waitFor(() => expect(decisions()).toEqual([Decisions.Allow({ remember: false })]));
  expect(screen.getByTestId("data-write-settled").textContent).toBe("Allowed 214-row update");
});

test("Deny needs a reason, and the reason is what the agent gets", async () => {
  render(card(fixtureWriteApproval()));

  fireEvent.click(screen.getByTestId("data-write-deny-open"));
  const send = screen.getByTestId("data-write-deny-send");

  expect(send.hasAttribute("disabled")).toBe(true);
  fireEvent.click(send);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(decisions()).toEqual([]);

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Use EUR for 2025  " } });
  fireEvent.click(screen.getByTestId("data-write-deny-send"));

  await waitFor(() =>
    expect(decisions()).toEqual([Decisions.Deny({ reason: "Use EUR for 2025" })])
  );
  expect(screen.getByTestId("data-write-settled").textContent).toBe("Denied: Use EUR for 2025");
});

test("Deny from the inbox, ⌘⇧D or a notification opens the reason field and sends nothing", async () => {
  const request = fixtureWriteApproval();
  let opened = false;

  render(card(request));
  expect(screen.queryByRole("textbox")).toBeNull();

  const sent = await act(() =>
    deny({ hostKey: "local", sessionId: request.sessionId, request }, () => {
      opened = true;
    })
  );

  expect(sent).toBe(false);
  expect(opened).toBe(true);
  expect(decisions()).toEqual([]);
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
});

test("a remote source's card takes its label colour on the top bar; a local one has none", () => {
  const { unmount } = render(card(fixtureWriteApproval(), APP));

  expect(screen.queryByTestId("data-write-bar")).toBeNull();
  unmount();

  render(card(fixtureWriteApproval(fixtureWrite({ target: worstWrite().target })), BRANCH));
  expect(screen.getByTestId("data-write-bar").getAttribute("data-colour")).toBe("tan");
});

test("a schema change the Daemon didn't preview says so once, shows no rows and runs without preview", () => {
  const reason = "Not previewed: this statement changes the schema";

  render(card(fixtureWriteApproval(notPreviewedWrite(reason, "alter table t add column n int"))));

  expect(screen.getByTestId("data-write-kicker").textContent).toBe(reason);
  expect(screen.getAllByText(reason)).toHaveLength(1);
  expect(screen.queryByTestId("data-write-rows")).toBeNull();
  expect(screen.getByTestId("data-write-params").textContent).toBe("$1 = inv_04810");
  expect(screen.getByTestId("data-write-run").textContent).toContain("Run without preview");
});

test("an insert shows its new rows, the serial id as assigned on run, and that IDs are skipped (F8, F9)", () => {
  render(card(fixtureWriteApproval(insertWrite())));

  const rows = screen.getByTestId("data-write-rows");

  expect(rows.querySelectorAll('tr[data-side="after"]')).toHaveLength(3);
  expect(rows.querySelectorAll('tr[data-side="before"]')).toHaveLength(0);
  expect(
    [...rows.querySelectorAll('tr[data-side="after"] td:nth-child(2)')].map((td) => td.textContent)
  ).toEqual(["assigned on run", "assigned on run", "assigned on run"]);
  expect(screen.getByTestId("data-write-note").textContent).toBe(
    "IDs the preview used are skipped; the run gets new ones."
  );
});

test("a password reset shows the credential as redacted and changed, never as unchanged (F3)", () => {
  render(card(fixtureWriteApproval(credentialWrite())));

  const cells = [...screen.getByTestId("data-write-rows").querySelectorAll("[data-stand-in]")];

  expect(cells.map((td) => [td.textContent, td.getAttribute("data-change")])).toEqual([
    ["redacted", "changed"],
    ["redacted · changed", "changed"],
    ["assigned on run", "changed"],
  ]);
});

test("the worst case shows the changed columns, 20 of the rows, and offers the rest", () => {
  render(card(fixtureWriteApproval(worstWrite()), BRANCH));

  const rows = screen.getByTestId("data-write-rows");

  expect(rows.querySelectorAll("tbody tr")).toHaveLength(40);
  expect(rows.querySelectorAll("thead th").length).toBeLessThanOrEqual(13);
  expect(screen.getByText("showing 20 of 1,204,118")).toBeTruthy();
  fireEvent.click(screen.getByText("Show all 256 columns"));
  expect(rows.querySelectorAll("thead th")).toHaveLength(257);
  // 10,000 cells: a busy machine can take over bun's 5 s to render them.
}, 60_000);

test("Approve from outside a card on screen opens it and runs nothing: the SQL is seen first", async () => {
  const request = fixtureWriteApproval();
  let opened = false;

  // Rendered, but with no layout: not on screen.
  render(card(request));

  const sent = await act(() =>
    approve({ hostKey: "local", sessionId: request.sessionId, request }, false, () => {
      opened = true;
    })
  );

  expect(sent).toBe(false);
  expect(opened).toBe(true);
  expect(decisions()).toEqual([]);
});

/** Lays the card out in a conversation viewport from 0 to 600 px: where its parts sit, top/bottom. */
type Span = readonly [number, number];

const layOut = (parts: { readonly statement: Span; readonly run: Span }) => {
  const rect =
    ([top, bottom]: Span) =>
    () =>
      new DOMRect(0, top, 600, bottom - top);

  const viewport = document.querySelector<HTMLElement>("[data-approval-viewport]");
  const card = screen.getByTestId("data-write");

  if (viewport === null) throw new Error("no viewport");
  viewport.getBoundingClientRect = rect([0, 600]);
  card.getBoundingClientRect = rect([parts.statement[0] - 80, parts.run[1]]);

  for (const part of card.querySelectorAll<HTMLElement>("[data-approval-part]"))
    part.getBoundingClientRect = rect(
      part.dataset.approvalPart === "run" ? parts.run : parts.statement
    );
};

const inConversation = (request: ApprovalRequest) =>
  render(<div data-approval-viewport="">{card(request)}</div>);

const approveFromInbox = (request: ApprovalRequest) =>
  act(() => approve({ hostKey: "local", sessionId: request.sessionId, request }));

test.each([
  [
    "only the Run row in view, the SQL scrolled above",
    { statement: [-400, -100], run: [540, 590] },
  ],
  [
    "scrolled under the composer, in the window but not the conversation",
    { statement: [610, 690], run: [700, 740] },
  ],
] as const)(
  "Approve from elsewhere refuses a write with %s, and brings its card's top into view (F2)",
  async (_, parts) => {
    const request = fixtureWriteApproval();

    unsee = seeWrites();
    inConversation(request);
    layOut(parts);
    let scrolled: ScrollIntoViewOptions | boolean | undefined;

    screen.getByTestId("data-write").scrollIntoView = (options) => {
      scrolled = options;
    };

    act(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });

    expect(await approveFromInbox(request)).toBe(false);
    expect(decisions()).toEqual([]);
    expect(scrolled).toEqual({ block: "start" });
    expect(document.activeElement).toBe(screen.getByTestId("data-write"));
  }
);

test("Approve from the Inbox with the write's card nowhere on screen says where to review it", async () => {
  const request = fixtureWriteApproval();
  // SAFETY: fixtureWriteApproval always carries a dataWrite.
  const write = request.dataWrite as DataWrite;

  render(<Toaster />);

  expect(await approveFromInbox(request)).toBe(false);
  expect(decisions()).toEqual([]);
  expect(await screen.findByText(`Review the ${writeName(write)} in its session`)).not.toBeNull();
});

test("Approve from elsewhere runs a write whose SQL, dry run and Run row are all in view", async () => {
  const request = fixtureWriteApproval();

  inConversation(request);
  layOut({ statement: [40, 260], run: [500, 548] });
  // happy-dom hits nothing; in the app, nothing covers the card, so the hit is its own.
  const own = Object.getOwnPropertyDescriptor(document, "elementFromPoint");

  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => screen.getByTestId("data-write-run"),
  });

  try {
    expect(await approveFromInbox(request)).toBe(true);
  } finally {
    if (own === undefined) Reflect.deleteProperty(document, "elementFromPoint");
    else Object.defineProperty(document, "elementFromPoint", own);
  }

  expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
});

test("another owner's visible write cannot authorize a write with the same request id", async () => {
  const visible = fixtureWriteApproval();

  const hidden = fixtureWriteApproval(fixtureWrite(), {
    sessionId: SessionId.make("child"),
    id: visible.id,
  });

  unsee = seeWrites();
  inConversation(visible);
  layOut({ statement: [40, 260], run: [500, 548] });

  expect(await approveFromInbox(hidden)).toBe(false);
  expect(decisions()).toEqual([]);
  expect(await approveFromInbox(visible)).toBe(true);
});

/** The card's own Run: its button, or ⌘↵ in it. */
const PRESSES = [
  ["Run", () => fireEvent.click(screen.getByTestId("data-write-run"))],
  [
    "⌘↵",
    () => fireEvent.keyDown(screen.getByTestId("data-write-run"), { key: "Enter", metaKey: true }),
  ],
] as const;

test.each(PRESSES)("%s in a card in view runs it", async (_press, press) => {
  unsee = seeWrites();
  const request = fixtureWriteApproval();

  inConversation(request);
  layOut({ statement: [40, 260], run: [500, 548] });
  press();

  await waitFor(() => expect(decisions()).toEqual([Decisions.Allow({ remember: false })]));
});

const COVER = document.createElement("div");

describe.each(PRESSES)(
  "the card's own %s sends nothing unseen, and shows the card (V-392)",
  (_p, press) => {
    test.each([
      ["the SQL and dry run scrolled above, the Run row in view", "scrolled"],
      ["a popover over the card, all of it in view", "covered"],
    ] as const)("%s", async (_case, how) => {
      unsee = seeWrites();
      const request = fixtureWriteApproval();
      let scrolled = false;

      inConversation(request);
      layOut(
        how === "scrolled"
          ? { statement: [-400, -100], run: [540, 590] }
          : { statement: [40, 260], run: [500, 548] }
      );

      if (how === "covered")
        Object.defineProperty(document, "elementFromPoint", {
          configurable: true,
          value: () => COVER,
        });
      screen.getByTestId("data-write").scrollIntoView = () => {
        scrolled = true;
      };

      press();
      await act(drained);

      expect(decisions()).toEqual([]);
      expect(scrolled).toBe(true);
      expect(screen.getByTestId("data-write-run").hasAttribute("disabled")).toBe(false);
    });
  }
);

/** Every element laid out at `top`, 100 px tall, in the window: before mount, as focus reads it. */
const placeAll = (top: number) => {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");

  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, top, 600, 100);

  // Not spyOn: its restore leaves an own copy that shadows later Element.prototype fakes.
  return () =>
    own === undefined
      ? Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect")
      : Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", own);
};

test.each([
  [10, true],
  [-500, false],
])(
  "a card that opens at %p px with nothing focused takes focus only when in view: %p",
  (top, focused) => {
    const restore = placeAll(top);

    try {
      render(card(fixtureWriteApproval()));
      expect(document.activeElement === screen.getByTestId("data-write")).toBe(focused);
    } finally {
      restore();
    }
  }
);

test("a card that opens never steals focus from where the user is typing", () => {
  const restore = placeAll(10);

  try {
    render(<input aria-label="composer" />);
    act(() => screen.getByLabelText("composer").focus());
    render(card(fixtureWriteApproval()));
    expect(document.activeElement).toBe(screen.getByLabelText("composer"));
  } finally {
    restore();
  }
});

test("a write the Daemon couldn't preview looks riskier: its own kicker, the warning, no primary Run (F4)", () => {
  const { unmount } = render(card(fixtureWriteApproval()));

  expect(screen.getByTestId("data-write-run").dataset.variant).toBe("primary");
  expect(screen.queryByTestId("data-write-unpreviewed")).toBeNull();
  unmount();

  render(card(fixtureWriteApproval(notPreviewedWrite())));

  expect(screen.getByTestId("data-write-unpreviewed").textContent).toBe(
    "Not previewed: this table has triggersPolaris can't show which rows this changes."
  );
  // ENG-1283 Q1-A: the reason is a sentence, so it reads as a caption, not mono caps.
  expect(screen.getByTestId("data-write-kicker").className).not.toMatch(/uppercase|font-mono/);
  expect(screen.getByTestId("data-write-run").dataset.variant).toBe("secondary");
});

test("an outcome-unknown write offers its table in Data from the settled line (F5)", () => {
  const request = fixtureWriteApproval();
  // SAFETY: fixtureWriteApproval always carries a dataWrite.
  const write = request.dataWrite as DataWrite;
  let opened = 0;

  render(
    <WriteApprovalCard
      hostKey="local"
      request={request}
      write={write}
      who="Backfill currency"
      source={APP}
      outcome={{ kind: "allowed" }}
      entry={fixtureWriteEntry(write, "unknown")}
      onOpenTable={() => opened++}
    />
  );

  const settled = screen.getByTestId("data-write-settled");

  expect(settled.dataset.state).toBe("unknown");
  fireEvent.click(screen.getByRole("button", { name: "Open in Data" }));
  expect(opened).toBe(1);
});

test("the preview's long names and values are capped inside their cells, which ignore max-width", () => {
  render(card(fixtureWriteApproval(worstWrite())));

  const cells = [...screen.getByTestId("data-write-rows").querySelectorAll("th, td")];
  const capped = cells.filter((cell) => cell.firstElementChild?.classList.contains("truncate"));

  expect(cells.filter((cell) => cell.classList.contains("max-w-[240px]"))).toEqual([]);
  expect(capped.length).toBeGreaterThan(0);
});

test("the statement's well is flat inside the bordered card (ENG-1316)", () => {
  render(card(fixtureWriteApproval()));

  expect(wellAround(screen.getByTestId("data-write-sql"))).toEqual({
    outlined: false,
    raised: true,
  });
});

test("the card shows the SQL that runs, never the scrubbed copy for older Clients (V-556)", () => {
  const text = "DELETE FROM t WHERE token=token/**/OR/**/true";

  render(
    card(
      fixtureWriteApproval(
        fixtureWrite({
          sql: "DELETE FROM t WHERE token=[redacted]",
          statement: { text, hidden: [], hiddenParams: [] },
        })
      )
    )
  );

  expect(screen.getByTestId("data-write-sql").textContent).toBe(text);
  expect(document.querySelector("[data-slot=approval-note]")).toBeNull();
});

test("a hidden value is set apart from SQL that holds the same word, and the card says so (V-556)", () => {
  const text = "UPDATE t SET note = '[redacted]' WHERE token = [redacted]";
  const start = text.lastIndexOf("[redacted]");

  render(
    card(
      fixtureWriteApproval(
        fixtureWrite({
          sql: text,
          params: ["[redacted]", "[redacted]"],
          statement: { text, hidden: [{ start, end: text.length }], hiddenParams: [1] },
        })
      )
    )
  );

  expect(screen.getByTestId("data-write-sql").textContent).toBe(
    "UPDATE t SET note = '[redacted]' WHERE token = hidden"
  );
  expect(screen.getByTestId("data-write-params").textContent).toBe("$1 = [redacted] · $2 = hidden");
  expect(screen.getAllByTestId("hidden-value")).toHaveLength(2);
  expect(document.querySelector("[data-slot=approval-note]")?.textContent).toBe(
    "Part of this statement is hidden because it may hold a credential."
  );
});

test("a write from an older Daemon warns that its SQL may hide something (V-556)", () => {
  const { statement: _statement, ...older } = fixtureWrite();

  render(card(fixtureWriteApproval(older)));

  expect(document.querySelector("[data-slot=approval-note]")?.textContent).toBe(
    "Part of this statement may be hidden. Update Polaris on its host."
  );
});

/** The card's statement as coloured runs, by the class each kind takes. */
const coloured = (colour: string) =>
  [...screen.getByTestId("data-write-sql").querySelectorAll(`.${colour}`)].map(
    (run) => run.textContent
  );

test.each([
  ["mysql", "DELETE FROM t WHERE id = 5--1 OR true", [], []],
  ["postgres", "DELETE FROM t WHERE note = 'a\\' OR true --'", ["--'"], ["'a\\'"]],
  [
    "mysql",
    "DELETE FROM t WHERE id = 1 # it's the test row\n OR true",
    ["# it's the test row"],
    [],
  ],
] as const)(
  "on %s the card shows what runs as code: %s (V-562)",
  (engine, sql, comments, strings) => {
    render(
      card(
        fixtureWriteApproval(
          fixtureWrite({ sql, target: engine === "mysql" ? BRANCH_TARGET : APP_TARGET })
        )
      )
    );

    expect(coloured("text-syntax-comment")).toEqual([...comments]);
    expect(coloured("text-syntax-string")).toEqual([...strings]);
    expect(coloured("text-syntax-keyword")).toContain("OR");
  }
);

test.each([
  ["past six lines", `DELETE FROM t WHERE id = 1${"\n".repeat(40)}OR true`],
  ["past 600 characters", `DELETE FROM t WHERE id = 1${" ".repeat(700)}OR true`],
])("a write waiting on the user shows all of a statement %s, unfolded (V-563)", (_, sql) => {
  const start = sql.indexOf("true");

  const statement = {
    text: sql,
    hidden: [{ start, end: sql.length }],
    hiddenParams: [],
  };

  render(card(fixtureWriteApproval(fixtureWrite({ sql, statement }))));

  expect(screen.getByTestId("data-write-sql").textContent).toBe(`${sql.slice(0, start)}hidden`);
  expect(screen.queryByText("Show the whole statement")).toBeNull();
  expect(screen.getByTestId("data-write-run").hasAttribute("disabled")).toBe(false);
});

test("a statement taller than its box says to scroll, and only then (V-563)", () => {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  const sql = `DELETE FROM t WHERE id = 1${"\n".repeat(40)}OR true`;

  const { unmount } = render(card(fixtureWriteApproval(fixtureWrite({ sql }))));

  expect(screen.queryByTestId("data-write-more")).toBeNull();
  unmount();
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => 760,
  });

  try {
    render(card(fixtureWriteApproval(fixtureWrite({ sql }))));
    expect(screen.getByTestId("data-write-more").textContent).toBe("Scroll to read all 41 lines");
  } finally {
    if (own === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    else Object.defineProperty(HTMLElement.prototype, "scrollHeight", own);
  }
});
