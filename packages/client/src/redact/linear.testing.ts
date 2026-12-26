import { expect } from "bun:test";

export interface RedactLinearCase {
  readonly label: string;
  readonly make: (size: number) => string;
  readonly nightlySize: number;
  readonly guardSize: number;
}

const repeated =
  (unit: string) =>
  (size: number): string =>
    unit.repeat(Math.ceil(size / unit.length));

const NIGHTLY_SIZE = 512 * 1024;

const GUARD_SIZE = 1024 * 1024;

const linearCase = (
  label: string,
  make: (size: number) => string,
  nightlySize = NIGHTLY_SIZE,
  guardSize = GUARD_SIZE
): RedactLinearCase => ({ label, make, nightlySize, guardSize });

// V-241 / ENG-1443: inputs that previously rescanned the rest of the text per match.
export const REDACT_LINEAR_CASES: ReadonlyArray<RedactLinearCase> = [
  linearCase("attached -u words without a colon", repeated(",-ua")),
  linearCase("escaped quotes after a sensitive key", (n) => `password=\\"${repeated('\\\\"')(n)}`),
  linearCase("marker-prefixed values", repeated("password=[redacted].")),
  linearCase("marker-prefixed values on separate lines", repeated("password=[redacted].\n")),
  linearCase("unclosed objects under sensitive keys", repeated('"secret":{\n')),
  linearCase("unclosed arrays under sensitive keys", repeated("password: [")),
  linearCase("name/value pairs without a value", repeated('{"name":"password",')),
  linearCase("sensitive call forms", repeated('setPassword("')),
  linearCase("percent-encoded pairs", repeated("token%3D")),
  linearCase("tuple heads", repeated('["password",')),
  linearCase("-p after -u", (n) => `mysql -u root ${repeated("-p ")(n)}`),
  linearCase("URLs glued by escaped newlines", repeated("https://h/\\n")),
  linearCase("lists of URLs", repeated(",a://u:p")),
  linearCase("quotes in a URL password", (n) => `"a://b:${repeated("c'")(n)}`),
  linearCase("URLs with quoted passwords", repeated("a://b:c'@d'")),
  linearCase("URL path segments", (n) => `https://h/${repeated("eyJ.a/")(n)}`),
  linearCase("capitalised key words", repeated("Secret Access ")),
  // Each input below restarted a scan to the end of the line per match before ENG-1443.
  linearCase("a long non-key", (n) => `token${"a".repeat(n)}: `),
  linearCase("an unterminated quoted value", (n) => `password='${"a".repeat(n)}`),
  linearCase("a run of question marks in a URL", (n) => `https://x/?${"?".repeat(n)}`),
  linearCase("repeated partial JWTs", (n) => "eyJ-".repeat(n / 4)),
  linearCase("quoted Authorization headers", repeated('"Authorization: x ')),
  linearCase("unclosed sensitive XML tags", repeated("<password>")),
  linearCase("escaped JSON keys", repeated('\\"password\\":\\"a\\" ')),
  linearCase("empty YAML values", repeated("password:\n")),
  linearCase("unterminated PEM blocks", repeated("-----BEGIN PRIVATE KEY-----\n")),
  linearCase("scheme-relative userinfo", repeated("//a:")),
  linearCase("URL matrix parameters", (n) => `https://x/${repeated(";a")(n)}`),
  // Past ~128 KiB of these, tokenPattern drops out of the regex JIT: linear, but 10x slower per char.
  linearCase("a run of unicode escapes", repeated("\\u0070"), 128 * 1024, 128 * 1024),
  // V-255 / V-313 (ENG-1495): each backslash or blank of a run rescanned the rest of the run.
  linearCase("a run of backslashes", repeated("\\")),
  linearCase("backslashes between words", (n) => `x ${"\\".repeat(n)} y`),
  linearCase("quotes left open in backticks", repeated("`a 'token: x` ")),
  linearCase("escaped backticks in backticks", (n) => `\`token=${"\\\\\\`".repeat(n / 4)}`),
  linearCase("backslashes in backticks", (n) => `\`token=${"\\".repeat(n)}\``),
  linearCase("backslashes after a URL", (n) => `https://x/${"\\".repeat(n)}`),
  linearCase("blanks after an unquoted value", (n) => `password=x${" ".repeat(n)}y`),
  linearCase("tabs after a colon value", (n) => `note: password: x${"\t".repeat(n)}y`),
  linearCase("backslashes in a value", (n) => `password=${"\\".repeat(n)}z`),
  linearCase("blanks after a comma in a value", (n) => `password=x,${" ".repeat(n)}y`),
  // ENG-1516: one repeated character or word, which overflowed the regex stack past ~180 KiB.
  linearCase("one repeated letter", repeated("a")),
  linearCase("one dotted word", repeated("a.")),
  linearCase("one hyphenated word", repeated("a-")),
  linearCase("one long URL query value", (n) => `https://x/?a=${"b".repeat(n)}`),
  linearCase("encoded quotes under a key", repeated("password=&quot;a&quot; ")),
  linearCase("elements with attributes", repeated('<a b="c">')),
  // ENG-1769: the attribute scanner reads a tag to its real end.
  linearCase("tags that never close", repeated("<a b=c ")),
  linearCase("quoted values that never close", repeated('<a b="')),
  linearCase("tags inside quoted values", repeated(`<a b="<a c='`)),
  linearCase("tags reopened in both quotes", repeated(`<a x='<a y="' z='" w' `)),
  linearCase("closing tags inside quoted values", repeated(`<a b=">" c='</a' `)),
  linearCase(
    "tags before one far quote",
    (n) => `${repeated("<a b='")(n / 2)}"${"x".repeat(n / 2)}`
  ),
  linearCase("one long quoted value", (n) => `<a b="${"c ".repeat(n / 2)}" password="x">`),
  linearCase("one long run of attributes", (n) => `<a ${repeated('password="x" ')(n)}>`),
  linearCase("values that name a secret", repeated('<a type="password" value="x">')),
  linearCase("escaped quotes in attributes", repeated('<a b=\\"c\\" password=\\"d')),
  linearCase("config set with flags only", repeated("config set --a ")),
  linearCase("character entities", repeated("&#119;")),
  linearCase("hex escapes", repeated("\\x70")),
  linearCase("words between character entities", repeated("a&#119;")),
  linearCase("quote entities", repeated("&#34;a&#x22;")),
  linearCase("percent layers", repeated("%25")),
  linearCase("percent layers in a query", (n) => `https://x/?a=${repeated("%25")(n)}`),
  linearCase("open braces in a query", (n) => `https://x/?a=${repeated("{,")(n)}`),
  // ENG-1643: the shapes of round5.prop.test.ts.
  linearCase("encoded ampersands in a URL", (n) => `https://x/?${repeated("a=1&amp;")(n)}`),
  linearCase("escaped ampersands in a URL", (n) => `https://x/?${repeated("a=1\\\\u0026")(n)}`),
  linearCase("pairs in a URL path", (n) => `https://x/${repeated("token=a1/")(n)}`),
  linearCase("nested schemes in a query", (n) => `https://x/?a=${repeated("https://b:c")(n)}`),
  linearCase(
    "long padded Sentry token payload",
    (n) => `sntrys_${"Zx90".repeat(Math.ceil(n / 4))}==_${"a".repeat(42)}+`
  ),
  linearCase("unclosed Sentry token payload", (n) => `sntrys_${"a1B2".repeat(Math.ceil(n / 4))}=`),
  linearCase("Tailscale prefix runs before an underscore", (n) => `${repeated("tskey-")(n)}_`),
  linearCase("JWT headers", repeated("eyJhbGciOiJIUzI1NiJ9-")),
  linearCase("bare sk- prefixes", repeated("sk-a-")),
  linearCase(
    "bare vendor prefix near-misses",
    repeated("r8_rewrite ops_eyJ ntn_note cfut_x 1//0no ")
  ),
  linearCase("long service account token", (n) => `ops_eyJ${"a1B2".repeat(Math.ceil(n / 4))}`),
  linearCase("long Fly token tail", (n) => `FlyV1 fm2_${"a1B2+/".repeat(Math.ceil(n / 6))}==`),
  linearCase("overlong Google refresh token shapes", repeated(`1//0${"a-".repeat(270)} `)),
  linearCase("logins after a command", repeated("ssh bob:x@h ")),
  linearCase("Oracle commands without a login", repeated("sqlplus -s ")),
  // V-557: a flag spelled like the tool was a new start.
  linearCase("Oracle tools as their own flags", repeated("rman -rman ")),
  linearCase("Oracle flags without a login", (n) => `rman${repeated(" -rman")(n)}`),
  linearCase("values before other fields", repeated('{"value":1,"b":"c",')),
  linearCase("unquoted values before a comma", repeated('"value":a,b ')),
  linearCase("names before an unclosed bracket", repeated('"name":"password","x":{')),
  linearCase("YAML names without a value", repeated("- name: token\n  b: c\n")),
  linearCase("short password flags", repeated("unzip -P x ")),
  linearCase("password flags after escaped quotes", repeated('zip "a\\"b" c\\\'d -P x ')),
  linearCase("password flags after a literal backslash", repeated('zip "a;b" "c\\" -P x ')),
  linearCase("password flags after an open quote", repeated("zip a\"b 'c' -P x ")),
  linearCase("header names without a value", repeated("- name: X-Api-Key\n  b: c\n")),
  linearCase("escaped elements that never close", repeated("&lt;password ")),
  linearCase("escaped elements without content", repeated("&lt;password&gt;")),
  linearCase("escaped elements", repeated("&lt;password a=&quot;b&quot;&gt;c&lt;/password&gt;")),
  linearCase("unicode-escaped elements", repeated("\\u003cpassword\\u003ea")),
  linearCase("metas without a closer", repeated('<meta name="token" content="a">')),
  linearCase("elements with a data attribute", repeated('<password data="a">')),
  linearCase("escaped tags in an open quote", repeated("&lt;b name=&quot;&lt;")),
  linearCase("vendor tokens with encoded tails", repeated("https://x.test/#sk-proj-a%2D")),
  linearCase("escaped tags with a name", repeated("&lt;b name=&quot;password&quot; ")),
  linearCase("escaped tags without a close", repeated("&lt;b name ")),
  linearCase("escaped tags", repeated("&lt;b&gt;")),
  linearCase("multiply escaped ampersands", repeated("&amp;amp;amp;")),
  linearCase("cut elements", repeated('<password value="a" ')),
  linearCase("password lines", repeated("password a1b2c3 x\n")),
  linearCase(
    "spaced credential labels in prose",
    repeated("token expired secret santa passwd\tchanged ")
  ),
  linearCase(
    "long blanks after a spaced credential label",
    (n) => `auth_token${"\t".repeat(n)}expired`
  ),
  linearCase("ambiguous labels before keys", repeated('token "DbPassword2024Prod" &#58; demo\n')),
  linearCase(
    "long blanks between an opaque candidate and its separator",
    (n) => `pin: DbPassword2024Prod${" ".repeat(n)}:= demo`
  ),
  linearCase(
    "oversized words after ambiguous labels",
    repeated(`token ${"Zx9".repeat(120)}.json `)
  ),
  linearCase(
    "contextual password flags",
    repeated("mosquitto_pub -P x; openssl enc -k x; make -k x; ")
  ),
  linearCase("segmented bearer words", repeated("bearer a-b.c-")),
  linearCase("bare URL fragments", repeated("https://x.test/#sk-a#sk-")),
  linearCase("credential calls that never close", repeated('setCookie("a", ')),
  linearCase("cookie flags without cookies", repeated("curl -b x ")),
  linearCase("query keys", repeated("code=a&x=")),
  linearCase("SecureString without a value", repeated("ConvertTo-SecureString ")),
  linearCase("login calls", repeated("login(a, 'b', ")),
  linearCase("login calls that never close", repeated("login(a, '")),
  linearCase("INSERT heads", repeated("INTO a(password)VALUES(\n")),
  linearCase("INSERT rows", (n) => `INTO a(b,password) VALUES ${repeated("('x','y'),")(n)}`),
  linearCase(
    "INSERT heads inside a row",
    (n) => `INTO a(password) VALUES ${repeated("('INTO a(password)VALUES(1)'),")(n)}`
  ),
  linearCase("unclosed column lists", repeated("INTO a(b,")),
  linearCase("dollar quotes that never close", (n) =>
    Array.from({ length: Math.ceil(n / 24) }, (_, i) => `PASSWORD $a${i}$\n`).join("")
  ),
  linearCase("IDENTIFIED WITH a plugin", repeated("IDENTIFIED WITH a ")),
  linearCase("YAML blocks between fields", repeated("- name: token\n  x: |\n    y\n")),
  linearCase("triple quotes", repeated('password="""\\n')),
  linearCase("mixed triple quotes", repeated(`password="""a password='''b `)),
  linearCase("quoted keys above a value", repeated('"password":\n"a"\n')),
  linearCase("multipart names", repeated('form-data; name="password"\n')),
  linearCase("multipart parts", repeated('form-data; name="password"\n\na\n--b\n')),
  linearCase("PuTTY line counts", repeated("Private-Lines: 99999\n")),
  linearCase(
    "private keys with a foreign END",
    repeated("-----BEGIN PRIVATE KEY-----\n-----END-----\n")
  ),
  linearCase("harmless literals", repeated("token: null, pass=3 ")),
  linearCase("comparisons", repeated("password === a ")),
  linearCase("key file paths", (n) => `ssl_key=${repeated("/a")(n)}`),
  linearCase("many key file paths", repeated("ssl_key=/a/b ")),
  // ENG-1806: the rules of round8.prop.test.ts.
  linearCase(
    "mixed vendor bodies before a file name",
    (n) => `${repeated("EAAa1B-expo_a1B-")(n)}.x`
  ),
  linearCase("vendor prefixes in the middle of a word", repeated("a8Q~APA91bAKIAsl.hvs.gsk_")),
  linearCase("key ids glued to words", repeated("idAKIAIOSFODNN7EXAMPLE")),
  linearCase("padded tokens without an end", repeated("ATATT3a1B2-")),
  linearCase("htpasswd without a password", repeated("htpasswd -b f ")),
  linearCase("htpasswd redirections", (n) => `htpasswd -b${repeated(" 2>&1 >f")(n)}`),
  linearCase("htpasswd open redirections", repeated("htpasswd -b >")),
  linearCase(
    "URLs with empty parameters",
    repeated("htpasswd -b f u https://b:p;q@h/?token=&sig= ")
  ),
  linearCase("rclone settings", (n) => `rclone config create r s3 ${repeated("pass x ")(n)}`),
  linearCase("rclone commands", repeated("rclone config create r pass ")),
  linearCase("guessed words before a URL", repeated("rclone config create r s pass a://b:c@d ")),
  linearCase("Redis AUTH lines", repeated("AUTH a b1b1b1 c\n")),
  linearCase("Redis AUTH words", repeated("AUTH a1b2c3 ")),
  linearCase("spaced labels with connectors", repeated("password is: token -> secret (")),
  linearCase("two-word labels", repeated("access key [None] ")),
  linearCase("blank lines after a key", (n) => `token =${repeated("\n")(n)}`),
  linearCase("labels on their own lines", repeated("token\n")),
  linearCase("logins without a scheme", repeated("bob:hunter2@")),
  linearCase("long words before an address", repeated(`bob:${"a1".repeat(120)} `)),
  linearCase("database URLs with a slash", repeated("postgres://b:1/a,")),
  linearCase("a database URL with many at signs", (n) => `postgres://b:1/${"@".repeat(n)}`),
  linearCase("database URLs with several at signs", repeated("postgres://b:1/a@@b@,")),
  linearCase("seed keys", repeated("seed=a1B2c3D4e5F6g=")),
  linearCase("blanks after a field's value", (n) => `"value":1${" ".repeat(n)}`),
  // ENG-1835: the rules of round9.prop.test.ts.
  linearCase("encoded pairs in one path segment", (n) => `https://x/${repeated("a%3D")(n)}`),
  linearCase("encoded credentials in a path", (n) => `https://x/${repeated("token%253Da1/")(n)}`),
  linearCase("keys without a value in a path", (n) => `https://x/${repeated("token=:")(n)}`),
  linearCase("percent layers in a path", (n) => `https://x/${repeated("%25")(n)}`),
  linearCase("quoted Oracle logins", repeated("sqlplus 'a/b c@d' ")),
  linearCase("quoted Oracle logins that never close", repeated("sqlplus 'a/b sqlplus \"a/b ")),
  linearCase("escaped Oracle quotes that never close", repeated('sqlplus \\"a/ rman \\\\\\"a/ ')),
  linearCase("Oracle logins before many at signs", (n) => `sqlplus 'a/${"@ ".repeat(n / 2)}`),
  linearCase("digits before an address", repeated("bob:123456@10.0.0.")),
  linearCase("long digits before a host", repeated(`bob:${"1".repeat(250)}@`)),
  linearCase("logins before an IPv6 host", repeated("bob:x@[::1]:1 ")),
  linearCase("logins before a bracket that never closes", repeated("bob:x@[::1")),
  linearCase("logins after a command before an open bracket", repeated("ssh bob:x@[fe80::1%a ")),
  linearCase("one long open bracket after a login", (n) => `ssh bob:x@[${repeated("a:")(n)}`),
  linearCase("names before a word that may be random", repeated("access_token a1b2c3d4e5f6 ")),
  linearCase("names before a random word", repeated("access_token Zx9Qk7Lm2Vp4 ")),
  linearCase("long names before a blank", repeated(`${"a_".repeat(64)} `)),
  linearCase("blanks after a name", (n) => `access_token${" ".repeat(n)}a1`),
  linearCase("long words after a name", repeated(`access_token ${"a-".repeat(127)}\n`)),
  // ENG-1845: the rules of round10.prop.test.ts.
  linearCase("quoted values after a URL", repeated("https://h/?token='a' ")),
  linearCase("quoted URL values that never close", repeated("https://h/?token='a")),
  linearCase("quoted values in one URL", (n) => `https://h/?${repeated("token='a'&")(n)}`),
  linearCase(
    "pairs of a URL before a quote",
    (n) => `https://h/?${repeated("token=a&")(n)}token='a'`
  ),
  linearCase("database logins in a path", (n) => `https://h/${repeated("postgres://b:1/")(n)}`),
  linearCase("logins in a path", (n) => `https://h/${repeated("://b:c/")(n)}`),
  linearCase("nested logins without an at sign", (n) => `https://x/?a=${repeated("://b")(n)}`),
  linearCase("nested database logins", (n) => `https://x/?a=${repeated("imaps://b:1/")(n)}`),
  linearCase("encoded logins in a path", (n) => `https://x/${repeated("a%3A%2F%2Fb")(n)}`),
  linearCase("JSON names in a query", (n) => `https://x/?a=${repeated("{%22name%22:%22b%22,")(n)}`),
  linearCase("escaped JSON keys in a query", (n) => `https://x/?a={${repeated("%5Cu0070")(n)}`),
  linearCase("backslashes in a query's JSON", (n) => `https://x/?a={${repeated("%5C")(n)}`),
  linearCase("quoted values with a URL in them", repeated(`https://h/?a='https://h/?b="c" `)),
  linearCase("commas before encoded pairs", (n) => `https://x/${repeated(",a%3Db")(n)}`),
  linearCase("schemes without slashes", repeated("ssh:redis:")),
  linearCase("passwords with colons", (n) => `connect bob:${repeated("a:")(n)}`),
  linearCase("passwords with at signs", (n) => `connect bob:${repeated("a@")(n)}`),
  linearCase("logins with several at signs", repeated("ssh bob:a:b@c@d ")),
  linearCase("Oracle options", (n) => `expdp ${repeated("a=b ")(n)}`),
  linearCase("Oracle tools with an option", repeated("expdp a=b ")),
  linearCase("Oracle tools with a login", repeated("sqlplus -R 3 a/b@c ")),
  linearCase("Oracle flags with a value", (n) => `sqlplus ${repeated("-R 3 ")(n)}`),
  linearCase("CONNECT logins", repeated("connect a/b@c ")),
  linearCase("CONNECT without a service", repeated("connect a/b")),
  linearCase("quoted CONNECT passwords", repeated('connect a/"b ')),
  linearCase("EZCONNECT logins", repeated("a/b@//c ")),
  linearCase("path segments", repeated("a/")),
  linearCase("path segments before an at sign", (n) => `${repeated("a/")(n)}@//b`),
  linearCase("quoted PINs", repeated('pin="1234" ')),
  linearCase("Tailscale keys before a slash", repeated("tskey-auth-a1b2c3d4e5f6a1b2/")),
  linearCase("quoted values in a query", (n) => `https://h/?${repeated("a='b'&")(n)}`),
  linearCase("quoted values in a path", (n) => `https://h/${repeated("U(a='b')/")(n)}`),
  linearCase("quoted values in many URLs", repeated("https://h/?a='b'&c=d ")),
  linearCase("a quoted value left open in many URLs", repeated("https://h/?a='b&")),
  linearCase("quoted URLs in a query", (n) => `https://h/?${repeated("a='https://b:c@h/'&")(n)}`),
  linearCase("URLs inside a path", repeated("https://b:c@h/")),
  linearCase(
    "encoded URLs inside a path",
    (n) => `https://h/${repeated("https%3A%2F%2Fb%3Ac%40h/")(n)}`
  ),
  linearCase("at signs in a nested login", (n) => `https://h/?a=https://b:${repeated("c@")(n)}`),
  linearCase("logins with marks", repeated("bob:1@:!")),
  linearCase("logins of digits and marks", (n) => `bob:${repeated("1:2@")(n)}`),
  linearCase("logins before a path", repeated("bob:a1b2c3@h:/")),
  linearCase("quoted Oracle logins", repeated('connect "a/b c@d ')),
  linearCase("Oracle targets", repeated("target=a/b@c ")),
  linearCase("at signs in an Oracle password", (n) => `sqlplus a/${repeated("b@")(n)}`),
  linearCase("Oracle descriptors", repeated("a/b@(DESCRIPTION=(")),
  linearCase("Oracle logins at an IPv6 address", repeated("a/b@[::1")),
  linearCase("random words on the next line", repeated('client secret\n["Ab1')),
  linearCase("escaped quotes after a name", repeated('client_secret \\\\\\"')),
  linearCase("spaced key names", repeated("api key: ")),
  linearCase("Redis prompts", repeated("redis-cli AUTH ")),
  linearCase("padded tokens in a query", (n) => `https://h/?${"Ab1".repeat(n / 3)}==`),
];

/** The cases that hold a URL: `redactUrls` reads one by rules of its own. */
export const URL_LINEAR_CASES: ReadonlyArray<RedactLinearCase> = REDACT_LINEAR_CASES.filter(
  ({ make }) => make(64).includes("://")
);

const shellUnits: ReadonlyArray<string> = [
  '"secret":{\n',
  "<password: ` ",
  "`@hhttps://x:",
  "`TOKEN=https://x:;|",
  "ls --password }<",
  "password: TOKEN=\nE\n<<E\n",
  'sh -c "?token=\\}',
  '`sh -c "\\&&-u b:',
  "TOKEN=a|ls|",
  "TOKEN=a;ls -l;",
  "TOKEN=a(",
  "TOKEN=`ls",
  "TOKEN=(a $(ls) ",
  "TOKEN= ls && ",
  "PASSWORD=$(ls)",
  'PASSWORD="$(ls ',
  'PASSWORD="$(ls)" ',
  "<<E TOKEN=$(ls) ",
  "curl --password a>b ",
  "mysql -pa;",
  "https://x:$(ls)@h,",
  'sh -c "TOKEN=a;ls -l ',
  "cat <<E\nTOKEN=$(ls)\nE\n",
  "it's TOKEN=a;ls -l \n",
  "('$(ls)','a'),",
  '\'"PASSWORD="<',
  "node -e 'TOKEN=a;b' ",
  "TOKEN=$(echo a ",
  "TOKEN=$(echo a <<<b) ",
  "TOKEN=$(cat <<E\na\nE\n) ",
  "-----BEGIN PRIVATE KEY-----\n",
  "ls;-----BEGIN PRIVATE KEY----- AAAAAAAAAAAAAAAAAAAAAAAA\nA ",
  "KEY=-----BEGIN PRIVATE KEY-----;ls\n",
];

// Each value of a command ended a scan of the whole line, or of every substitution in its word (V-547).
export const SHELL_LINEAR_CASES: ReadonlyArray<RedactLinearCase> = shellUnits.map((unit) =>
  linearCase(`shell ${JSON.stringify(unit)}`, repeated(unit), NIGHTLY_SIZE, NIGHTLY_SIZE)
);

/** Under this a run is timer and GC noise; any quadratic shape takes seconds at these sizes. */
const FLOOR_MS = 200;

/** Linear work grows 4× from a quarter of the size to all of it, quadratic 16×; this splits them. */
const MAX_GROWTH = 8;

/** The median time of three runs, each on a freshly built text, so no run reuses another's string. */
const medianMs = (make: (size: number) => string, size: number, run: (text: string) => void) => {
  const times = [0, 1, 2].map(() => {
    const text = make(size);
    const started = performance.now();
    run(text);

    return performance.now() - started;
  });

  return times.sort((a, b) => a - b)[1]!;
};

/**
 * Fails when `run` grows faster than linearly from `size / 4` to `size`. A ratio, not a budget, so a
 * slow or loaded runner slows both sizes alike (ENG-1443).
 */
export const expectLinear = (
  make: (size: number) => string,
  run: (text: string) => void,
  size = NIGHTLY_SIZE
) => {
  run(make(size / 4));

  const measure = () => {
    const quarter = medianMs(make, size / 4, run);
    const full = medianMs(make, size, run);

    return { full, limit: Math.max(MAX_GROWTH * quarter, FLOOR_MS), quarter };
  };

  // A load spike rarely lands twice; a quadratic fails both.
  const first = measure();
  const { full, limit, quarter } = first.full < first.limit ? first : measure();
  const growth = `${quarter.toFixed(0)} ms at ${size / 4} chars, ${full.toFixed(0)} ms at ${size}`;

  expect(full, growth).toBeLessThan(limit);
};
