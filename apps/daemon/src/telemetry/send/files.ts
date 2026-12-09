import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Schema } from "effect";

const missingFile = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

export const readPrivateFile = (path: string, maxBytes: number) => {
  try {
    if (statSync(path).size <= maxBytes) return readFileSync(path, "utf8");
  } catch (error) {
    if (!missingFile(error)) throw error;
  }

  return undefined;
};

export const replacePrivateFile = (path: string, body: string) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${crypto.randomUUID()}.part`;

  try {
    writeFileSync(partial, body, { mode: 0o600, flag: "wx" });
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
};
