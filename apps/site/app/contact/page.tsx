import Content from "../../content/pages/contact.mdx";
import { SitePage, sitePageMetadata } from "../../components/site-page";

export const metadata = sitePageMetadata("contact");

export default function Page() {
  return (
    <SitePage slug="contact">
      <Content />
    </SitePage>
  );
}
