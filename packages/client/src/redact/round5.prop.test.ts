import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, redactUrls, sensitive } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0005n };

const filler = gen.constantFrom("", "ok ", "\n", "(", " x=1 ", "see https://example.com/a ");

// Built in parts so secret scanners don't flag these placeholder fixtures.
const joined = (...parts: ReadonlyArray<string>): string => parts.join("");

const vendorTokens = [
  "xapp-1-A0-123-hunter2",
  joined("whsec", "_hunter2AbCdEfGhIjKlMnOp"),
  joined("SG", ".hunter2AbCdEfGhIjKlMn.", "a1B2".repeat(10)),
  "ya29.hunter2_AbCdEfGhIjKl",
  joined("dop", "_v1_", "a1".repeat(32)),
  joined("pypi", "-AgEIcHlwaS5vcmcCJDU2"),
  joined("lin", "_api_hunter2AbCdEfGhIjKlMnOpQr"),
  joined("AGE-SECRET-KEY", "-1", "QPZRY9X8GF".repeat(6)),
  joined("SK", "0123456789abcdef".repeat(2)),
  joined("vercel", "_blob_rw_hunter2_AbCdEfGhIjKl"),
  joined("sk", "-live-1234567890"),
  joined("sk", "-abcdefghij1234567890"),
  joined("eyJ", "a".repeat(3000), ".eyJzdWIiOiIxIn0.abcDEF123"),
];

