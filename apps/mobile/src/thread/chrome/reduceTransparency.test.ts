import { describe, expect, test } from "bun:test";
import { reduceTransparencyStore } from "./reduceTransparency.ts";
import { chromeSurface } from "./surface.ts";

const deferredSource = () => {
  let resolve: (enabled: boolean) => void = () => {};

  let reject: (error: Error) => void = () => {};

  let emit: (enabled: boolean) => void = () => {};

  const read = new Promise<boolean>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    source: {
      read: () => read,
      listen: (onChange: (enabled: boolean) => void) => {
        emit = onChange;

        return () => {};
      },
    },
    resolve,
    reject,
    emit: (enabled: boolean) => emit(enabled),
  };
};

const ios = { platform: "ios", liquidGlass: true, glassApi: true } as const;

const surfaceOf = (value: boolean | undefined) =>
  chromeSurface({ ...ios, reduceTransparency: value });

describe("the chrome before Reduce Transparency is known (ENG-1660)", () => {
  test("stays plain while the native read is pending, then follows the answer", async () => {
    const fake = deferredSource();
    const store = reduceTransparencyStore(fake.source);
    store.subscribe(() => {});

    expect(surfaceOf(store.snapshot())).toBe("plain");

    fake.resolve(false);
    await Promise.resolve();

    expect(surfaceOf(store.snapshot())).toBe("glass");
  });

  test("never draws glass for a user who has it on", async () => {
    const fake = deferredSource();
    const store = reduceTransparencyStore(fake.source);
    const seen: string[] = [];
    store.subscribe(() => seen.push(surfaceOf(store.snapshot())));
    seen.push(surfaceOf(store.snapshot()));

    fake.resolve(true);
    await Promise.resolve();

    expect(seen).not.toContain("glass");
  });

  test("a live change is not overwritten by a read that answers late", async () => {
    const fake = deferredSource();
    const store = reduceTransparencyStore(fake.source);
    store.subscribe(() => {});

    fake.emit(true);
    fake.resolve(false);
    await Promise.resolve();

    expect(store.snapshot()).toBe(true);
  });

  test("a failed read leaves the chrome plain", async () => {
    const fake = deferredSource();
    const store = reduceTransparencyStore(fake.source);
    store.subscribe(() => {});

    fake.reject(new Error("no native module"));
    await Promise.resolve();
    await Promise.resolve();

    expect(store.snapshot()).toBe(true);
    expect(surfaceOf(store.snapshot())).toBe("plain");
  });

  test("a later mount reads the settled value without asking again", async () => {
    let reads = 0;
    const fake = deferredSource();

    const store = reduceTransparencyStore({
      ...fake.source,
      read: () => {
        reads += 1;

        return fake.source.read();
      },
    });

    const stop = store.subscribe(() => {});
    fake.resolve(true);
    await Promise.resolve();
    stop();
    store.subscribe(() => {});

    expect(store.snapshot()).toBe(true);
    expect(reads).toBe(1);
  });
});
