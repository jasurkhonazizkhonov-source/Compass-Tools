import { cn } from "@/lib/utils";

// Fictional, illustrative CRM interface panels for the public marketing
// site — never real customer/business data. All names, routes, and
// figures below are made up for demonstration purposes only, and every
// panel says so ("Sample data"). Concept C styling: navy panels with a
// uppercase panel label, hairline dividers and outlined status tags.
const SAMPLE_ROWS = [
  { name: "J. Alvarez", route: "LAX → CDG", status: "Quoted", tone: "teal" as const },
  { name: "M. Okafor", route: "JFK → NRT", status: "Booked", tone: "solid" as const },
  { name: "S. Kowalski", route: "ORD → LHR", status: "New", tone: "muted" as const },
  { name: "R. Tanaka", route: "SFO → SYD", status: "Signed", tone: "gold" as const },
];

const TAG_TONES: Record<string, string> = {
  teal: "border-pub-teal/60 text-pub-teal",
  solid: "border-pub-teal bg-pub-teal text-pub-ink",
  gold: "border-pub-gold/70 text-pub-gold",
  muted: "border-[#3a4d6c] text-pub-on-dark-muted",
};

function Tag({ tone, children }: { tone: keyof typeof TAG_TONES; children: React.ReactNode }) {
  return <span className={cn("shrink-0 rounded-[2px] border px-2 py-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em]", TAG_TONES[tone])}>{children}</span>;
}

function Panel({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("pub-on-ink overflow-hidden rounded-md border border-pub-on-dark-line bg-pub-navy text-pub-on-dark shadow-pub-lift", className)} aria-hidden>
      <div className="flex items-center justify-between border-b border-pub-on-dark-line bg-pub-ink px-4 py-3">
        <span className="font-display text-xs font-semibold uppercase tracking-[0.16em] text-white">{label}</span>
        <span className="font-display text-[10px] font-semibold uppercase tracking-[0.16em] text-pub-on-dark-muted">Sample data</span>
      </div>
      {children}
    </div>
  );
}

function Rows({ rows }: { rows: { key: string; title: string; sub: string; tag: string; tone: keyof typeof TAG_TONES }[] }) {
  return (
    <div className="divide-y divide-pub-on-dark-line">
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">{row.title}</p>
            <p className="mt-0.5 truncate text-pub-on-dark-muted">{row.sub}</p>
          </div>
          <Tag tone={row.tone}>{row.tag}</Tag>
        </div>
      ))}
    </div>
  );
}

/** A stylized, fictional "Leads" list — used on the homepage and the Lead Management / Customer Management feature pages. */
export function MockLeadsPanel({ className }: { className?: string }) {
  return (
    <Panel label="Leads" className={className}>
      <Rows rows={SAMPLE_ROWS.map((r) => ({ key: r.name, title: r.name, sub: r.route, tag: r.status, tone: r.tone }))} />
    </Panel>
  );
}

/** A stylized, fictional fare-quote card — used on the Quote & Itinerary feature page. */
export function MockQuotePanel({ className }: { className?: string }) {
  return (
    <Panel label="Quote Q-10482" className={className}>
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <p className="font-display text-xs uppercase tracking-[0.16em] text-pub-on-dark-muted">Business · Round trip · 2 adults</p>
          <Tag tone="teal">Sent</Tag>
        </div>
        <div className="flex items-baseline justify-between font-display text-4xl font-semibold text-white sm:text-5xl">
          <span>LAX</span>
          <span aria-hidden className="mx-3 h-px flex-1 bg-gradient-to-r from-pub-teal/0 via-pub-teal to-pub-teal/0" />
          <span>ZRH</span>
        </div>
        <p className="text-sm text-pub-on-dark-muted">Los Angeles (LAX) → Zurich (ZRH)</p>
        <div className="flex items-end justify-between border-t border-pub-on-dark-line pt-4">
          <span className="text-sm text-pub-on-dark-muted">Sample Airlines · Boeing 787 · Nonstop</span>
          <span className="text-right">
            <span className="block text-xs uppercase tracking-[0.14em] text-pub-on-dark-muted">Total fare</span>
            <span className="font-display text-3xl font-semibold text-pub-teal">$4,280.00</span>
          </span>
        </div>
      </div>
    </Panel>
  );
}

/** A stylized, fictional booking status list — used on the Booking Management feature page. */
export function MockBookingPanel({ className }: { className?: string }) {
  return (
    <Panel label="Bookings" className={className}>
      <Rows
        rows={[
          { key: "BK-3041", title: "J. Alvarez", sub: "BK-3041", tag: "Ticketed", tone: "solid" },
          { key: "BK-3042", title: "M. Okafor", sub: "BK-3042", tag: "Charged", tone: "teal" },
          { key: "BK-3039", title: "R. Tanaka", sub: "BK-3039", tag: "Signed", tone: "gold" },
        ]}
      />
    </Panel>
  );
}

/**
 * A stylized, fictional sent-mail log — used on the Email Communication and Automated Follow-Up feature pages. Recipients are shown as
 * NAMES, never as e-mail-shaped text: Cloudflare's e-mail address obfuscation rewrites anything that looks like an address into a link to
 * /cdn-cgi/l/email-protection, which crawlers follow and which answers 404.
 */
export function MockEmailPanel({ className }: { className?: string }) {
  const rows = [
    { to: "J. Alvarez", subject: "Your fare quote — LAX → CDG", when: "2m ago" },
    { to: "M. Okafor", subject: "Booking confirmed — BK-3042", when: "41m ago" },
    { to: "S. Kowalski", subject: "Following up on your inquiry", when: "3h ago" },
  ];
  return (
    <Panel label="Sent mail" className={className}>
      <div className="divide-y divide-pub-on-dark-line">
        {rows.map((row) => (
          <div key={row.subject} className="px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <p className="truncate text-sm font-medium text-white">{row.subject}</p>
              <span className="shrink-0 text-[11px] text-pub-on-dark-muted">{row.when}</span>
            </div>
            <p className="mt-0.5 truncate text-pub-on-dark-muted">To: {row.to}</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** A stylized, fictional dashboard summary strip — used on the homepage and the Sales Visibility feature page. */
export function MockDashboardPanel({ className }: { className?: string }) {
  const stats = [
    { label: "Open leads", value: "24" },
    { label: "Quotes sent (7d)", value: "11" },
    { label: "Booked leads", value: "6" },
  ];
  return (
    <Panel label="Dashboard" className={className}>
      <div className="grid grid-cols-3 divide-x divide-pub-on-dark-line">
        {stats.map((s) => (
          <div key={s.label} className="px-3 py-5 text-center sm:px-4 sm:text-left">
            <p className="font-display text-4xl font-semibold leading-none text-pub-teal sm:text-5xl">{s.value}</p>
            <p className="mt-2 text-[11px] uppercase tracking-[0.12em] text-pub-on-dark-muted">{s.label}</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}
