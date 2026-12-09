import type { PromptMarkKind } from "../prompt/parse.ts";

type Mark = Exclude<PromptMarkKind, "commandEnd">;

interface Caret {
  readonly text: string;
  readonly cursor: number;
}

const same = (a: Caret, b: Caret) => a.text === b.text && a.cursor === b.cursor;

const printable = /^[^\p{Cc}]+$/u;

const limit = 512;

// Allocate only the Unicode pages touched by outstanding input, not a copy of the byte stream.
const alphabet = () => {
  const pages = new Map<number, Uint8Array>();

  return {
    has(char: string) {
      const cp = char.codePointAt(0) ?? 0;

      return pages.get(Math.floor(cp / 256))?.[cp % 256] === 1;
    },
    add(char: string) {
      const cp = char.codePointAt(0) ?? 0;
      const index = Math.floor(cp / 256);
      let page = pages.get(index);

      if (!page) {
        page = new Uint8Array(256);
        pages.set(index, page);
      }

      page[cp % 256] = 1;
    },
    clear: () => pages.clear(),
  };
};

export const createPromptRecovery = () => {
  const outstanding = alphabet();
  const previousScreen = alphabet();
  let suspended = false;
  let probe: { base: Caret; next: Caret; distinct: boolean } | null = null;
  let enter: "none" | "unique" | "ambiguous" = "none";
  let tail = false;
  let command: "none" | "started" | "prompt" = "none";

  const confirmed = () => {
    suspended = tail = false;
    enter = command = "none";
    probe = null;
    outstanding.clear();
    previousScreen.clear();
  };

  const distinguishable = (data: string) => {
    for (const char of data) if (!outstanding.has(char) && !previousScreen.has(char)) return true;

    return false;
  };

  const predict = (data: string, base: Caret | null) => {
    if (!suspended || !base || !printable.test(data) || data.length > limit) return null;
    // An identical late echo cannot witness FIFO progress (ADR 0143).
    const previous = probe && same(probe.base, base) ? probe : null;
    const from = previous?.next ?? base;
    const distinct = previous?.distinct === true || distinguishable(data);
    const text = from.text.slice(0, from.cursor) + data + from.text.slice(from.cursor);

    if (text.length - base.text.length > limit) return null;

    return { base, next: { text, cursor: from.cursor + data.length }, distinct };
  };

  const sent = (data: string, base: Caret | null) => {
    if (!data) return;
    command = "none";
    probe = predict(data, base);

    for (const char of data) {
      tail = char !== "\r" && char !== "\n";

      if (!tail) enter = enter === "none" ? "unique" : "ambiguous";

      outstanding.add(char);
    }
  };

  const mark = (kind: Mark, live: boolean) => {
    probe = null;

    if (!live) {
      command = "none";

      return;
    }

    if (kind === "commandStart") previousScreen.clear();

    if (kind === "commandStart" && enter === "unique") {
      enter = "none";
      command = tail ? "none" : "started";
    } else if (kind === "promptStart" && command === "started") command = "prompt";
    else if (kind === "inputStart" && command === "prompt") confirmed();
    else command = "none";
  };

  return {
    sent,
    mark,
    confirmed,
    observe(caret: Caret) {
      if (!probe?.distinct || !same(probe.next, caret)) return null;
      const fromEmpty = probe.base.text === "";
      confirmed();

      return { fromEmpty };
    },
    suspended: () => suspended,
    suspend(screen = "") {
      for (const char of screen) previousScreen.add(char);
      suspended = true;
      probe = null;
      command = "none";
    },
  };
};

export type PromptRecovery = ReturnType<typeof createPromptRecovery>;
