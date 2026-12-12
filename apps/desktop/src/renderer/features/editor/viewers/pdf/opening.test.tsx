import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { BinaryFile } from "../index.ts";
import {
  OpeningNotice,
  OpeningView,
  type OpenPdf,
  type PasswordAsk,
  usePdfOpening,
} from "./opening.tsx";

afterEach(cleanup);

const FILE: BinaryFile = {
  hostKey: "fixture",
  path: "/docs/report.pdf",
  size: 1024,
  mimeType: "application/pdf",
  read: async () => new Uint8Array(),
  blob: async () => new Blob(),
};

/** One try at opening, as the test sees it. */
interface Try {
  ask: PasswordAsk | null;
  readonly fail: (reason: string) => void;
  readonly open: (pdf: PDFDocumentProxy) => void;
  readonly submitted: string[];
  closed: boolean;
}

/** An opening the test drives: password asks, a failed range read, the document. */
const driven = () => {
  const tries: Try[] = [];

  const open: OpenPdf = (_file, failed) => {
    let resolve: (pdf: PDFDocumentProxy) => void = () => undefined;
    const promise = new Promise<PDFDocumentProxy>((r) => (resolve = r));

    const one: Try = { ask: null, fail: failed, open: resolve, submitted: [], closed: false };

    tries.push(one);

    return {
      promise,
      onPassword: (ask) => void (one.ask = ask),
      close: () => void (one.closed = true),
    };
  };

  const last = () => {
    const one = tries.at(-1);

    if (one === undefined) throw new Error("nothing opened");

    return one;
  };

  /** pdf.js asks for a password; `incorrect` after a wrong one. */
  const askPassword = (incorrect: boolean) =>
    act(() => last().ask?.((value) => void last().submitted.push(value), incorrect ? 2 : 1));

  return { open, tries, last, askPassword };
};

const Harness = ({ open }: { readonly open: OpenPdf }) => {
  const { view, submit, tryAgain } = usePdfOpening(FILE, open);

  if (OpeningView.$is("Open")(view)) return <p>Document open</p>;

  return (
    <OpeningNotice
      file={FILE}
      view={view}
      onSubmit={submit}
      onTryAgain={tryAgain}
      onClose={() => {}}
    />
  );
};

test("a read that fails while the password prompt shows leaves the failure alone, no live form (06-4)", () => {
  const pdf = driven();
  const screen = render(<Harness open={pdf.open} />);
  pdf.askPassword(false);
  expect(screen.getByLabelText("Password")).toBeTruthy();
  act(() => pdf.last().fail("The PDF changed while it was being read. Reopen the tab."));

  expect(screen.getByText("Couldn't read report.pdf")).toBeTruthy();
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open PDF" })).toBeNull();
});

test("a failure offers Try again, which opens the file afresh (06-4)", async () => {
  const pdf = driven();
  const screen = render(<Harness open={pdf.open} />);
  act(() => pdf.last().fail("Couldn't reach fixture."));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(pdf.tries).toHaveLength(2);
  expect(pdf.tries[0]?.closed).toBe(true);
  expect(screen.getByText("Opening report.pdf…")).toBeTruthy();
  // SAFETY: the harness only checks that a document arrived; it never reads it.
  await act(async () => pdf.last().open({} as PDFDocumentProxy));
  expect(screen.getByText("Document open")).toBeTruthy();
});

test("a submitted password reads as checking until pdf.js answers, then a wrong one says so (06-4)", () => {
  const pdf = driven();
  const screen = render(<Harness open={pdf.open} />);
  pdf.askPassword(false);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
  fireEvent.submit(screen.getByRole("button", { name: "Open PDF" }));

  expect(pdf.last().submitted).toEqual(["hunter2"]);
  expect(screen.getByText("Checking the password for report.pdf…")).toBeTruthy();
  pdf.askPassword(true);
  expect(screen.getByText("Incorrect password. Try again.")).toBeTruthy();
});
