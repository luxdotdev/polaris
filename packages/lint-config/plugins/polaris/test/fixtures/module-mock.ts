import { mock } from "bun:test";
import { mock as fake } from "bun:test";
import * as bunTest from "bun:test";

void mock.module("./a.ts", () => ({}));
void fake.module("./b.ts", () => ({}));
void bunTest.mock.module("./c.ts", () => ({}));
void mock["module"]("./d.ts", () => ({}));

mock(() => undefined);
mock.restore();

const loader = { module: (name: string) => name };
loader.module("./e.ts");

export const seam = (mock: { module: (name: string) => void }) => mock.module("./f.ts");
