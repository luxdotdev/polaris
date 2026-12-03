import "pdfjs-dist/build/pdf.worker.mjs";

let closing = false;

self.addEventListener("message", (event: MessageEvent<{ polarisClosing?: boolean }>) => {
  if (event.data?.polarisClosing === true) closing = true;
});

// pdf.js 6.5 can reject its parsing continuation after Terminate while a range read fails.
self.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
  if (closing && event.reason instanceof Error && event.reason.message === "Worker was terminated")
    event.preventDefault();
});
