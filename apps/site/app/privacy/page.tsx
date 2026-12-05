import Content from "../../content/pages/privacy.mdx";
import { SitePage, sitePageMetadata } from "../../components/site-page";

export const metadata = sitePageMetadata("privacy");

export default function Page() {
  return (
    <SitePage slug="privacy">
      <Content />
    </SitePage>
  );
}
