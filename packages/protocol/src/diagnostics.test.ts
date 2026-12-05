import { expect, test } from "bun:test";
import { environmentSecrets, redactDiagnostics } from "./diagnostics.ts";

const context = {
  home: "/Users/alice",
  secrets: environmentSecrets({
    OPENAI_API_KEY: "planted-env-value-9f3k",
    PWD: "/Users/alice/code",
    SHELL: "/bin/zsh",
  }),
};

test.each([
  ["a secret environment value", "loaded planted-env-value-9f3k from the env"],
  ["a GitHub token", "push failed: ghp_ABCDEFGHIJKLMNOPQRSTUVWX0123 rejected"],
  ["an Anthropic key", "x-api-key sk-ant-api03-PLANTEDplantedPLANTED"],
  ["a bearer header", "Authorization: Bearer PLANTEDopaqueValue123"],
  ["an env assignment", "spawn env GITLAB_ACCESS=PLANTEDvalue42 git push"],
  ["a JSON token field", '{"access_token": "PLANTEDjsonValue"}'],
  ["a JWT", "cookie eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY.PLANTEDsignature"],
  ["a private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEplanted\n-----END RSA PRIVATE KEY-----"],
  [
    "a key cut at its start",
    "MIIEowPLANTEDbody+/=\nAbCPLANTED==\n-----END PRIVATE KEY-----\nnext line",
  ],
  ["URL credentials", "fetch https://bot:PLANTEDpass@github.com/acme/repo.git"],
])("%s does not survive redaction", (_, line) => {
  const redacted = redactDiagnostics(line, context);

  expect(redacted).not.toMatch(/PLANTED|planted|ghp_[A-Z]/);
  expect(redacted).toContain("[redacted");
});

test("the home directory reads as ~, and the working directory is not mistaken for a secret", () => {
  expect(redactDiagnostics("cwd /Users/alice/code/polaris, home /Users/alice", context)).toBe(
    "cwd ~/code/polaris, home ~"
  );
});

test("a home that is only a prefix of another user's is left alone", () => {
  expect(redactDiagnostics("/Users/alicebob/notes", context)).toBe("/Users/alicebob/notes");
});

test("ordinary log lines keep their diagnostic detail", () => {
  const line = "turn 12 ended interrupted after 1834ms (codex, commit 39b0d9c73)";

  expect(redactDiagnostics(line, context)).toBe(line);
});