// ENG-1643, the older records still open: input, expected output.
const proofs: ReadonlyArray<readonly [string, string, string]> = [
  [
    "V-253",
    '{"url":"https://x/cb?state=1&amp;code=hunter2"}',
    '{"url":"https://x/cb?state=1&amp;code=[redacted]"}',
  ],
  [
    "V-253",
    '{"url":"https://x/cb?a=1&amp;key=hunter2&amp;b=2"}',
    '{"url":"https://x/cb?a=1&amp;key=[redacted]&amp;b=2"}',
  ],
  [
    "V-253",
    '{"url":"https://x/cb?state=1\\\\u0026code=hunter2"}',
    '{"url":"https://x/cb?state=1\\\\u0026code=[redacted]"}',
  ],
  ["V-253", "https://x/cb?a=1&#38;code=hunter2", "https://x/cb?a=1&#38;code=[redacted]"],
  ["V-253", "https://x/cb?a=1&amp;code&#61;hunter2", "https://x/cb?a=1&amp;code&#61;[redacted]"],
  [
    "V-253",
    "{&quot;url&quot;:&quot;https://x/a&quot;,&quot;password&quot;:&quot;hunter2&quot;}",
    "{&quot;url&quot;:&quot;https://x/a&quot;,&quot;password&quot;:[redacted]}",
  ],
  ["V-259", "https://h/reset/token=hunter2/x", "https://h/reset/token=[redacted]/x"],
  ["V-259", "https://x/(password=hunter2)", "https://x/(password=[redacted])"],
  ["V-259", "https://h/a:password=hunter2", "https://h/a:password=[redacted]"],
  ["V-259", "https://x/?next=https://bob:hunter2@host/", "https://x/?next=[redacted]"],
  [
    "V-259",
    "https://x/?next=https%3A%2F%2Fbob%3Ahunter2%40host%2F&b=2",
    "https://x/?next=[redacted]&b=2",
  ],
  ["V-259", "https://bob:123456/hunter2@host/", "https://[redacted]@host/"],
  ...vendorTokens.map((token) => ["V-261", `using ${token} now`, "using [redacted] now"] as const),
  ["V-261", "x_eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123", "x_[redacted]"],
  ["V-260", "ssh bob:hunter2@host", "ssh bob:[redacted]@host"],
  ["V-260", "ssh -p 22 user:hunter2@host ls", "ssh -p 22 user:[redacted]@host ls"],
  ["V-260", "ssh user:hunter2@host ls", "ssh user:[redacted]@host ls"],
  ["V-260", "connect bob:hunter2@db.internal failed", "connect bob:[redacted]@db.internal failed"],
  ["V-260", "scp 'bob:hunter2@host:/f' .", "scp 'bob:[redacted]@host:/f' ."],
  ["V-260", "mailto:bob:hunter2@host", "mailto:bob:[redacted]@host"],
  [
    "V-260",
    "jdbc:oracle:thin:scott/hunter2@//h:1521/x",
    "jdbc:oracle:thin:scott/[redacted]@//h:1521/x",
  ],
  ["V-260", "sqlplus -S scott/hunter2@db @run.sql", "sqlplus -S scott/[redacted]@db @run.sql"],
  ["V-260", 'sqlplus scott/"hun@ter2"@db', "sqlplus scott/[redacted]@db"],
  ["V-260", "sqlplus scott/hunter2", "sqlplus scott/[redacted]"],
  [
    "V-256",
    '{"value":"hunter2","name":"DB_PASSWORD"}',
    '{"value":[redacted],"name":"DB_PASSWORD"}',
  ],
  [
    "V-256",
    '{"name":"DB_PASSWORD","description":"x","value":"hunter2"}',
    '{"name":"DB_PASSWORD","description":"x","value":[redacted]}',
  ],
  [
    "V-256",
    '{"name":"DB_PASSWORD","tags":["a"],"on":true,"value":"hunter2","n":1}',
    '{"name":"DB_PASSWORD","tags":["a"],"on":true,"value":[redacted],"n":1}',
  ],
  [
    "V-256",
    '{"name":"DB_PASSWORD","token":"hunter2","url":"https://x/?sig=hunter2","value":"hunter2"}',
    '{"name":"DB_PASSWORD","token":[redacted],"url":"https://x/?sig=[redacted]","value":[redacted]}',
  ],
  ["V-256", '{"key":"password","val":"hunter2"}', '{"key":"password","val":[redacted]}'],
  ["V-256", '{"k":"password","v":"hunter2"}', '{"k":"password","v":[redacted]}'],
  [
    "V-256",
    '{\\"value\\":\\"hunter2\\",\\"name\\":\\"DB_PASSWORD\\"}',
    '{\\"value\\":[redacted],\\"name\\":\\"DB_PASSWORD\\"}',
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  description: the db, main\n  value: hunter2\n- value: y",
    "- name: DB_PASSWORD\n  description: the db, main\n  value: [redacted]\n- value: y",
  ],
  [
    "V-256",
    "- value: hunter2\n  name: DB_PASSWORD\n- value: y",
    "- value: [redacted]\n  name: DB_PASSWORD\n- value: y",
  ],
  ["V-258", "sqlcmd -S srv -U sa -P hunter2", "sqlcmd -S srv -U sa -P [redacted]"],
  ["V-258", "unzip -P hunter2 f.zip", "unzip -P [redacted] f.zip"],
  ["V-258", "sshpass -phunter2 ssh h", "sshpass -p[redacted] ssh h"],
  ["V-258", "7z a -phunter2 x.7z", "7z a -p[redacted] x.7z"],
  ["V-258", "java -Dpass=hunter2 -jar x", "java -Dpass=[redacted] -jar x"],
  ["V-258", "java -Dauth=hunter2 Main arg", "java -Dauth=[redacted] Main arg"],
  [
    "V-258",
    "keytool -importkeystore -srcstorepass hunter2 -deststorepass hunter2",
    "keytool -importkeystore -srcstorepass [redacted] -deststorepass [redacted]",
  ],
  [
    "V-258",
    "openssl rsa -passin pass:hunter2 -in k.pem",
    "openssl rsa -passin [redacted] -in k.pem",
  ],
  ["V-258", "http -a bob:hunter2 x.test", "http -a bob:[redacted] x.test"],
  ["V-258", "curl -b 'a=1; b=hunter2' x.test", "curl -b [redacted] x.test"],
  [
    "V-258",
    'ConvertTo-SecureString "hunter2" -AsPlainText -Force',
    "ConvertTo-SecureString [redacted] -AsPlainText -Force",
  ],
  [
    "V-258",
    "ConvertTo-SecureString -String hunter2 -AsPlainText",
    "ConvertTo-SecureString -String [redacted] -AsPlainText",
  ],
  ["V-258", "X-Session-Id: hunter2", "X-Session-Id: [redacted]"],
  [
    "V-258",
    "grant_type=authorization_code&code=hunter2&redirect_uri=x",
    "grant_type=authorization_code&code=[redacted]&redirect_uri=x",
  ],
  ["V-258", "code=hunter2&state=1&key=hunter2", "code=[redacted]&state=1&key=[redacted]"],
  ["V-258", "GET /cb?code=hunter2&state=1", "GET /cb?code=[redacted]&state=1"],
  ["V-253", "https://x/cb?state=1&#code=hunter2", "https://x/cb?state=1&#code=[redacted]"],
  [
    "V-260",
    "expdp userid=scott/hunter2@db dumpfile=x",
    "expdp userid=scott/[redacted]@db dumpfile=x",
  ],
  ["V-260", '{"cmd":"sqlplus scott/\\"hun@ter2\\"@db"}', '{"cmd":"sqlplus scott/[redacted]@db"}'],
  [
    "V-256",
    '{"value":"hunter2","env":"prod","name":"DB_PASSWORD"}',
    '{"value":[redacted],"env":"prod","name":"DB_PASSWORD"}',
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  interval: 5\n  value: hunter2",
    "- name: DB_PASSWORD\n  interval: 5\n  value: [redacted]",
  ],
  ["V-256", "name: DB_PASSWORD\\nvalue: hunter2", "name: DB_PASSWORD\\nvalue: [redacted]"],
  ["V-257", 'client.auth("bob", "hunter2")', 'client.auth("bob", [redacted])'],
  ["V-257", 'client.auth(\n  "bob",\n  "hunter2"\n)', 'client.auth(\n  "bob",\n  [redacted]\n)'],
  [
    "V-257",
    "New-Object PSCredential('bob', 'hunter2')",
    "New-Object PSCredential('bob', [redacted])",
  ],
  ["V-257", 'login(user, "hunter2", "hunter2") ok', "login(user, [redacted]) ok"],
  ["V-257", 'setPassword("bob", "hunter2")', "setPassword([redacted])"],
  [
    "V-257",
    "CREATE USER x IDENTIFIED WITH mysql_native_password BY 'hunter2'",
    "CREATE USER x IDENTIFIED WITH mysql_native_password BY [redacted]",
  ],
  [
    "V-257",
    "GRANT ALL ON *.* TO 'u'@'h' IDENTIFIED BY PASSWORD 'hunter2'",
    "GRANT ALL ON *.* TO 'u'@'h' IDENTIFIED BY PASSWORD [redacted]",
  ],
  [
    "V-257",
    "CREATE USER x IDENTIFIED BY\n  'hunter2';",
    "CREATE USER x IDENTIFIED BY\n  [redacted];",
  ],
  ["V-257", "ALTER USER x PASSWORD $$hunter2$$;", "ALTER USER x PASSWORD [redacted];"],
  [
    "V-257",
    "ALTER USER x PASSWORD $a$hunter2 $$ x$a$ VALID",
    "ALTER USER x PASSWORD [redacted] VALID",
  ],
  ["V-257", "ALTER USER x PASSWORD E'hunter2 x' VALID", "ALTER USER x PASSWORD [redacted] VALID"],
  [
    "V-257",
    "INSERT INTO users (email, password) VALUES ('a@b.c', 'hunter2'), ('d', crypt('hunter2,x', gen_salt('bf'))) RETURNING id",
    "INSERT INTO users (email, password) VALUES ('a@b.c', [redacted]), ('d', [redacted]) RETURNING id",
  ],
  [
    "V-257",
    "INSERT INTO \"users\" (\"password\", \"email\") VALUES (E'hunter2''x', 'a@b.c')",
    'INSERT INTO "users" ("password", "email") VALUES ([redacted], \'a@b.c\')',
  ],
  [
    "V-257",
    "INSERT INTO t (a, password) VALUES (1, 'hunter2",
    "INSERT INTO t (a, password) VALUES ([redacted]",
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  match: ^[a-z]{2}\\d+\n  value: hunter2",
    "- name: DB_PASSWORD\n  match: ^[a-z]{2}\\d+\n  value: [redacted]",
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  notes: |\n    two: lines\n    more\n  value: hunter2",
    "- name: DB_PASSWORD\n  notes: |\n    two: lines\n    more\n  value: [redacted]",
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  labels:\n    app: x\n  value: hunter2",
    "- name: DB_PASSWORD\n  labels:\n    app: x\n  value: [redacted]",
  ],
  [
    "V-256",
    '{"headerName":"x-api-key","headerValue":"hunter2"}',
    '{"headerName":"x-api-key","headerValue":[redacted]}',
  ],
  [
    "V-256",
    `- name: DB_PASSWORD\n  notes: ${"a b ".repeat(300)}\n  value: hunter2`,
    `- name: DB_PASSWORD\n  notes: ${"a b ".repeat(300)}\n  value: [redacted]`,
  ],
  ["V-262", 'password = """\nhunter2\nx\n"""\nok', "password = [redacted]\nok"],
  ["V-262", "password = '''\nhunter2'''\nuser = 'bob'", "password = [redacted]\nuser = 'bob'"],
  [
    "V-262",
    '{"text":"password = \\"\\"\\"\\nhunter2\\n\\"\\"\\"\\nuser = 1"}',
    '{"text":"password = [redacted]\\nuser = 1"}',
  ],
  [
    "V-262",
    '{\n  "password":\n  "hunter2",\n  "n": 1\n}',
    '{\n  "password":\n  [redacted],\n  "n": 1\n}',
  ],
  ["V-262", '{\n"secrets":\n["hunter2"]\n}', '{\n"secrets":\n[redacted]\n}'],
  [
    "V-262",
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nhunter2\r\nx\r\n--b--',
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\n[redacted]\r\n--b--',
  ],
  [
    "V-262",
    'Content-Disposition: form-data; name="token"; filename="t"\r\nContent-Type: text/plain\r\n\r\nhunter2\r\n--b',
    'Content-Disposition: form-data; name="token"; filename="t"\r\nContent-Type: text/plain\r\n\r\n[redacted]\r\n--b',
  ],
  [
    "V-262",
    'form-data; name=\\"password\\"\\r\\n\\r\\nhunter2\\r\\n--b',
    'form-data; name=\\"password\\"\\r\\n\\r\\n[redacted]\\r\\n--b',
  ],
  [
    "V-262",
    "---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\nhunter2\n---- END SSH2 ENCRYPTED PRIVATE KEY ----\nok",
    "[redacted]\nok",
  ],
  [
    "V-262",
    "PuTTY-User-Key-File-2: ssh-rsa\nPrivate-Lines: 2\nhunter2\nhunter2\nPrivate-MAC: 0a",
    "PuTTY-User-Key-File-2: ssh-rsa\nPrivate-Lines: 2\n[redacted]\nPrivate-MAC: 0a",
  ],
  [
    "V-262",
    "-----BEGIN PRIVATE KEY-----\n-----END-----\nhunter2\n-----END PRIVATE KEY-----\nok",
    "[redacted]\nok",
  ],
  [
    "V-262",
    'key: "-----BEGIN PRIVATE KEY-----\n-----END CERTIFICATE-----\nhunter2\n-----END PRIVATE KEY-----" ok',
    'key: "[redacted]" ok',
  ],
  // Beside the values V-252 and V-263 keep, the credential forms still go.
  ["V-263", "password: null and hunter2", "password: [redacted]"],
  ["V-263", "password=truehunter2", "password=[redacted]"],
  ["V-263", "token: invalid hunter2", "token: [redacted]"],
  ["V-263", "password: ok hunter2", "password: [redacted]"],
  ["V-263", "pass=123456", "pass=[redacted]"],
  ["V-263", "pass=12hunter2", "pass=[redacted]"],
  ["V-263", "sig: SIGTERMhunter2", "sig: [redacted]"],
  ["V-263", "ssl_key=hunter2/x.key", "ssl_key=[redacted]"],
  ["V-263", 'if (password === "hunter2") x', "if (password =[redacted]"],
  ["V-263", "type password = hunter2", "type password = [redacted]"],
  ["V-263", 'type Auth = { token: "hunter2" }', "type Auth = { token: [redacted]"],
  [
    "V-263",
    'resetPassword("bob@example.com", "hunter2")',
    'resetPassword("bob@example.com", [redacted])',
  ],
  ["V-263", 'setPassword("hunter2@example.com")', "setPassword([redacted])"],
  ["V-263", 'auth("basic", "hunter2")', 'auth("basic", [redacted])'],
  ["V-263", "app --no-auth=hunter2", "app --no-auth=[redacted]"],
  ["V-263", "next_token=abc refresh_token=hunter2", "next_token=abc refresh_token=[redacted]"],
  [
    "V-252",
    "docker login --password hunter2 --password-stdin",
    "docker login --password [redacted] --password-stdin",
  ],
  [
    "V-257",
    "INSERT INTO t (a, password) VALUES ('C:\\', 'hunter2')",
    "INSERT INTO t (a, password) VALUES ('C:\\', [redacted])",
  ],
  [
    "V-257",
    "INSERT INTO t (a, password) VALUES (1, 'x\nhunter2') RETURNING a",
    "INSERT INTO t (a, password) VALUES (1, [redacted]) RETURNING a",
  ],
  [
    "V-257",
    "INSERT INTO t (a, password) VALUES ('hunter2', 1, 'hunter2') RETURNING a",
    "INSERT INTO t (a, password) VALUES ([redacted]) RETURNING a",
  ],
  [
    "V-262",
    'private_key: "---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\nhunter2\n---- END SSH2 ENCRYPTED PRIVATE KEY ----"',
    "private_key: [redacted]",
  ],
  [
    "V-258",
    "ConvertTo-SecureString -AsPlainText -Force -String hunter2",
    "ConvertTo-SecureString -AsPlainText -Force -String [redacted]",
  ],
  [
    "V-258",
    "ConvertTo-SecureString -AsPlainText 'hunter2' -Force",
    "ConvertTo-SecureString -AsPlainText [redacted] -Force",
  ],
  [
    "V-258",
    "curl -H 'Accept: a;b' -b 'a=1; b=hunter2' x.test",
    "curl -H 'Accept: a;b' -b [redacted] x.test",
  ],
  ["V-258", "curl \\\n  -b 'a=1; b=hunter2' x.test", "curl \\\n  -b [redacted] x.test"],
  ["V-258", "sqlcmd -Q 'select 1; go' -P hunter2", "sqlcmd -Q 'select 1; go' -P [redacted]"],
  ["V-258", String.raw`sqlcmd -Q it\'s -P hunter2`, String.raw`sqlcmd -Q it\'s -P [redacted]`],
  ["V-258", String.raw`zip -r "a\"b" -P hunter2 x`, String.raw`zip -r "a\"b" -P [redacted] x`],
  ["V-258", String.raw`zip -r a\;b -P hunter2 x`, String.raw`zip -r a\;b -P [redacted] x`],
  ["V-258", 'zip a"b -P hunter2 x', 'zip a"b -P [redacted] x'],
  ["V-258", String.raw`7z a "a\"b" -phunter2 x`, String.raw`7z a "a\"b" -p[redacted] x`],
  [
    "V-258",
    String.raw`sqlcmd -Q "select 1; go" -o "C:\out\" -P hunter2`,
    String.raw`sqlcmd -Q "select 1; go" -o "C:\out\" -P [redacted]`,
  ],
  ["V-257", 'login(user, "basic", "hunter2")', 'login(user, "basic", [redacted])'],
  ["V-257", 'auth("bob", "digest", "hunter2")', 'auth("bob", "digest", [redacted])'],
  ["V-257", 'res.cookie("sid", "hunter2")', "res.cookie([redacted])"],
  ["V-257", 'setcookie("sid", "hunter2")', "setcookie([redacted])"],
  ["V-257", 'SetToken("svc", "hunter2")', "SetToken([redacted])"],
  ["V-257", 'setCookie("sid", "hunter2")', "setCookie([redacted])"],
  ["V-257", 'setSecret("DB", "hunter2")', "setSecret([redacted])"],
  ["V-257", 'setCredentials("bob", "hunter2") ok', "setCredentials([redacted]) ok"],
  ["V-257", 'sessionKey("hunter2", "billing")', 'sessionKey([redacted], "billing")'],
  ["V-257", 'login(u, "hunter2")', "login(u, [redacted])"],
  ["V-257", 'basic_auth(x, "hunter2")', "basic_auth(x, [redacted])"],
  ["V-257", 'new NetworkCredential(u, "hunter2")', "new NetworkCredential(u, [redacted])"],
  [
    "V-256",
    "- name: X-Api-Key\n  in: header\n  value: hunter2\n",
    "- name: X-Api-Key\n  in: header\n  value: [redacted]\n",
  ],
  [
    "V-256",
    "- name: adminPassword\n  type: env\n  value: hunter2\n",
    "- name: adminPassword\n  type: env\n  value: [redacted]\n",
  ],
  ["V-248", "GET /x bearer abc-def-ghi ok", "GET /x [redacted] ok"],
  ["V-248", "GET /x BEARER abc.def.ghi ok", "GET /x [redacted] ok"],
  ["V-249", '<password value="hunter2"', "<password value=[redacted]"],
  ["V-249", '<password data="hunter2"></password>', "<password [redacted]></password>"],
  [
    "V-249",
    '<meta name="csrf-token" content="hunter2">',
    '<meta name="csrf-token" content=[redacted]>',
  ],
  [
    "V-249",
    '&lt;password type="text"&gt;hunter2&lt;/password&gt; ok',
    '&lt;password type="text"&gt;[redacted]&lt;/password&gt; ok',
  ],
  ["V-249", "&lt;password value=&quot;hunter2&quot;/&gt; ok", "&lt;password [redacted]/&gt; ok"],
  [
    "V-249",
    "&amp;lt;password&amp;gt;hunter2&amp;lt;/password&amp;gt;",
    "&amp;lt;password&amp;gt;[redacted]&amp;lt;/password&amp;gt;",
  ],
  ["V-249", "<x>&lt;password&gt;hunter2</x>", "<x>&lt;password&gt;[redacted]</x>"],
  [
    "V-249",
    String.raw`\u003cpassword\u003ehunter2\u003c/password\u003e`,
    String.raw`\u003cpassword\u003e[redacted]\u003c/password\u003e`,
  ],
  ["V-251", "user bob\npassword hunter2\nport 1", "user bob\npassword [redacted]\nport 1"],
  [
    "V-249",
    '<property name="password" data="string">hunter2</property> ok',
    '<property name="password" data=[redacted]>[redacted]</property> ok',
  ],
  [
    "V-249",
    '<password content="hunter2">hunter2</password> ok',
    "<password [redacted]>[redacted]</password> ok",
  ],
  [
    "V-249",
    '<meta name="csrf-token" content="hunter2"> <p>hello</p>',
    '<meta name="csrf-token" content=[redacted]> <p>hello</p>',
  ],
  [
    "V-249",
    '&lt;input type="password" value="hunter2"&gt; ok',
    '&lt;input type="password" value=[redacted]&gt; ok',
  ],
  [
    "V-249",
    "&lt;meta name=&quot;csrf-token&quot; content=&quot;hunter2&quot;&gt; ok",
    "&lt;meta name=&quot;csrf-token&quot; content=[redacted]&gt; ok",
  ],
  [
    "V-249",
    '&lt;property name="password"&gt;hunter2&lt;/property&gt; ok',
    '&lt;property name="password"&gt;[redacted]&lt;/property&gt; ok',
  ],
  [
    "V-249",
    '&lt;input style="color:#3c3c3c;" type="password" value="hunter2"&gt; ok',
    '&lt;input style="color:#3c3c3c;" type="password" value=[redacted]&gt; ok',
  ],
  [
    "V-249",
    '&lt;input title="a &gt; b &lt; c" type="password" value="hunter2"&gt; ok',
    '&lt;input title="a &gt; b &lt; c" type="password" value=[redacted]&gt; ok',
  ],
  ["V-261", "https://x.test/#sk-proj-hunter2%2Dhunter2hunter2", "https://x.test/#[redacted]"],
  ["V-261", "https://x.test/sk-proj-hunter2%2Dhunter2/a", "https://x.test/[redacted]/a"],
  [
    "V-261",
    "https://x.test/#sk-proj-hunter2hunter2,sk%2Dproj%2Dhunter2hunter2",
    "https://x.test/#[redacted]",
  ],
  [
    "V-249",
    '<meta name="password">hunter2</meta> ok',
    '<meta name="password">[redacted]</meta> ok',
  ],
  ["V-249", "<password data={hunter2}></password> ok", "<password [redacted]></password> ok"],
  ["V-249", "<password data={hunter2}", "<password data=[redacted]"],
  ["V-249", '<password data="a"\n  value="hunter2"\nok', "<password data=[redacted]\nok"],
  ["V-249", '<password data="a\nhunter2\nb"\nok', "<password data=[redacted]\nok"],
  [
    "V-249",
    '<password data="x" plain="hunter2"></password> ok',
    "<password [redacted]></password> ok",
  ],
  ["V-261", "https://x.test/#sk-proj-hunter2hunter2", "https://x.test/#[redacted]"],
  ["V-261", "https://x.test/?sk%2Dproj%2Dhunter2hunter2", "https://x.test/?[redacted]"],
  ["V-261", "https://sk-hunter2hunter2hunter2.x.test/a", "https://[redacted].x.test/a"],
  ["V-263", "pass=12345678 failed", "pass=[redacted]"],
  ["V-263", "pass: 123 hunter2", "pass: [redacted]"],
  ["V-263", "pass=12,hunter2", "pass=[redacted]"],
  ["V-263", 'type Password = "hunter2"', "type Password = [redacted]"],
  [
    "V-263",
    "PAGE_TOKEN=hunter2 previous_token=hunter2",
    "PAGE_TOKEN=[redacted] previous_token=[redacted]",
  ],
];

