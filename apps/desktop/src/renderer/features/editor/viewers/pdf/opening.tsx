/** Opening a PDF (06-4): the document, a password prompt or a failure, and the notice shown until it opens. */
import { Button } from "@polaris/ui";
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { baseName } from "../../model/language.ts";
import type { BinaryFile } from "../index.ts";
import { pdfError } from "./model.ts";

/** pdf.js asks for a password through this; `reason` 2 means the last one was wrong. */
export type PasswordAsk = (submit: (value: string) => void, reason: number) => void;

/** What opening hands back: the document's promise, where password asks go, and a close. */
export interface Opened {
  readonly promise: Promise<PDFDocumentProxy>;
  readonly onPassword: (ask: PasswordAsk) => void;
  readonly close: () => void;
}

export type OpenPdf = (file: BinaryFile, failed: (reason: string) => void) => Opened;

interface Context {
  /** pdf.js said the last password was wrong. */
  readonly incorrect: boolean;
  readonly reason: string;
}

const fail = ({ event }: { readonly event: { readonly reason: string } }) => ({
  target: "failed" as const,
  context: { incorrect: false, reason: event.reason },
});

const ask = ({ event }: { readonly event: { readonly incorrect: boolean } }) => ({
  target: "password" as const,
  context: { incorrect: event.incorrect, reason: "" },
});

/** One try at opening a file: a failure from any step ends it, and only a prompt takes a password. */
export const pdfOpenMachine = createMachine({
  id: "pdfOpen",
  schemas: {
    context: types<Context>(),
    events: {
      password: types<{ readonly incorrect: boolean }>(),
      submit: types<Record<string, never>>(),
      opened: types<Record<string, never>>(),
      failed: types<{ readonly reason: string }>(),
    },
  },
  context: { incorrect: false, reason: "" },
  initial: "opening",
  states: {
    opening: { on: { password: ask, opened: { target: "open" }, failed: fail } },
    password: { on: { password: ask, submit: { target: "checking" }, failed: fail } },
    checking: { on: { password: ask, opened: { target: "open" }, failed: fail } },
    // A range read failing later destroys the document (openPdf closes it), so it can't stay.
    open: { on: { failed: fail } },
    failed: { type: "final" },
  },
});

export type PdfOpenSnapshot = ReturnType<typeof pdfOpenMachine.resolveState>;

const openings = createMachineStore(pdfOpenMachine);

/** A test's teardown. */
export const clearPdfOpenings = () => openings.clear();

export type OpeningView = Data.TaggedEnum<{
  Opening: Record<never, never>;
  Password: { readonly incorrect: boolean };
  Checking: Record<never, never>;
  Open: { readonly pdf: PDFDocumentProxy };
  Failed: { readonly reason: string };
}>;

export const OpeningView = Data.taggedEnum<OpeningView>();

/** The document shows only once this try opened it; until then, the step this try is at. */
export const openingViewOf = (
  snapshot: PdfOpenSnapshot,
  pdf: PDFDocumentProxy | null
): OpeningView => {
  switch (snapshot.value) {
    case "password":
      return OpeningView.Password({ incorrect: snapshot.context.incorrect });
    case "checking":
      return OpeningView.Checking();
    case "failed":
      return OpeningView.Failed({ reason: snapshot.context.reason });
    case "open":
      return pdf === null ? OpeningView.Opening() : OpeningView.Open({ pdf });
    case "opening":
      return OpeningView.Opening();
  }
};

let tries = 0;

export const usePdfOpening = (file: BinaryFile, open: OpenPdf) => {
  const [again, setAgain] = useState(0);

  const [current, setCurrent] = useState<{ key: string; pdf: PDFDocumentProxy | null } | null>(
    null
  );

  const submitTo = useRef<((value: string) => void) | null>(null);

  useEffect(() => {
    const key = `pdf:${++tries}`;
    let active = true;

    const send = (event: Parameters<typeof openings.send>[1]) =>
      active && openings.send(key, event);

    // oxlint-disable-next-line react/set-state-in-effect -- Replacing the BinaryFile destroys the previous document; never keep rendering its proxy.
    setCurrent({ key, pdf: null });
    submitTo.current = null;

    const opened = open(file, (reason) => send({ type: "failed", reason }));

    opened.onPassword((submit, reason) => {
      submitTo.current = submit;
      send({ type: "password", incorrect: reason === 2 });
    });

    void opened.promise.then(
      (doc) => {
        if (!active) return;
        setCurrent({ key, pdf: doc });
        send({ type: "opened" });
      },
      (reason) => send({ type: "failed", reason: pdfError(reason) })
    );

    return () => {
      active = false;
      opened.close();
      openings.forget(key);
    };
  }, [file, open, again]);

  const key = current?.key ?? null;

  // Before this try's key is set, the store's first snapshot: opening.
  const snapshot = useSyncExternalStore(openings.subscribe, () => openings.get(key ?? ""));

  return {
    view: openingViewOf(snapshot, current?.pdf ?? null),
    /** Hands the password to pdf.js only while this try's prompt is up. */
    submit: (value: string) => {
      if (key !== null && openings.send(key, { type: "submit" })) submitTo.current?.(value);
    },
    tryAgain: () => setAgain((n) => n + 1),
  };
};

const headline = (view: OpeningView, name: string) =>
  OpeningView.$match(view, {
    Opening: () => `Opening ${name}…`,
    Password: () => `${name} is password-protected`,
    Checking: () => `Checking the password for ${name}…`,
    Open: () => `Opening ${name}…`,
    Failed: () => `Couldn't read ${name}`,
  });

export const OpeningNotice = ({
  file,
  view,
  onSubmit,
  onTryAgain,
  onClose,
  closeLabel = "Close tab",
}: {
  readonly file: BinaryFile;
  readonly view: OpeningView;
  readonly onSubmit: (password: string) => void;
  readonly onTryAgain: () => void;
  readonly onClose: () => void;
  readonly closeLabel?: string | undefined;
}) => (
  <div className="pdf-viewer">
    <div role="status" className="pdf-notice">
      <p className="text-body">{headline(view, baseName(file.path))}</p>
      {OpeningView.$is("Failed")(view) ? (
        <>
          <p className="text-caption text-text-subtle">{view.reason}</p>
          <Button size="sm" onClick={onTryAgain}>
            Try again
          </Button>
        </>
      ) : null}
      {OpeningView.$is("Password")(view) ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.querySelector("input");

            onSubmit(input?.value ?? "");
          }}
        >
          <label className="text-caption">
            {view.incorrect ? "Incorrect password. Try again." : "Password"}
            <input autoFocus name="password" type="password" required />
          </label>
          <Button size="sm" type="submit">
            Open PDF
          </Button>
        </form>
      ) : null}
      <Button size="sm" onClick={onClose}>
        {closeLabel}
      </Button>
    </div>
  </div>
);
