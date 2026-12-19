import { Children, isValidElement } from "react";
import { Container, PageHero, type Crumb } from "@/components/marketing/public-ui";

/*
 * Reading layout for Privacy and Terms: a dark page header, a table of contents (sticky beside the text on wide screens, a collapsible
 * list above it on small ones) and a comfortable 68-character measure. The legal wording itself is supplied by the page as children; this
 * file only controls presentation.
 */

function slugify(title: string) {
  return title
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

type SectionProps = { title: string; children: React.ReactNode };

/** One headed section of a legal document. The id (and therefore the table-of-contents anchor) is derived from the title. */
export function LegalSection({ title, children }: SectionProps) {
  const id = slugify(title);
  return (
    <section aria-labelledby={id} className="border-t border-pub-line pt-8 first:border-t-0 first:pt-0">
      <h2 id={id} className="font-display text-2xl font-semibold tracking-tight text-pub-text">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-[16.5px] leading-[1.75] text-pub-text/85 [&_a]:font-medium [&_a]:text-pub-accent [&_a]:underline [&_a]:underline-offset-4 [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_strong]:text-pub-text [&_ul]:list-disc [&_ul]:pl-5">
        {children}
      </div>
    </section>
  );
}

export function LegalDocument({
  trail,
  title,
  updated,
  intro,
  children,
}: {
  trail: Crumb[];
  title: string;
  updated: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
}) {
  const sections = Children.toArray(children)
    .filter((c): c is React.ReactElement<SectionProps> => isValidElement(c) && typeof (c.props as Partial<SectionProps>).title === "string")
    .map((c) => ({ id: slugify(c.props.title), title: c.props.title }));

  const tocLinks = (
    <ol className="space-y-0.5">
      {sections.map((s) => (
        <li key={s.id}>
          <a href={`#${s.id}`} className="block min-h-9 rounded-sm py-1.5 pr-2 text-sm leading-snug text-pub-muted transition-colors hover:text-pub-accent">
            {s.title}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <>
      <PageHero trail={trail} title={title} lede={updated} />
      <div className="bg-pub-bg py-12 sm:py-16">
        <Container className="grid gap-10 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-16">
          {/* Small screens: collapsible list above the text. */}
          <details className="rounded-md border border-pub-line bg-pub-paper p-4 lg:hidden">
            <summary className="flex min-h-9 cursor-pointer items-center font-display text-sm font-semibold uppercase tracking-[0.12em] text-pub-text">On this page</summary>
            <nav aria-label="On this page (mobile)" className="mt-3">
              {tocLinks}
            </nav>
          </details>
          {/* Wide screens: sticky list beside the text. */}
          <aside className="hidden lg:block">
            <nav aria-label="On this page" className="pub-toc sticky top-24 max-h-[calc(100dvh-8rem)] overflow-y-auto border-l border-pub-line pl-5">
              <p className="mb-3 font-display text-xs font-semibold uppercase tracking-[0.18em] text-pub-text">On this page</p>
              {tocLinks}
            </nav>
          </aside>
          <article className="pub-prose min-w-0">
            {intro && <div className="mb-10 text-lg leading-relaxed text-pub-text/85">{intro}</div>}
            <div className="space-y-8">{children}</div>
          </article>
        </Container>
      </div>
    </>
  );
}
