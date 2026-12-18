import { GMAIL_PERMISSION_LINES } from "@/lib/gmail-permission-copy";

/**
 * What "Connect Gmail" asks Google for, in plain words, shown BEFORE the person is sent to Google's own consent screen. It states the permissions exactly as the
 * connection requests them (the same list the privacy policy describes) and says what the CRM does not do. It does not hide, soften or pre-empt anything Google
 * itself shows: Google's screen is the authority on consent and is always shown.
 */
export function GmailPermissionsExplainer({ compact = false }: { compact?: boolean }) {
  return (
    <div className="space-y-2 text-left text-sm text-muted-foreground" data-testid="gmail-permissions-explainer">
      <p>Google will ask you to allow Compass Tools to:</p>
      <ul className="list-disc space-y-1 pl-5">
        {GMAIL_PERMISSION_LINES.map((line) => (
          <li key={line.title}>
            <span className="font-medium text-foreground">{line.title}</span>
            {line.optional ? " (optional)" : ""} - {line.why}
          </li>
        ))}
      </ul>
      {!compact && (
        <>
          <p>The CRM never reads the content of your email, your other conversations or your contacts, and it never deletes anything. You can disconnect at any time from the account menu.</p>
          <p>
            While Google&apos;s review of this app is still in progress, Google may show a notice that the app is not verified. Continue only if you started this connection yourself and the address
            Google shows is your own. If you are unsure, ask your administrator first.
          </p>
        </>
      )}
    </div>
  );
}