test.each(proofs)("%s: %j keeps only the text around its credential", (_id, input, expected) => {
  expect(redactText(input)).toBe(expected);
});

propTest(
  "redactText removes every ENG-1643 proof in any surrounding text",
  prOptions,
  property(gen.constantFrom(...proofs), filler, filler, ([id, input], pre, post) => {
    // A YAML item starts its line: its fields are told by their column.
    const before = input.startsWith("- ") ? "\n" : pre;
    const once = redactText(`${before}${input}${post}`);

    expect(once, id).not.toMatch(/hunter2|hun@ter2|abcDEF123/);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

const visible = [
  // V-253, V-259: ordinary URLs, encoded or not.
  '<a href="https://x.test/?a=1&amp;b=2&amp;page=3">',
  "https://host:8080/@scope/pkg",
  "https://x.test/password=docs?page=2",
  "https://bucket.test/dt=2026-01-01/region=eu/part-1",
  "https://x.test/?next=https://host:8080/a@b",
  // V-261: words that only start like a token.
  "sk-learn is a library",
  "pip install sk-learn-contrib and task-sk-1",
  "whsec_ is the prefix, SG.1.2 is a section, lin_api_key is a name",
  // V-260: addresses, images and paths, not logins.
  "to:bob@example.com cc:ann@example.com",
  "connected user:bob@example.com",
  "mailto:bob@example.com?subject=x",
  "ssh deploy@host",
  "scp web:backup@2026.tar .",
  "npm:react@18.2.0",
  "sqlplus /nolog",
  "sqlplus / as sysdba @run.sql",
  "jdbc:oracle:thin:@//h:1521/x",
  // V-256: values under a harmless name, or in another object, item or mapping.
  '{"value":3,"name":"tokens","key":"page"}',
  '{"v":2,"name":"session","at":1}',
  '{"k":"v","value":"keep"}',
  "value: 3 name: token",
  '[{"value":"keep","n":1},{"name":"token"}]',
  '[{"name":"token","n":1},{"name":"x","value":"keep"}]',
  '{"value":"keep","nested":{"name":"token"}}',
  "env:\n  name: password\nother: 1\nvalue: 3",
  "- name: token\n- name: x\n  value: y",
  // V-258: the same flags of other tools, switches, and names of things.
  "scp -P 22 a host:/b",
  "unzip x.zip -d y && scp -P 22 a host:/b",
  "docker run -P img",
  "sshpass -e ssh -p22 host",
  "7z x a.7z && mkdir -p dir",
  "curl -b cookies.txt https://x.test",
  "http -a bob x.test",
  "openssl rsa -passin env:KEYPASS -in k.pem",
  "openssl rsa -passin file:/run/pw -in k.pem",
  "cmake -DUSE_AUTH=ON -DCMAKE_BUILD_TYPE=Release ..",
  "mvn -DskipTests -Dauthor=x package",
  "ConvertTo-SecureString $env:PW -AsPlainText -Force",
  "exit code=1 signal=9",
  "error code=5&x",
  "if (a &&key=b)",
  "sessionId=abc session_id=abc session.id: q",
  // V-257: placeholders, harmless columns, and prose.
  "the word was identified as spam",
  "PASSWORD is a keyword",
  "INSERT INTO users (id, api_token) VALUES (?, ?), ($1, :token)",
  "INSERT INTO notes (id, body) VALUES (1, 'the password is lost')",
  "INSERT INTO t (token_count, email) VALUES (5, 'a@b.c')",
  "login(user, password)",
  "login as bob, then log in again",
  "userLogin(name, 'admin panel')",
  // V-262: the same forms holding no credential.
  'text = """\nplain\n"""',
  '{\n"name":\n"password"\n}',
  'Content-Disposition: form-data; name="title"\r\n\r\nhello\r\n--b',
  "---- BEGIN SSH2 PUBLIC KEY ----\nAAAA\n---- END SSH2 PUBLIC KEY ----",
  "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
  "Public-Lines: 1\nAAAA",
  "password:\nuser: bob",
  // Code and templates that look like a pair.
  'signIn(h, "mona")',
  // V-248, V-249, V-251: prose, placeholders and plain anchors.
  "bearer token-based flow",
  "basic drag-and-drop support",
  "use &lt;password&gt; and &lt;token&gt;, then",
  '&lt;b class="x"&gt;hello&lt;/b&gt;',
  '<password type="text" class="x"></password>',
  '<meta name="description" content="about">',
  '&lt;input type="text" name="city" value="Rome"&gt;',
  "password reset",
  "password sha256",
  "password hunter2 reset",
  "https://x.test/#section-2-intro",
  "https://sk-learn.org/a#sk-learn",
  'auth(req, "admin")',
  "matchKey([], 'b.ts')",
  'passport.authenticate(req, "jwt")',
  '{\n  key: PropertyKey,\n  column: 1,\n  value: "void"\n}',
  "zip a; tool -P 8080",
  'zip "a;b" && tool -P 8080',
  "`${uri}?code=${code}&state=1`",
  "redirects to <uri>?code=<code>&state=<state>",
  'make({ key: e.key, column: e.column, value: "void" })',
  "INSERT INTO users (tags, password) VALUES (ARRAY[1, 2], $1)",
  // V-252, V-263: no value, a state, a count, a type, a place or a switch.
  "pass=3 fail=0",
  "pass: 1204 fail: 3",
  "pass: true",
  "next_page_token: null, a",
  "pageToken=abc continuation_token=abc cancellationToken=x",
  "token: undefined",
  "sig: SIGTERM",
  "session: started",
  "auth: required",
  "cookie: accepted",
  "credentials: include",
  "otp: sent",
  "csrf: ok",
  "if (password === confirm) return",
  "if (user.password !== other.password) {",
  'resetPassword("bob@example.com")',
  'auth("basic")',
  "--no-auth ./file",
  "docker login --password-stdin -u bob registry.example",
  "app --password-stdin < f",
  "ssl_key=/etc/ssl/private/x.key",
  "Secret Manager: 3 secrets listed",
  '{"pass":true,"token":null,"n":1}',
];

propTest(
  "redactText leaves ENG-1643 harmless text unchanged",
  prOptions,
  property(gen.constantFrom(...visible), filler, (input, pre) =>
    expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);

// Kept only where a statement starts, so it takes no filler before it.
const declarations = ["type Auth = { token: string }", "a();\ntype Auth = { token: string }"];

test.each([...visible, ...declarations])("redactText keeps %j", (input) => {
  expect(redactText(input)).toBe(input);
});

test("redactUrls reads encoded separators and nested logins", () => {
  expect(redactUrls("https://x/?a=1&amp;code=hunter2&amp;b=2")).toBe(
    "https://x/?a=1&amp;code=[redacted]&amp;b=2"
  );
  expect(redactUrls("https://x/?next=https%253A%252F%252Fbob%253Ahunter2%2540h")).toBe(
    "https://x/?next=[redacted]"
  );
});

test.each<readonly [string, boolean]>([
  ["pageToken", false],
  ["next_page_token", false],
  ["cancellationToken", false],
  ["password-stdin", false],
  ["page_access_token", true],
  ["tokenPage", false],
  ["x-session-id", true],
  ["srcstorepass", true],
])("sensitive names ENG-1643 key %s -> %p", (name, expected) => {
  expect(sensitive(name)).toBe(expected);
});
