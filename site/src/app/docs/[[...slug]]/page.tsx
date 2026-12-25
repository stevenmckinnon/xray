import { DocsMain } from "@/components/DocsMain";
import { DocsToc, DocsTocPopover } from "@/components/DocsToc";
import { shareable } from "@/lib/site";
import { source } from "@/lib/source";
import { getMDXComponents } from "@/components/mdx";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "fumadocs-ui/page";
import { TOCProvider } from "fumadocs-ui/layouts/docs/page/slots/toc";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export default async function Page(props: {
  params: Promise<{ slug?: string[] }>;
}) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const MDX = page.data.body;

  return (
    <DocsPage
      toc={page.data.toc}
      full={page.data.full}
      slots={{
        container: DocsMain,
        toc: { provider: TOCProvider, main: DocsToc, popover: DocsTocPopover },
      }}
      tableOfContent={{
        style: "clerk",
      }}
    >
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents()} />
      </DocsBody>
    </DocsPage>
  );
}

/** Required for `output: 'export'`: every docs URL has to be known at build time. */
export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(props: {
  params: Promise<{ slug?: string[] }>;
}): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const { title, description } = page.data;
  return {
    title,
    ...shareable({
      title: `${title} · xray`,
      description,
      path: page.url,
      type: "article",
    }),
  };
}
