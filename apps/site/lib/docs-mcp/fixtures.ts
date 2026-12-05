import { loadBundle } from "@polaris/docs";
import { assemble } from "@polaris/docs/build";

/** A small historical release whose instructions differ from the site's current docs. */
export function historical(version = "0.11.9") {
  const pages = [
    {
      slug: "setup",
      title: "Setup",
      description: "Historical setup",
      group: "Start",
      keywords: ["install"],
      url: "https://polaris.lux.dev/docs/setup",
      markdown: "# Setup\n\nInstall Polaris 0.11 using the historical installer.\n",
    },
  ];

  const json = {
    format: 2,
    version,
    commit: "historical-fixture",
    origin: "https://polaris.lux.dev",
    pages,
    ...assemble(pages, "", {}),
  };

  const text = JSON.stringify(json);

  return { text, bundle: loadBundle(text) };
}

export const release = (
  tag: string,
  options: { draft?: boolean; prerelease?: boolean; asset?: boolean } = {}
) => ({
  tag_name: tag,
  draft: options.draft ?? false,
  prerelease: options.prerelease ?? false,
  assets: options.asset === false ? [] : [{ name: "docs-bundle.json" }],
});
