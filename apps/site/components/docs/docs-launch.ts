/** A custom-scheme launch has no success callback; focus leaving the page suppresses its fallback. */
export function watchDocsLaunch({
  windowEvents,
  page,
  fallback,
  delayMs = 1500,
}: {
  readonly windowEvents: EventTarget;
  readonly page: EventTarget & { readonly hidden: boolean; hasFocus(): boolean };
  readonly fallback: (visible: boolean) => void;
  readonly delayMs?: number;
}): () => void {
  const stop = () => {
    clearTimeout(timer);
    windowEvents.removeEventListener("blur", dismiss);
    page.removeEventListener("visibilitychange", dismiss);
    page.removeEventListener("click", dismiss, true);
  };

  const dismiss = () => {
    stop();
    fallback(false);
  };

  const timer = setTimeout(() => {
    if (page.hasFocus() && !page.hidden) fallback(true);
    else stop();
  }, delayMs);

  windowEvents.addEventListener("blur", dismiss);
  page.addEventListener("visibilitychange", dismiss);
  // Capture has already passed for the launch click; the next click dismisses the line.
  page.addEventListener("click", dismiss, true);

  return stop;
}
