import { expect } from "bun:test";
import { property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  families,
  keyed,
  keyedValues,
  readings,
  shown,
  type Reading,
} from "./redactorForms.testing.ts";

// Each run reads one value in every place of its family, by everything that reads there.
const options = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1845_0005n, maxRuns: 3 };

const leaks = (read: ReadonlyArray<Reading>, secret: string) =>
  read.filter(({ output }) => shown(output, secret).length > 0);

for (const [name, cases] of Object.entries(families)) {
  propTest(
    `ADR 0157 hides ${name}, wherever it stands`,
    options,
    property(cases, (samples) => {
      const left = samples.flatMap((sample) =>
        leaks(readings(sample), sample.secret).map((leak) => ({ ...leak, form: sample.form }))
      );

      expect(left.slice(0, 5)).toEqual([]);
    })
  );
}

for (const [name, values] of Object.entries(keyedValues)) {
  propTest(
    `ADR 0157 hides a field, a header and an attribute named ${name}`,
    options,
    property(values, (value) => {
      expect(leaks(keyed(name, value), value)).toEqual([]);
    })
  );
}
