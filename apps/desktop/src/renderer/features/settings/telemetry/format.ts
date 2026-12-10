/** Times on Settings → Product telemetry: whole hours in the user's clock, as Paper T1 sets them. */
const pad = (n: number) => String(n).padStart(2, "0");

/** "14:00" for the hour an ISO time falls in. */
export const hourLabel = (iso: string) => `${pad(new Date(iso).getHours())}:00`;

/** "14:00 to 15:00": the hour a report covers. */
export const hourRange = (iso: string) =>
  `${hourLabel(iso)} to ${hourLabel(new Date(Date.parse(iso) + 3_600_000).toISOString())}`;
