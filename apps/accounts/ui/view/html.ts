/** A tagged template that escapes every interpolated value unless it is already markup. */

export class Markup {
  constructor(readonly text: string) {}
  toString() {
    return this.text;
  }
}

type Part = Markup | string | number | boolean | null | undefined | ReadonlyArray<Part>;

export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const render = (part: Part): string => {
  if (part instanceof Markup) return part.text;

  if (Array.isArray(part)) return part.map(render).join("");

  if (part === null || part === undefined || part === false || part === true) return "";

  return escape(String(part));
};

export const html = (strings: TemplateStringsArray, ...parts: ReadonlyArray<Part>) =>
  new Markup(
    strings.reduce((out, text, i) => out + text + (i < parts.length ? render(parts[i]) : ""), "")
  );

/** Trusted markup: only for constants written in this module's source, never for data. */
export const trusted = (text: string) => new Markup(text);
