import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, sensitive } from "./index.ts";

// Built in parts so secret scanners don't flag this placeholder fixture.
const slackHooks = ["https://hooks", "slack.com/services"].join(".");

const filler = gen.constantFrom("", "ok ", "\n", "(", "{", " x=1 ", "see https://example.com/a ");

// S1 round 2 proofs (ENG-1443), from sweeps S-193 and S-197: input and the fragments that must go.
const proofs: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["V-218", "password=[redacted].ActualSecret", ["ActualSecret"]],
  ["V-218", "password=[redacted]-ActualSecret", ["ActualSecret"]],
  ["V-218", "password=[redacted]/ActualSecret x", ["ActualSecret"]],
  ["V-218", "password=[redacted]:ActualSecret", ["ActualSecret"]],
  ["V-218", "password=[redacted])ActualSecret", ["ActualSecret"]],
  ["V-218", "password=[redacted]+ActualSecret", ["ActualSecret"]],
  ["V-218", "password=[redacted]@ActualSecret", ["ActualSecret"]],
  ["V-218", "Authorization: Bearer [redacted].ActualToken", ["ActualToken"]],
  ["V-206", "token=[redacted].realsecret --password [redacted]-hunter2", ["realsecret", "hunter2"]],
  ["V-200", 'config["password"] = "hunter2"', ["hunter2"]],
  ["V-200", 'os.environ["API_KEY"] = "abc123"', ["abc123"]],
  ["V-200", "settings['secret'] = 'hunter2'", ["hunter2"]],
  ["V-200", "`password`=`hunter2`", ["hunter2"]],
  ["V-200", 'password("hunter2")', ["hunter2"]],
  ["V-200", 'setPassword("hunter2")', ["hunter2"]],
  ["V-200", "token%3Dabc123 password%3A%20hunter2", ["abc123", "hunter2"]],
  ["V-200", 'password := "hunter2"', ["hunter2"]],
  ["V-213", "PWD=/hunter2 Pwd=~secret", ["hunter2", "secret"]],
  ["V-200", "<password>\n  hunter2\n</password>", ["hunter2"]],
  ["V-200", "<Password>hunter2</ PASSWORD > <password>hunter3", ["hunter2", "hunter3"]],
  ["V-200", "C:\\temp\\token=abc123", ["abc123"]],
  ["V-242", '{"secrets": {"db": "hunter2", "api": "abc"}}', ["hunter2", "abc"]],
  ["V-242", '{"secret": {"value": "hunter2"}}', ["hunter2"]],
  ["V-242", '{"passwords": ["hunter2", "hunter3"]}', ["hunter2", "hunter3"]],
  ["V-242", '{"password":{"old":"hunter1","new":"hunter2"}}', ["hunter1", "hunter2"]],
  ["V-242", "password: ['hunter2', 'hunter3']", ["hunter2", "hunter3"]],
  ["V-242", '{"set-cookie": ["sid=abc; Path=/", "csrf=def456"]}', ["def456"]],
  ["V-242", '{"authorization": ["Bearer abc12"]}', ["abc12"]],
  ["V-242", '"secrets": {\n  "db": "hunter2"\n}', ["hunter2"]],
  ["V-242", "passwords:\n- hunter2\n- hunter3\nuser: bob", ["hunter2", "hunter3"]],
  ["V-242", '{\\"secrets\\": {\\"db\\": \\"hunter2\\"}}', ["hunter2"]],
  ["V-243", "password=correct horse", ["horse"]],
  ["V-243", "PASSWORD=correct horse battery staple", ["horse", "battery", "staple"]],
  ["V-243", "password = correct horse", ["horse"]],
  ["V-243", "DB_PASSWORD=correct horse\nUSER=bob", ["horse"]],
  ["V-243", "password=correct\\ horse", ["horse"]],
  ["V-243", "export PASSWORD=correct horse", ["horse"]],
  ["V-243", "--password correct horse", ["horse"]],
  ["V-243", 'password: my "quoted" phrase', ["quoted", "phrase"]],
  ["V-243", "password: abc (old one)", ["old one"]],
  ["V-244", '{"out":"see https://example.com/doc\\npassword=hunter2\\n"}', ["hunter2"]],
  ["V-244", "GET https://example.com/a|token=abc123", ["abc123"]],
  ["V-244", "(https://example.com/a)password=hunter2", ["hunter2"]],
  ["V-245", '{"name":"password","value":"hunter2"}', ["hunter2"]],
  ["V-245", '{"name": "X-Api-Key", "value": "abc123def"}', ["abc123def"]],
  ["V-245", "- name: DB_PASSWORD\n  value: hunter2", ["hunter2"]],
  ["V-245", '<add key="Password" value="hunter2"/>', ["hunter2"]],
  ["V-245", '<property name="password" value="hunter2"/>', ["hunter2"]],
  ["V-245", 'name=password value=[redacted]"ActualSecret', ["ActualSecret"]],
  ["V-245", 'name=password value=hun,ter2]x name=token value=["abc", "def"]', ["ter2", "def"]],
  ["V-245", "name=Authorization value=Bearer abc123def", ["abc123def"]],
  ["V-245", '["password", "hunter2"]', ["hunter2"]],
  ["V-245", '["x-api-key","abc123"]', ["abc123"]],
  ["V-245", '{"key":"Cookie","value":"sid=abc; csrf=def"}', ["csrf=def"]],
  ["V-245", '{"argv":["run","--password","hunter2"]}', ["hunter2"]],
  ["V-208", "docker login -u bob -p hunter2 registry.example", ["hunter2"]],
  ["V-208", "az login -u a@b.c -p hunter2", ["hunter2"]],
  ["V-208", "mongosh -u admin -p hunter2", ["hunter2"]],
  ["V-208", "redis-cli -a hunter2 ping", ["hunter2"]],
  ["V-208", "ldapsearch -D cn=admin -w hunter2", ["hunter2"]],
  ["V-208", "vault login -token abc123def", ["abc123def"]],
  ["V-208", "app -password hunter2", ["hunter2"]],
  ["V-208", "keytool -storepass changeit1 -keypass changeit2", ["changeit1", "changeit2"]],
  ["V-208", "smbclient -U bob%hunter2", ["hunter2"]],
  ["V-208", "net use /user:bob hunter2", ["hunter2"]],
  ["V-208", "curl -H 'Ocp-Apim-Subscription-Key: abc123' x", ["abc123"]],
  ["V-208", "API Key: abc123def456", ["abc123def456"]],
  ["V-208", "Secret Access Key: wJalrXUtnFEMIK7MDENG", ["wJalrX"]],
  ["V-208", "AWS Secret Access Key [None]: wJalrXUtnFEMIK7MDENG", ["wJalrX"]],
  ["V-208", "Private key: abcdef", ["abcdef"]],
  [
    "V-246",
    "https://h.example/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123",
    ["abcDEF123"],
  ],
  [
    "V-246",
    "https://api.telegram.org/bot123456789:AAEabcdefghijklmnopqrstuvwxyz012345/getMe",
    ["AAEabcdefghij"],
  ],
  ["V-246", `${slackHooks}/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX`, ["XXXXXXXXXXXX"]],
  [
    "V-246",
    "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz",
    ["abcdefghijklmn"],
  ],
  ["V-246", "https://h.example/cb?state=token%3Dabc123", ["abc123"]],
  ["V-246", "user:hunter2@db.example/app", ["hunter2"]],
];

