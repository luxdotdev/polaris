import { expect, test } from "bun:test";
import { cacheFilesOf, type HomeCacheModule } from "./native.ts";

/** The module as builds before ENG-1821 have it. */
interface Widgets extends Partial<HomeCacheModule> {
  readonly write: () => void;
  readonly reload: () => void;
}

const older: Widgets = { write: () => undefined, reload: () => undefined };

test("a build without the files, or with an older widgets module, keeps nothing", () => {
  expect(cacheFilesOf(null)).toBeNull();
  expect(cacheFilesOf(older)).toBeNull();
  expect(cacheFilesOf({ ...older, homeCacheRead: async () => null })).toBeNull();
});
