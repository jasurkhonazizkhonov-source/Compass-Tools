# Public website design system (Concept C — "Enterprise Confidence")

Applies to the pages anyone can open without signing in: `/`, `/features`, `/features/<slug>` (seven pages), `/about`, `/security`, `/contact`,
`/privacy`, `/terms`. It does **not** apply to `/login`, the CRM (`src/app/(crm)`), the customer quote and booking pages (`/quote/...`), or any
other private route. Those keep their own look.

## How it is kept separate from the CRM

| Piece | Where | Why it cannot leak |
|---|---|---|
| Colour utilities `bg-pub-ink`, `text-pub-accent`, `border-pub-line` … | `@theme inline` block in `src/app/globals.css` | New names only (`pub-*`); no existing CRM token is changed. |
| What the themed ones resolve to (`--pub-bg`, `--pub-text` …) | `src/app/(marketing)/public-site.css`, under the `.pub` class | The variables exist only inside the wrapper `div.pub` that `(marketing)/layout.tsx` renders. |
| Display font (Barlow, SIL OFL) | `next/font/google` in `(marketing)/layout.tsx` | Declared in the marketing layout, so the CRM, `/login` and quote pages never request it. Self-hosted by Next at build time. |
| Body font | Geist (already used app-wide) | Unchanged. |

`public-site.css` is plain, **unlayered** CSS. That means it beats Tailwind utilities (which are layered). Do not put `position`, `display` or
spacing on a class there that a component also sets with a utility; keep that file to variables, keyframes and focus colour.

## Tokens

| Token | Value | Use |
|---|---|---|
| `pub-ink` | `#08111f` | Hero, CTA band, header, dark panels |
| `pub-navy` / `pub-navy-2` | `#0d1b30` / `#13253f` | Raised dark panels, the pipeline section |
| `pub-teal` | `#19b9a7` | The one action colour (buttons, markers, connectors). Never used as text on a light surface (2.4:1). |
| `pub-accent` | `#0b7567` light, `#2cc9b6` dark | Teal **as text** on content surfaces (≥ 5:1) |
| `pub-gold` | `#c9a24a` | Hairlines and the top rule of call-outs only. Never text. |
| `pub-bg` / `pub-paper` / `pub-surface` | white / `#f3f6f9` / white (dark: `#0a1424` / `#0d1a2e` / `#101f37`) | Content backgrounds |
| `pub-text` / `pub-muted` / `pub-line` | `#101c2e` / `#526074` / `#dbe3ec` (dark theme remaps all three) | Text and dividers |
| `pub-on-dark`, `-muted`, `-line` | `#e8eef7` / `#9fb2cf` / `#1d3150` | Text and dividers on ink/navy |
| Radii | `rounded-sm` (4–5 px) buttons and tags, `rounded-md` (6 px) cards | Deliberately small: no pill buttons, no large rounded cards |
| Shadows | `shadow-pub-lift` (trust bar, panels), `shadow-pub-card` (card hover) | |
| Display type | `font-display` (Barlow 600/700), uppercase + tracking for labels and buttons | Headings, nav, buttons |
| Container | `max-w-[1180px]`, `px-5 sm:px-8` | `Container` |
| Breakpoints | Tailwind defaults; the header switches to the desktop nav at `lg` (1024 px) | |
| Motion | `--pub-ease` `cubic-bezier(.2,.7,.2,1)`; 160 / 260 / 600 ms | |

A band that is always dark carries the class `pub-on-ink`, which re-points `--pub-text`, `--pub-muted`, `--pub-line`, `--pub-accent` and the
focus colour to their on-dark values, so components inside it need no dark-specific classes.

## Components (`src/components/marketing/`)

All server components unless marked.

