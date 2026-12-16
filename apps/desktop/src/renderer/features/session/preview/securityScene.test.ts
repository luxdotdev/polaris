import { expect, test } from "bun:test";
import { securityModels } from "./securityScene.ts";

test("the Daybreak scene's Codex Models report Daybreak as model/list did (ADR 0147)", () => {
  const daybreakOf = (id: string) =>
    securityModels("daybreak", "codex")
      .models.filter((m) => m.id === id)
      .map((m) => ("daybreak" in m ? m.daybreak : null))[0];

  expect(daybreakOf("gpt-6-sol")).toBe("available");
  expect(daybreakOf("gpt-6.1-sol")).toBe("unavailable");
});
