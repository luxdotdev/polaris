import "../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { createFakeFiles } from "../files/fake.ts";
import { coordinatorFixture } from "../lsp/coordinator.testing.ts";
import { LanguageQueries } from "../lsp/queries.ts";
import { editorLanguages, getEditorLanguages } from "./app.ts";
import { configureEditor } from "./buffers.ts";

afterEach(() => configureEditor(null));

test("a replaced app module uses the open buffer's existing language owner for Check again", async () => {
  const f = coordinatorFixture();
  const file = f.open("installed.sh");
  await f.settled(file);
  const queries = new LanguageQueries(f.coordinator);

  configureEditor({
    languages: f.coordinator,
    languageRuntime: { coordinator: f.coordinator, queries },
    files: createFakeFiles(),
    kv: null,
    prefs: () => ({ vim: false, autosave: false }),
    hostLabel: () => "fixture",
    hostHome: () => null,
    canWrite: () => false,
  });

  try {
    // As after a reload: this app module never started the Editor that has the file open.
    expect(editorLanguages).not.toBe(f.coordinator);

    const owner = getEditorLanguages();
    expect(owner).toBe(f.coordinator);
    await owner?.recheck(file.key);

    expect(f.requests.filter((method) => method === "languages.discover")).toHaveLength(2);
    expect(file.text()).toBe("export const value = 42;");
  } finally {
    queries.unwatch();
    f.coordinator.dispose();
  }
});
