import { describe, expect, test } from "bun:test";
import { mdxToMarkdown } from "./mdx";

const origin = "https://polaris.lux.dev";

const sample = `import { ApprovalFlow } from "../../components/docs/diagrams/approval-flow";
export const meta = { draft: true };

Press <Ui>Approve</Ui> or <Kbd>⇧⌘A</Kbd>. See [hosts](/docs/remote-hosts).

{/* a comment for writers */}

| Mode | Choices |
| --- | --- |
| Auto | <Ui>Allow once</Ui>, <Ui>Deny</Ui> |

<ApprovalFlow />

<Steps>
  <Step>Type the value.</Step>
  <Step>Press <Ui>Save securely</Ui>.</Step>
</Steps>

<Terms>
  <Term name="Host">A machine where agents run.</Term>
</Terms>

<Callout kind="caution" title="Use full access with care">
  The agent runs every command without asking.
</Callout>

<Callout>Plain note.</Callout>

<Figure caption="One turn, end to end.">
  <TurnFlow />
</Figure>

\`\`\`ts
import { createPolaris } from "@doellsoftware/polaris-sdk";
const x = <Ui>kept in code</Ui>;
\`\`\`
`;

describe("mdxToMarkdown", () => {
  const markdown = mdxToMarkdown(sample, { origin });

  test("drops imports, exports and expressions outside code", () => {
    expect(markdown).not.toContain("diagrams/approval-flow");
    expect(markdown).not.toContain("draft: true");
    expect(markdown).not.toContain("a comment for writers");
  });

  test("keeps code fences verbatim", () => {
    expect(markdown).toContain(
      '```ts\nimport { createPolaris } from "@doellsoftware/polaris-sdk";\nconst x = <Ui>kept in code</Ui>;\n```'
    );
  });

  test("turns UI labels, keys and site links into Markdown", () => {
    expect(markdown).toContain(
      "Press **Approve** or `⇧⌘A`. See [hosts](https://polaris.lux.dev/docs/remote-hosts)."
    );
  });

  test("keeps tables, with components inside cells converted", () => {
    expect(markdown).toContain("| Auto | **Allow once**, **Deny** |");
  });

  test("numbers each step, including one-line steps", () => {
    expect(markdown).toContain("1. Type the value.\n2. Press **Save securely**.");
  });

  test("lists terms with their names", () => {
    expect(markdown).toContain("- **Host**: A machine where agents run.");
  });

  test("quotes callouts under their title or kind", () => {
    expect(markdown).toContain(
      "> **Use full access with care.** The agent runs every command without asking."
    );
    expect(markdown).toContain("> **Note.** Plain note.");
  });

  test("describes interactive figures, preferring a figure's caption", () => {
    expect(markdown).toContain("_(Interactive figure on the web page: Approval flow.)_");
    expect(markdown).toContain("_Figure: One turn, end to end._");
    expect(markdown).not.toContain("Turn flow");
  });

  test("leaves no JSX outside code", () => {
    const prose = markdown.replace(/```[\s\S]*?```/g, "");

    expect(prose).not.toMatch(/<\/?[A-Za-z]/);
  });
});
