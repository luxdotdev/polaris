---
status: proposed (ENG-1840)
amends: ADR 0092
---

# A popped-out Browser is its own window, and its live pages move there

## Context

Output is narrow for a web page. The owner asked for a button that shows a session's Browser at a
window's full width. Each tab is a live `WebContentsView` in main with form text, scroll, history
and an agent's CDP attachment, so opening the same URL in a second window would lose what matters.
Until now one window showed one Browser, and showing a view hid all the others.

## Decision

- **The view moves; nothing loads.** Popping out re-parents the session's views to another window's
  content view, and bringing back re-parents them again. The `webContents`, and so its debugger,
  is never recreated.
- **One pure function decides what shows.** `browser/places.ts` holds, per session, whether its
  Browser is in Output or its own window and what each renderer has laid out. `layoutOf` maps that
  to each view's window and bounds, and to the sessions the app claims from their Hosts. The
  registry applies the answer. It is tested over every combination (ADR 0145), and
  `windows.tear.ts` checks over the real registry, in any order of events, that a view is in
  exactly one live window and is never lost (ADR 0143).
- **Output is home.** Closing the window, its bar crashing, closing the main window, removing the
  Host and quitting all bring the Browser back, and no tab closes. Archiving the session closes its
  tabs and the window. Where a Browser is isn't saved, so a restart starts in Output; only the
  window's size and place are. A closing window is destroyed without asking its renderer, so a hung
  bar can't hold a quit.
- **The window has a small renderer of its own.** It loads `browser.html`, an entry with the bar
  and the tabs and none of the app, through the same opener as the main window (`main/window.ts`):
  the same preload, sandbox, navigation, window-open and WebRTC rules, with only its own page
  trusted.
- **Its authority is bound to the window, not to a URL.** `browser/limit.ts` ties the window's
  `webContents` to one Host and one session before its page runs. It may send only the Browser's
  own requests for that session and follow only that session's tabs and window feeds. Every other
  request, feed and channel refuses it, and app-wide broadcasts don't reach it.
- **It counts as shown while it is visible**, so the Host's claim on the session's Browser follows
  the window, and is released when it is minimized or hidden.

## Considered options

- **A `window.open` child drawn by the main renderer through a portal.** No second React app,
  and it would save most of the second renderer (not measured). Rejected: it dies with the main page's reload or
  crash, it runs with the main renderer's whole bridge, and it needs the main window to allow
  `window.open`, which it refuses today.
- **The bar drawn natively, or by a view with no framework.** Lighter, but a second implementation
  of the tab strip, address field and pick states to keep in step.
- **Loading the URL again in a new window.** Loses the form, the scroll and the agent's attachment.

## Consequences

- A popped-out Browser costs about 155 MB while it is out (a Mac Studio, the built app: the median
  of four trips out and back in two runs, 153 and 158 MB, nearly all the bar's renderer). Nothing is spent before the first
  one, and it is returned on the way back.
- A picked element belongs to the composer, which is in the main window: main hands it over, and
  the popped-out window says where it went.
- Whether DevTools is open is still each bar's own state, so the toggle can start wrong after a
  move (a follow-up).
