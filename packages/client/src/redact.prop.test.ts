import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText } from "./redact/index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0001n };

// A generated secret cannot also be the next unquoted key=value pair.
const secret = gen
  .array(gen.constantFrom(..."abcXYZ0129-_.!@#$%^*,;&+/~".split("")), {
    minLength: 6,
    maxLength: 12,
  })
  .map((cs) => cs.join(""))
  .map((s) => `S3cr${s}`);

const key = gen.constantFrom(
  "password",
  "api_key",
  "token",
  "authToken",
  "client_secret",
  "pwd",
  "session"
);

const sep = gen.constantFrom("=", ": ", "=", ":");

const filler = gen
  .constantFrom("", "ok ", " x=1 ", "see https://example.com/a?b=1 ", "\n", "(", "'", '"', "{", "&")
  .map<string>((text) => text);

const quote = gen.constantFrom("", "'", '"');

const contexts = gen.constantFrom(
  "kv",
  "url-query",
  "url-userinfo",
  "bearer",
  "cli-flag",
  "json",
  "env",
  "url-then-kv"
);

const render = (ctx: string, k: string, s: string, sp: string, q: string): string => {
  switch (ctx) {
    case "kv":
      return `${k}${sp}${q}${s}${q}`;
    case "url-query":
      return `https://h.example/p?x=1&${k}=${s}#f`;
    case "url-userinfo":
      return `postgres://user:${s}@db.example:5432/x`;
    case "bearer":
      return `Authorization: Bearer ${s}`;
    case "cli-flag":
      return `--${k.replace(/_/g, "-")} ${q}${s}${q}`;
    case "json":
      return `{"${k}":"${s}"}`;
    case "env":
      return `${k.toUpperCase()}=${s}`;
    default:
      return `https://h.example/p ${k}=${s}`;
  }
};

propTest(
  "redactText removes the secret in every context",
  prOptions,
  property(contexts, key, secret, sep, quote, filler, filler, (ctx, k, s, sp, q, pre, post) => {
    const v = ctx.startsWith("url") ? encodeURIComponent(s) : s;
    const out = redactText(`${pre}${render(ctx, k, v, sp, q)}${post}`);

    for (const part of v.split(/[,;&\s]/).filter((p) => p.length >= 4))
      expect(out.includes(part), `leaked:${ctx}`).toBe(false);
  })
);

propTest(
  "redactText is idempotent",
  prOptions,
  property(contexts, key, secret, sep, quote, filler, filler, (ctx, k, s, sp, q, pre, post) => {
    const once = redactText(`${pre}${render(ctx, k, s, sp, q)}${post}`);
    expect(redactText(once), "idempotent").toBe(once);
  }).example(["kv", "password", "abc", "=", "'", "", "tail"])
);

propTest(
  "redactText removes credentials without changing adjacent text",
  prOptions,
  property(
    secret.map((value) => `password=${value},page=2`),
    gen.constant<string>("password=[redacted],page=2"),
    (input, expected) => {
      const once = redactText(input);
      expect(once).toBe(expected);
      expect(redactText(once)).toBe(once);
    }
  )
    .example(["Authorization: token ghx123", "Authorization: token [redacted]"])
    .example([
      'proxy-Authorization: Digest username="admin", response="pass"\nstatus=200',
      "proxy-Authorization: Digest [redacted]\nstatus=200",
    ])
    .example(["Authorization: Bearer hello+more/words==", "Authorization: Bearer [redacted]"])
    .example(["Authorization: Bot https://x/private", "Authorization: Bot [redacted]"])
    .example([
      '{"Authorization":"Bot pass","status":200}',
      '{"Authorization":"Bot [redacted]","status":200}',
    ])
    .example(["password=Bearer one-two", "password=[redacted]"])
    .example(["--session X", "--session [redacted]"])
    .example(["--auth X", "--auth [redacted]"])
    .example(["--credentials X", "--credentials [redacted]"])
    .example(["--cookie X", "--cookie [redacted]"])
    .example(["--private_key=pass", "--private_key=[redacted]"])
    .example(["curl -u admin:pass https://x", "curl -u admin:[redacted] https://x"])
    .example([
      'curl --user="admin:pass word" https://x',
      'curl --user="admin:[redacted]" https://x',
    ])
    .example(["password=hunter2,more9", "password=[redacted]"])
    .example(["password=hunter2;more9&last;status:200", "password=[redacted];status:200"])
    .example(["password=hunter2&status=200", "password=[redacted]&status=200"])
    .example(["password='abc'tail", "password=[redacted]"])
    .example(['password="one\\"two"tail', "password=[redacted]"])
    .example(['{"password":"abc"}see', '{"password":[redacted]}see'])
    .example(["ALTER USER app PASSWORD 'one''two';", "ALTER USER app PASSWORD [redacted];"])
    .example(["https://x/?token?label=pass", "https://x/?token?label=[redacted]"])
    .example(["ghp_sample=1", "[redacted]=1"])
);

