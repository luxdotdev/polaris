/** The pieces every Account Settings page is built from: the star, cards, wells, rows, confirms. */
import { Match } from "effect";
import { rowControlsOf, type RowControls, type Row } from "../rows.ts";
import type { Step } from "../state.ts";
import { html, Markup } from "./html.ts";

export const star = (size: number) => html`<svg
  width="${size}"
  height="${size}"
  viewBox="0 0 16 16"
  shape-rendering="crispEdges"
  aria-hidden="true"
>
  <rect x="7" y="0" width="2" height="16" fill="var(--starlight)" opacity=".55" />
  <rect x="0" y="7" width="16" height="2" fill="var(--starlight)" opacity=".55" />
  <rect x="6" y="3" width="4" height="10" fill="var(--starlight)" opacity=".8" />
  <rect x="3" y="6" width="10" height="4" fill="var(--starlight)" opacity=".8" />
  <rect x="6" y="6" width="4" height="4" fill="var(--star-core)" />
</svg>`;

export const pageHead = (title: string, lede: string, action?: Markup) =>
  html`<header class="head">
    <div>
      <h1>${title}</h1>
      <p>${lede}</p>
    </div>
    ${action}
  </header>`;

export interface CardParts {
  readonly title: string;
  readonly aside?: Markup | string | undefined;
  readonly body: Markup;
  /** A sentence under the well; without one the card ends just below it. */
  readonly foot?: string | undefined;
  readonly label?: string | undefined;
}

export const card = ({ title, aside, body, foot, label }: CardParts) => html`<section
  class="card"
  aria-label="${label ?? title}"
>
  <div class="card-head">
    <h2>${title}</h2>
    ${aside instanceof Markup || aside === undefined ? aside : html`<span class="subtle">${aside}</span>`}
  </div>
  ${body}
  ${foot === undefined ? html`<div class="card-end"></div>` : html`<p class="card-foot">${foot}</p>`}
</section>`;

export const well = (rows: ReadonlyArray<Markup>) => html`<div class="well">${rows}</div>`;

export const notice = (text: string | null) =>
  text === null ? html`` : html`<p class="notice" role="status">${text}</p>`;

/** One action button; `data-act` and `data-key` are what the client listens for. */
export const actButton = (
  act: "ask" | "cancel" | "run",
  key: string,
  label: string,
  variant: "outline" | "cancel" | "danger" | "text",
  busy = false,
  name?: string
) =>
  html`<button
    type="button"
    class="btn ${variant}"
    data-act="${act}"
    data-key="${key}"
    ${name === undefined || name === label ? html`` : html` aria-label="${name}"`}
    ${busy ? html` disabled aria-busy="true"` : html``}
  >
    ${label}
  </button>`;

const confirmView = (key: string, confirm: Extract<RowControls, { _tag: "Confirm" }>) =>
  html`<div class="confirm" role="group" aria-label="${confirm.label}">
    <div class="confirm-body">
      <p>${confirm.text}</p>
      ${
        confirm.refusal === null || confirm.refusal === confirm.text
          ? html``
          : html`<p class="refusal" role="alert">${confirm.refusal}</p>`
      }
    </div>
    <div class="confirm-actions">
      ${actButton("cancel", key, "Cancel", "cancel", confirm.busy)}
      ${
        confirm.instead === undefined
          ? actButton("run", key, confirm.verb, "danger", confirm.busy, confirm.label)
          : html`<a class="btn outline" href="${confirm.instead.href}">${confirm.instead.label}</a>`
      }
    </div>
  </div>`;

/** A row with its name, second line and Revoke/Remove/Sign out, confirmed in place. */
export const actionRow = (row: Row, step: Step) => {
  const controls = rowControlsOf(row, step);

  const text = html`<div class="row-text">
    <div class="row-name">
      ${row.name}${row.tag === "" ? html`` : html` <span class="subtle">· ${row.tag}</span>`}
    </div>
    <div class="row-line">${row.line}</div>
  </div>`;

  return Match.valueTags(controls, {
    Button: ({ label, busy }) =>
      html`<div class="row">
        <div class="row-main">
          ${text}${actButton(row.confirm === null ? "run" : "ask", row.key, label, "outline", busy)}
        </div>
      </div>`,
    Confirm: (confirm) =>
      html`<div class="row">
        <div class="row-main">${text}</div>
        ${confirmView(row.key, confirm)}
      </div>`,
  });
};

export const emptyWell = (title: string, text: string, action?: Markup) =>
  well([
    html`<div class="empty">
      <strong>${title}</strong>
      <p>${text}</p>
      ${action}
    </div>`,
  ]);

/** Rows still being read: their shape, no words. */
export const loadingWell = (rows: number) =>
  html`<div class="well loading" aria-busy="true">
    <span class="sr">Reading your account…</span>${Array.from(
      { length: rows },
      () =>
        html`<div class="row">
          <div class="row-main">
            <div class="row-text">
              <div class="skeleton short"></div>
              <div class="skeleton long"></div>
            </div>
          </div>
        </div>`
    )}
  </div>`;
