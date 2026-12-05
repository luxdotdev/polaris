import type { ReactNode } from "react";
import { DocsSearch } from "../../components/docs/search";
import { Footer } from "../../components/footer";
import { Nav } from "../../components/nav";

/** The docs: the site's nav with search, then each page's own layout, then the site footer. */
export default function DocsLayout({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <Nav search={<DocsSearch variant="bar" />} />
      {children}
      <Footer />
    </>
  );
}
