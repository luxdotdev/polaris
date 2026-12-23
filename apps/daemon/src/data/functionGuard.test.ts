import { expect, test } from "bun:test";
import { DataError } from "@polaris/protocol";
import { unreadableCatalog } from "./functionGuard.ts";

/** What the catalog query's failure is turned into. */
const thrown = (errno: number) => {
  const error = Object.assign(new Error("server error"), { errno });

  try {
    return unreadableCatalog(error);
  } catch (result) {
    return { result, error };
  }
};

test("ENG-1502: an unreadable function catalog refuses the call and names the grant", () => {
  const { result } = thrown(1142);

  expect(result).toBeInstanceOf(DataError);
  expect(String(result)).toContain("can't read MySQL's lists of loadable functions");
});

test("ENG-1502: another catalog failure is not reported as a missing grant", () => {
  const { result, error } = thrown(2013);

  expect(result).toBe(error);
});