| Component | File | Purpose |
|---|---|---|
| `Container`, `Section` (`light`/`paper`/`navy`/`ink`), `SectionHeading`, `Eyebrow` | `public-ui.tsx` | Page structure and headings (`SectionHeading` can render the page `h1` or an `h2`) |
| `ButtonLink`, `buttonClass` (`primary`/`onDark`/`onLight`/`ink`) | `public-ui.tsx` | Every button on the public site; minimum 44 px tall |
| `PageHero` (+ `Breadcrumbs`) | `public-ui.tsx` | The dark band that opens every page. **The only place a page `<h1>` is rendered**, so every page has exactly one (a test enforces it). |
| `FeatureCard`, `InkPanel`, `TrustBar`, `CtaBand` | `public-ui.tsx` | Cards and call-outs |
| `WorkflowRail`, `FlowPath`, `FlowStrip` | `workflow.tsx` | The three workflow illustrations (hero rail, overview path, in-page strip) |
| `LegalDocument`, `LegalSection` | `legal-layout.tsx` | Reading layout with a table of contents. The legal wording stays in the page file; this only controls presentation. |
| `Mock*Panel` | `mock-crm-panel.tsx` | Illustrative panels. Every one is labelled **Sample data**; names, routes and figures are invented. Recipients are names, never address-shaped text (Cloudflare obfuscation, see the file comment). |
| `SiteHeader` → `SiteHeaderClient` (client) | `site-header*.tsx` | Sticky header, accessible Features menu, mobile menu |
| `SiteFooter` | `site-footer.tsx` | Footer with Product / Company / Legal / Access columns |
| `Reveal` (client) | `reveal.tsx` | Scroll-reveal; see Motion |
| `ContactForm` (client) | `contact-form.tsx` | Unchanged logic; only its outer card was moved to the page |

## Motion

* Entrance of the hero text: CSS (`.pub-rise`), opacity + transform only, `animation-fill-mode: both`.
* Scroll reveal (`Reveal`): content is visible by default; the effect hides it only after JavaScript runs, never touches content already on screen
  when the page loads, and changes only opacity/transform (no layout shift). One `IntersectionObserver` per block, disconnected after it fires.
* Workflow connectors: a short glow travels along each connector every 5.5 s (CSS transform only, clipped by its track).
* Header elevation uses an `IntersectionObserver` on a 1 px sentinel: no scroll listener anywhere.
* `prefers-reduced-motion: reduce`: the global rule in `globals.css` collapses transitions and animations, `Reveal` does nothing, and the travelling
  glow is hidden. Everything stays readable and usable.
* No animation library and no new runtime dependency.

## Accessibility notes

* One `h1` per page (in `PageHero`), logical `h2`/`h3` below it; breadcrumbs are an `ol` in a labelled `nav`.
* Keyboard: skip link first; Features menu opens with Enter/Space on its button, closes with Escape (focus returns to the button) or when focus
  leaves; mobile menu is a disclosure (`aria-expanded`, `aria-controls`, Escape closes).
* Focus ring: 2 px, 3:1 or better, colour switched per surface (`--pub-focus`).
* Colour pairs used for text were chosen for ≥ 4.5:1 (see the token table). Gold and bright teal are never used for text on light surfaces.
* The decorative panels are `aria-hidden`; the "Sample data" label is present for sighted users.

## SEO invariants (do not break when editing pages)

Metadata, canonical URLs, JSON-LD, the sitemap and robots rules are produced by `src/lib/marketing/seo.ts`, `src/app/sitemap.ts` and
`src/app/robots.ts` and are not touched by the visual design. A page keeps: one `h1`, its own title and description, a canonical URL on the apex
host, and no address-shaped text. `/login` stays `noindex`. See `docs/OWNER_ACTIONS_AND_DECISIONS.md` section 18.

## Adding or changing a public page

1. Compose it from `PageHero`, `Section`/`Container` and the cards above; do not write a second `h1`.
2. Put copy in `src/lib/marketing/features-data.ts` when it describes a feature, and state only what the product does today.
3. Keep legal wording inside the page file, wrapped in `LegalSection`. A change to the words themselves is a legal change, not a design change.
4. Run `npx vitest run src/app/__tests__/feature-pages.test.ts src/app/__tests__/seo.test.ts` and check the page at 320, 390, 768, 1024 and 1440 px.
