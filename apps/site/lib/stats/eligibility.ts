import { shiftDay } from "./records";

interface RegistrationEvidence {
  readonly host: string;
  readonly registrationDay: string | null;
  readonly receivedDays: ReadonlyArray<string | null> | null;
}

const isDay = (day: string | null): day is string =>
  day !== null &&
  /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  shiftDay(day, 0) === day;

/** Earliest UTC day on which the registration is a week old and three receipts exist (ADR 0142). */
export function eligibleDays(rows: Iterable<RegistrationEvidence>): ReadonlyMap<string, string> {
  const evidence = new Map<string, { registered: string; received: Set<string> }>();

  for (const { host, registrationDay, receivedDays } of rows) {
    if (!isDay(registrationDay)) continue;
    const seen = evidence.get(host) ?? { registered: registrationDay, received: new Set<string>() };

    for (const day of receivedDays ?? []) {
      if (isDay(day)) seen.received.add(day);
    }

    if (registrationDay > seen.registered) seen.registered = registrationDay;
    evidence.set(host, seen);
  }

  const eligible = new Map<string, string>();

  for (const [host, { registered, received }] of evidence) {
    const third = [...received].filter((day) => day >= registered).sort()[2];

    if (third === undefined) continue;
    const aged = shiftDay(registered, 7);

    eligible.set(host, third > aged ? third : aged);
  }

  return eligible;
}