propTest(
  "redactText removes every S1 round-2 proof in any surrounding text",
  property(gen.constantFrom(...proofs), filler, filler, ([id, input, secrets], pre, post) => {
    const once = redactText(`${pre}${input}${post}`);

    for (const part of secrets) expect(once.includes(part), `${id} leaked ${part}`).toBe(false);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

propTest(
  "redactText keeps the text around a round-2 credential",
  property(
    gen.constantFrom<readonly [string, string]>(
      ["password=[redacted].ActualSecret", "password=[redacted]"],
      ['config["password"] = "hunter2"', 'config["password"] = [redacted]'],
      ["password := 'hunter2' ok", "password := [redacted] ok"],
      [
        '{"passwords": ["hunter2", "x"], "user": "bob"}',
        '{"passwords": [redacted], "user": "bob"}',
      ],
      ['{"secret":{"a":"b"},"n":1}', '{"secret":[redacted],"n":1}'],
      ["password=correct horse battery", "password=[redacted]"],
      ["password=hunter2 user=bob", "password=[redacted] user=bob"],
      ["--password correct horse --user bob", "--password [redacted] --user bob"],
      ["user[password]=hunter2&user[email]=a@b.c", "user[password]=[redacted]&user[email]=a@b.c"],
      ['{"name":"password","value":"hunter2"}', '{"name":"password","value":[redacted]}'],
      ['["x-api-key", "abc123"]', '["x-api-key", [redacted]]'],
      [
        "see https://h.example/doc\\npassword=hunter2",
        "see https://h.example/doc\\npassword=[redacted]",
      ],
      [`${slackHooks}/T0/B0/XXXXXXXXXXXX`, `${slackHooks}/T0/B0/[redacted]`]
    ),
    ([input, expected]) => expect(redactText(input)).toBe(expected)
  )
);

// V-213: prose and harmless names that only look like credentials stay as written.
propTest(
  "redactText leaves round-2 harmless text unchanged",
  property(
    gen.constantFrom(
      "Password must be at least 8 characters",
      "password is required",
      "Password reset email sent",
      "password reset requested for user bob",
      "| password | hunter2 |",
      "PWD=/home/bob/project OLDPWD=/tmp/build",
      "jwt_expiry=3600 cookie_consent=yes secret_name=db password_policy=strict",
      "see https://en.example.org/wiki/Foo_(bar) for more",
      "primary_key=id sort_key=ts public_key=ssh-ed25519AAAA",
      'getSecret("db-name")',
      "Press any Key: to continue"
    ),
    filler,
    (input, pre) => expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);

propTest(
  "sensitive names round-2 credential keys and spares their metadata",
  property(
    gen.constantFrom<readonly [string, boolean]>(
      ["Ocp-Apim-Subscription-Key", true],
      ["x-rapidapi-key", true],
      ["x-functions-key", true],
      ["auth_key", true],
      ["DD_APP_KEY", true],
      ["license_key", true],
      ["STRIPE_KEY", true],
      ["ssh_key", true],
      ["token2", true],
      ["apiKey2", true],
      ["client-key-data", true],
      ["privateKeyPem", true],
      ["tls.key", true],
      ["passcode", true],
      ["pswd", true],
      ["otp", true],
      ["sessionid", true],
      ["csrf", true],
      ["mnemonic", true],
      ["recovery_code", true],
      ["storepass", true],
      ["primary_key", false],
      ["public_key", false],
      ["jwt_expiry", false],
      ["cookie_consent", false],
      ["secret_name", false],
      ["password_policy", false],
      ["sessionId", false],
      ["max_tokens", false]
    ),
    ([name, expected]) => expect(sensitive(name), name).toBe(expected)
  )
);
