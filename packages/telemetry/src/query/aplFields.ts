export const quoteAplString = (value: string): string =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** Axiom's dataset schema can lack even required Report fields until a Report arrives. */
export const aplColumn = (field: string, fallback = '""'): string =>
  `column_ifexists(${quoteAplString(field)}, ${fallback})`;

export const hourlyReports = `| where ${aplColumn("kind")} == "hourly"`;

// Ingest uses the Report's hour as Axiom's built-in _time.
export const reportDay = 'format_datetime(_time, "yyyy-MM-dd")';

/** Expand a guaranteed local column, skipping both missing arrays and null cells. */
export const expandAplArray = (field: string, alias: string): string =>
  `| extend ${alias} = ${aplColumn(field, "dynamic([])")}\n| where array_length(${alias}) > 0\n| mv-expand ${alias}`;

export const expandUsage = expandAplArray("usage", "usageEntry");

export const expandErrors = expandAplArray("errors", "errorEntry");

// Axiom flattens ingested objects; objects inside an expanded array stay dynamic.
export const reportHistogram = (name: string): string =>
  `| extend ${name}Counts = ${aplColumn(`histograms.${name}.counts`, "dynamic([])")}`;
