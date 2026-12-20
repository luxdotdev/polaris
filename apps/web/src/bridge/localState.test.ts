import { describe, expect, test } from "bun:test";
import { createBrowserLocalState } from "./localState.ts";

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();

  get length() {
    return this.items.size;
  }

  clear() {
    this.items.clear();
  }

  getItem(key: string) {
    return this.items.get(key) ?? null;
  }

  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }

  removeItem(key: string) {
    this.items.delete(key);
  }

  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
}

describe("browser Client Settings", () => {
  test("Product telemetry choices survive a reload", () => {
    const storage = new MemoryStorage();

    const chosen = {
      usageMetrics: false,
      crashReports: true,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: null,
    };

    createBrowserLocalState({ storage, version: "0.14.0" }).setProductTelemetry(chosen);
    const reloaded = createBrowserLocalState({ storage, version: "0.14.0" });

    expect(reloaded.settingsView().productTelemetry).toEqual(chosen);
  });
});
