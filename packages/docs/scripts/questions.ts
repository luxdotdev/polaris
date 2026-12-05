/**
 * The section questions' workflow. `status` lists stale sections; `prepare <dir>` writes one input file per page with
 * stale sections, plus prompt.md; `merge <dir>` reads `<dir>/<slug>.json` ({anchor: [questions]}) into questions/.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { readPages, siteOrigin } from "../src/build";
import {
  questionsDir,
  readPageQuestions,
  sectionHash,
  sectionTexts,
  staleSections,
} from "../src/section-questions";

const root = join(import.meta.dirname, "../../..");

const pages = await readPages(join(root, "apps/site/content/docs"), siteOrigin);

const [command = "status", dir = "", flag] = process.argv.slice(2);

const prompt = `You write search questions for one page of the Polaris docs. Read only the page file you are given and
CONTEXT.md (the product's glossary) in the same folder; open no other file and search nothing.

For every section in the page file (each starts with a line "=== section: <anchor>"), write 4 to 8 questions or
search phrases a user would type into the docs search when this section is the answer. Write them as real users do:
- everyday words, short, often lowercase, sometimes a fragment;
- name the problem or goal, not the section's own vocabulary, wherever a user would not know the product's term
  (CONTEXT.md's _Avoid_ words are often what users say instead). For example, in a spreadsheet app's docs, a section
  titled "Export to CSV" might get "save my table for excel" and "download the rows as a file";
- mix how-to, why/what-happened, troubleshooting and "can I…" questions; vary them; no two near-duplicates;
- never copy the heading, and never answer the question.

Write a JSON object to the output path you are given: keys are the anchors exactly as given (the opening section's
anchor is the empty string ""), values are arrays of 4–8 strings. Nothing else in the file.`;

const Written = Schema.Record(Schema.String, Schema.Array(Schema.String));

async function status(): Promise<number> {
  let total = 0;

  for (const page of pages) {
    const stale = staleSections(sectionTexts(page), await readPageQuestions(page.slug));

    for (const entry of stale) console.log(`${entry.slug}#${entry.anchor}: ${entry.reason}`);
    total += stale.length;
  }

  console.log(
    total === 0 ? "Every section's questions are current." : `${total} sections to regenerate.`
  );

  return total;
}

async function prepare(): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "prompt.md"), `${prompt}\n`);
  await writeFile(join(dir, "CONTEXT.md"), await readFile(join(root, "CONTEXT.md"), "utf8"));

  for (const page of pages) {
    const sections = sectionTexts(page);

    const stale = new Set(
      staleSections(sections, await readPageQuestions(page.slug)).map((entry) => entry.anchor)
    );

    const wanted = sections.filter((section) => flag === "--all" || stale.has(section.anchor));

    if (wanted.length === 0) continue;

    const body = wanted.map((section) => `=== section: ${section.anchor}\n\n${section.markdown}\n`);

    await writeFile(join(dir, `${page.slug}.md`), `Page: ${page.title}\n\n${body.join("\n")}`);
    console.log(`${page.slug}.md: ${wanted.length} sections`);
  }
}

async function merge(): Promise<void> {
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".json"))) {
    const slug = file.slice(0, -".json".length);
    const page = pages.find((entry) => entry.slug === slug);

    if (page === undefined) throw new Error(`${file}: no docs page ${slug}`);

    const written = Schema.decodeUnknownSync(Schema.fromJsonString(Written))(
      await readFile(join(dir, file), "utf8")
    );

    const merged = new Map(Object.entries(await readPageQuestions(slug)));

    for (const section of sectionTexts(page)) {
      const questions = written[section.anchor]?.map((q) => q.trim()).filter((q) => q !== "");

      if (questions === undefined) continue;

      if (questions.length < 4 || questions.length > 8)
        throw new Error(`${slug}#${section.anchor}: ${questions.length} questions, want 4–8`);
      merged.set(section.anchor, { hash: sectionHash(section.markdown), questions });
    }

    const ordered = Object.fromEntries(
      sectionTexts(page).flatMap((s) => {
        const entry = merged.get(s.anchor);

        return entry ? [[s.anchor, entry] as const] : [];
      })
    );

    await mkdir(questionsDir, { recursive: true });
    await writeFile(join(questionsDir, file), `${JSON.stringify(ordered, null, 2)}\n`);
    console.log(`${file}: merged`);
  }
}

if (command === "prepare") await prepare();
else if (command === "merge") await merge();
else process.exitCode = (await status()) === 0 ? 0 : 1;
