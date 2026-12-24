export { TextLayer } from "pdfjs-dist";

import { getDocument, PDFWorker, PDFDataRangeTransport } from "pdfjs-dist";
import { pdfError } from "./model.ts";
import type { BinaryFile } from "../index.ts";

// Read on the first fetch: Vite replaces the glob, and a test importing this module never calls it.
const assets = () =>
  import.meta.glob<string>(
    "../../../../../../node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*",
    {
      eager: true,
      query: "?url&no-inline",
      import: "default",
    }
  );

class BundledData {
  async fetch({ filename }: { filename: string }) {
    const asset = Object.entries(assets()).find(([path]) => path.endsWith(`/${filename}`))?.[1];

    if (!asset) throw new Error(`Missing bundled PDF asset: ${filename}`);
    const response = await fetch(asset);

    if (!response.ok) throw new Error(`Couldn't load PDF asset: ${filename}`);

    return new Uint8Array(await response.arrayBuffer());
  }
}

export function openPdf(file: BinaryFile, failed: (reason: string) => void) {
  const controller = new AbortController();
  const nativeWorker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const worker = PDFWorker.create({ port: nativeWorker });
  let closing: Promise<void> | undefined;

  const close = () => {
    if (closing) return;
    nativeWorker.postMessage({ polarisClosing: true });
    controller.abort();
    closing = task
      .destroy()
      .catch(() => {})
      .finally(() => {
        worker.destroy();
        nativeWorker.terminate();
      });
  };

  class Ranges extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      void file
        .read(begin, end - begin, controller.signal)
        .then((bytes) => {
          if (controller.signal.aborted) return;

          if (bytes.length !== end - begin)
            throw new Error("The PDF changed while it was being read. Reopen the tab.");

          this.onDataRange(begin, bytes);
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            failed(pdfError(error));
            close();
          }
        });
    }
    override abort() {
      controller.abort();
    }
  }

  const range = new Ranges(file.size, null, true);

  const task = getDocument({
    range,
    worker,
    disableAutoFetch: true,
    disableStream: true,
    useWorkerFetch: false,
    BinaryDataFactory: BundledData,
    enableXfa: false,
  });

  return { task, close };
}
