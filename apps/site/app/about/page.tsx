import Content from "../../content/pages/about.mdx";
import { SitePage, sitePageMetadata } from "../../components/site-page";

export const metadata = sitePageMetadata("about");

export default function Page() {
  return (
    <SitePage slug="about">
      <Content />
    </SitePage>
  );
}
