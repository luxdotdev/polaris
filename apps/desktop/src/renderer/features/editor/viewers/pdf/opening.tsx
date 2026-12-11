/** Opening a PDF (06-4): the document, a password prompt or a failure, and the notice shown until it opens. */
import { Button } from "@polaris/ui";
import { useEffect, useState } from "react";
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

interface Password {
  readonly submit: (value: string) => void;
  readonly incorrect: boolean;
}

export const usePdfOpening = (file: BinaryFile, open: OpenPdf) => {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState("");
  const [password, setPassword] = useState<Password | null>(null);

  useEffect(() => {
    let active = true;

    // oxlint-disable-next-line react/set-state-in-effect -- Replacing the BinaryFile destroys the previous document; never keep rendering its proxy.
    setPdf(null);
    setError("");
    setPassword(null);

    const opened = open(file, (reason) => {
      if (active) setError(reason);
    });

    opened.onPassword((submit, reason) => {
      if (active)
        setPassword({
          submit: (value) => {
            submit(value);
            setPassword(null);
          },
          incorrect: reason === 2,
        });
    });

    void opened.promise
      .then((doc) => {
        if (active) setPdf(doc);
      })
      .catch((reason) => {
        if (active) setError(pdfError(reason));
      });

    return () => {
      active = false;
      opened.close();
    };
  }, [file, open]);

  return { pdf, error, password };
};

export const OpeningNotice = ({
  file,
  error,
  password,
  onClose,
}: {
  readonly file: BinaryFile;
  readonly error: string;
  readonly password: Password | null;
  readonly onClose: () => void;
}) => (
  <div className="pdf-viewer">
    <div role="status" className="pdf-notice">
      <p className="text-body">
        {error
          ? `Couldn't read ${baseName(file.path)}`
          : password
            ? `${baseName(file.path)} is password-protected`
            : `Opening ${baseName(file.path)}…`}
      </p>
      {error && <p className="text-caption text-text-subtle">{error}</p>}
      {password && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.querySelector("input");

            password.submit(input?.value ?? "");
          }}
        >
          <label className="text-caption">
            {password.incorrect ? "Incorrect password. Try again." : "Password"}
            <input autoFocus name="password" type="password" required />
          </label>
          <Button size="sm" type="submit">
            Open PDF
          </Button>
        </form>
      )}
      <Button size="sm" onClick={onClose}>
        Close tab
      </Button>
    </div>
  </div>
);