propTest(
  "redactText leaves harmless text unchanged",
  prOptions,
  property(
    gen
      .int({ min: 0, max: 100_000 })
      .map((page) => `ok: name=atlas,page=${page} https://x/page=${page}`),
    (input) => expect(redactText(input)).toBe(input)
  )
    .example(["a=1,b=2"])
    .example(["curl --user admin https://x"])
    .example(["public link: https://x/password=docs?page=2"])
);

// S1 round 1 proofs (ENG-1443): each input with the secret fragments that must not survive.
const proofs: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["V-194", "https://app.example/cb#access_token=S3cr3tValue&state=ok", ["S3cr3t"]],
  ["V-194", "//user:S3cr3tValue@example.com/path", ["S3cr3t"]],
  ["V-195", "password:\n  S3cr3tValue", ["S3cr3t"]],
  ["V-195", "password: |-\n  S3cr3tValue\n  MoreS3cr3t", ["S3cr3t"]],
  ["V-196", "curl -uuser:S3cr3tValue https://example.com", ["S3cr3t"]],
  ["V-196", "curl --proxy-user user:S3cr3tValue https://example.com", ["S3cr3t"]],
  ["V-197", "Cookie: theme=light; sid=S3cr3tValue", ["S3cr3t"]],
  ["V-197", "Authorization=Digest username=admin, response=S3cr3tValue", ["S3cr3t"]],
  ["V-200", '{"body":"{\\"password\\":\\"hunter2\\",\\"user\\":\\"bob\\"}"}', ["hunter2"]],
  ["V-200", 'payload={\\"api_key\\":\\"abc123def\\"}', ["abc123def"]],
  ["V-200", "user[password]=hunter2&user[email]=a@b.c", ["hunter2"]],
  ["V-200", "'password' => 'hunter2'", ["hunter2"]],
  ["V-200", "<password>hunter2</password>", ["hunter2"]],
  ["V-201", "github_pat_11AA0_exampleCredential", ["exampleCredential"]],
  ["V-201", "glpat-exampleCredential and sk_live_exampleCredential", ["exampleCredential"]],
  ["V-201", "AIzaSyExampleCredential1234567890", ["ExampleCredential"]],
  [
    "V-202",
    "jdbc:sqlserver://db.example.com:1433;databaseName=app;user=sa;password=Secret1!",
    ["Secret1"],
  ],
  ["V-202", "see https://h/p,password=hunter2", ["hunter2"]],
  [
    "V-202",
    "Endpoint=sb://ns.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=abc123=",
    ["abc123"],
  ],
  [
    "V-203",
    "GET https://app.example.com/cb#access_token=ya29.secretvalue&token_type=bearer",
    ["secretvalue"],
  ],
  ["V-203", "https://example.com/a?x=1;token=abc123", ["abc123"]],
  ["V-203", "https://h/p?data=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123", ["abcDEF123"]],
  [
    "V-203",
    "https://h/p?state=ok;access_token=SynthTok1&x=1;sig=SynthSig1",
    ["SynthTok1", "SynthSig1"],
  ],
  ["V-203", "https://h/p?redirect=https%3A%2F%2Fx%2Fcb%3Ftoken%3DNestTok1", ["NestTok1"]],
  ["V-204", "Cookie: theme=dark; PHPSESSID=abc123def; sid=zzz999", ["abc123def", "zzz999"]],
  ["V-204", "cookie: lang=en; connect.sid=s%3Aabc.def", ["abc.def"]],
  ["V-204", "x-authorization: Negotiate abc def", ["abc", "def"]],
  ["V-204", "Authorization: Bearer\n abc123", ["abc123"]],
  [
    "V-205",
    'PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcd5678\n-----END RSA PRIVATE KEY-----"',
    ["MIIEow", "abcd5678"],
  ],
  ["V-205", "private_key: |\n  -----BEGIN PRIVATE KEY-----\n  MIIEvQIBADANBg\n", ["MIIEvQ"]],
  ["V-205", "password: correct horse battery staple", ["horse", "staple"]],
  ["V-206", "token=[redacted]realsecret --password [redacted]hunter2", ["realsecret", "hunter2"]],
  ["V-206", "PASSWORD [redacted]hunter2", ["hunter2"]],
  ["V-206", "authorization: bearer [redacted]tail", ["tail"]],
  ["V-206", "Authorization: [redacted] realsecret", ["realsecret"]],
  ["V-208", "mysql -u root -phunter2 db", ["hunter2"]],
  ["V-208", "sshpass -p hunter2 ssh host", ["hunter2"]],
  ["V-208", "access_key=wJalrXUtnFEMIK7MDENG", ["wJalrX"]],
  ["V-208", "pass=hunter2 pw=hunter3 --pass hunter4", ["hunter2", "hunter3", "hunter4"]],
  ["V-209", "stripe key sk_live_4eC39HqLyjWDarjtT1zdp7dc", ["4eC39Hq"]],
  [
    "V-209",
    "ASIAABCDEFGHIJKLMNOP npm_abcdefghijklmnopqrstuvwxyz0123456789",
    ["ABCDEFGH", "abcdefgh"],
  ],
  ["V-209", "hf_abcdefghijklmnopqrstuvwxyz", ["abcdefgh"]],
  ["V-209", "-eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcJWT", ["abcJWT"]],
  ["V-211", "postgres://admin:p#ss/w0rd@db.example.com/app", ["w0rd"]],
  ["V-211", "postgres://admin:pa/ss@db.example.com/app ssh://git:tok@h", ["pa/ss", "tok@"]],
  ["V-211", "user:Pass99@host:5432", ["Pass99"]],
  ["V-214", "SET PASSWORD FOR user = 'SqlSecret1!'", ["SqlSecret1"]],
  ["V-214", "SET PASSWORD = 'SqlSecret2!'", ["SqlSecret2"]],
  ["V-215", '{"pass\\u0077ord":"UniSecret9"}', ["UniSecret9"]],
  [
    "V-216",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
    ["b3BlbnNz"],
  ],
  [
    "V-216",
    "-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIExampleKey\n-----END EC PRIVATE KEY-----",
    ["MHcCAQ"],
  ],
  [
    "V-217",
    "DefaultEndpointsProtocol=https;AccountName=demo;AccountKey=AzK3yS3cr3t==;EndpointSuffix=core.windows.net",
    ["AzK3y"],
  ],
  ["V-218", "password=[redacted]ActualSecret", ["ActualSecret"]],
  [
    "V-212",
    "TOKEN_2=VerTok1 api_key_v2=VerKey1 authentication=VerAuth1",
    ["VerTok1", "VerKey1", "VerAuth1"],
  ],
  [
    "V-218",
    "Authorization: Bearer [redacted]ActualToken --token [redacted]ActualToken",
    ["ActualToken"],
  ],
];

