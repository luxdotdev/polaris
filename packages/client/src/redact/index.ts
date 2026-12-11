/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
import { flag, flagCredential, netUse, netUseCredential } from "./commands.ts";
import {
  bearer,
  bearerCredential,
  call,
  callCredential,
  sql,
  sqlCredential,
  tuple,
  tupleCredential,
  userinfo,
  userinfoCredential,
  xml,
  xmlCredential,
} from "./forms.ts";
import { sensitive, vendorToken } from "./keys.ts";
import { key, pairCredential, separatorOf } from "./pairs.ts";
import { forgetLine, marker, pemEnd, type Range } from "./scan.ts";
import { scrubUrl, urlToken } from "./urls.ts";

export { sensitive } from "./keys.ts";

export { redactUrls } from "./urls.ts";

const pem = /-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

const tokenPattern = new RegExp(
  [
    `(?<pem>${pem.source})`,
    `(?<url>${urlToken.source})`,
    `(?<userinfo>${userinfo.source})`,
    `(?<netuse>${netUse.source})`,
    `(?<flag>${flag.source})`,
    xml.source,
    `(?<tuple>${tuple.source})`,
    key.source,
    call.source,
    `(?<sql>${sql.source})`,
    `(?<bearer>${bearer.source})`,
    `(?<vendor>${vendorToken.source})`,
  ].join("|"),
  "gi"
);

type Groups = Readonly<Record<string, string | undefined>>;

const formRange = (text: string, match: RegExpExecArray, groups: Groups, offset: number) => {
  if (groups.xml !== undefined) return xmlCredential(text, groups.xml, offset);

  if (groups.tlabel !== undefined) return tupleCredential(text, groups.tlabel, match.index, offset);

  if (groups.call !== undefined) return callCredential(text, groups.call, offset);

  if (groups.vendor !== undefined && vendorToken.test(match[0]))
    return { start: match.index, end: offset };

  if (groups.bearer !== undefined) return bearerCredential(text, match, offset);

  if (groups.sql !== undefined) return sqlCredential(text, match, offset);
};

const secretRange = (text: string, match: RegExpExecArray, tokens: RegExp): Range | undefined => {
  const groups: Groups = match.groups ?? {};
  const offset = tokens.lastIndex;

  if (groups.pem !== undefined) return { start: match.index, end: pemEnd(text, offset) };

  if (groups.userinfo !== undefined) {
    const label = match[0].slice(0, -1);

    if (!sensitive(label)) return userinfoCredential(text, match, offset);

    return pairCredential({ text, label, before: match.index, offset, separator: ":" });
  }

  if (groups.netuse !== undefined) return netUseCredential(text, offset);

  if (groups.flag !== undefined) return flagCredential(text, groups.flag, match.index, tokens);

  if (groups.label !== undefined) {
    const separator = separatorOf(groups.sep);

    return pairCredential({ text, label: groups.label, before: match.index, offset, separator });
  }

  return formRange(text, match, groups, offset);
};

/** Replace every credential in free text with the marker, keeping the text around it. */
export const redactText = (text: string): string => {
  try {
    return redactTokens(text);
  } finally {
    forgetLine();
  }
};

const redactTokens = (text: string): string => {
  const tokens = tokenPattern;
  tokens.lastIndex = 0;
  let match = tokens.exec(text);

  if (match === null) return text;

  const chunks: string[] = [];
  let copied = 0;

  for (; match; match = tokens.exec(text)) {
    const url = match.groups?.url;

    if (url !== undefined) {
      const safeUrl = scrubUrl(url);

      if (url === safeUrl) continue;
      chunks.push(text.slice(copied, match.index), safeUrl);
      copied = tokens.lastIndex;
      continue;
    }

    const range = secretRange(text, match, tokens);

    if (range === undefined || range.start < copied) continue;

    chunks.push(
      text.slice(copied, range.start),
      range.keep === true ? text.slice(range.start, range.end) : marker
    );
    copied = range.end;
    tokens.lastIndex = Math.max(tokens.lastIndex, copied);
  }

  return copied === 0 ? text : chunks.join("") + text.slice(copied);
};