propTest(
  "redactText removes every S1 round-1 proof in any surrounding text",
  prOptions,
  property(gen.constantFrom(...proofs), filler, filler, ([id, input, secrets], pre, post) => {
    const once = redactText(`${pre}${input}${post}`);

    for (const part of secrets) expect(once.includes(part), `${id} leaked ${part}`).toBe(false);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

test.each<readonly [string, string]>([
  ["Cookie: a=b; sid=S3cr3t", "Cookie: [redacted]"],
  ["Authorization=Digest username=admin, response=x1", "Authorization=Digest [redacted]"],
  [
    '{"body":"{\\"password\\":\\"hunter2\\",\\"user\\":\\"bob\\"}"}',
    '{"body":"{\\"password\\":[redacted],\\"user\\":\\"bob\\"}"}',
  ],
  [
    "https://h/cb#access_token=ya29.x&token_type=bearer",
    "https://h/cb#access_token=[redacted]&token_type=bearer",
  ],
  [
    "jdbc:sqlserver://db:1433;user=sa;password=S1!",
    "jdbc:sqlserver://db:1433;user=sa;password=[redacted]",
  ],
  ["password:\n  S3cr3t\nnext: 1", "password:\n  [redacted]\nnext: 1"],
  ["mysql -u root -phunter2 db", "mysql -u root -p[redacted] db"],
  ["SET PASSWORD FOR user = 'x1';", "SET PASSWORD FOR user = [redacted];"],
  ["password=[redacted]ActualSecret", "password=[redacted]"],
  [
    '-H "Authorization: Bearer abc" https://x/y --data ok',
    '-H "Authorization: Bearer [redacted]" https://x/y --data ok',
  ],
  ["postgres://admin:p#ss/w0rd@db.example.com/app", "postgres://[redacted]@db.example.com/app"],
])("redactText keeps the text around a proof's credential (%#)", (input, expected) => {
  expect(redactText(input)).toBe(expected);
});

// V-212, V-213 and V-219: ordinary trace text that names no credential stays as written.
propTest(
  "redactText leaves harmless words, counts and locations unchanged",
  prOptions,
  property(
    gen.constantFrom(
      "a basic example of the bearer pattern",
      "A basic example failed",
      "The bearer plant grows",
      "author: Jane Doe",
      "code.author=jane authority: example.com :authority: h",
      "input_tokens=512 output_tokens: 90 max_tokens=4096 tokenizer: bpe",
      "sessionId=0b6f sessions: 3 turn=3",
      "signature_help: true secretary=Ann",
      "src/auth.ts:42:10 - error TS2322",
      "--no-auth-check ./file.txt",
      "docker run -u 1000:1000 img",
      "git commit --author Lucas",
      "mkdir -p dir/sub && ssh -p 22 host && docker run -p 8080:80 img",
      "https://host:8080/@scope/pkg",
      "SharedAccessKeyName=Root token_type=bearer"
    ),
    filler,
    (input, pre) => expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);
