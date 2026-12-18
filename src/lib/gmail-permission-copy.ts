// The Gmail permissions the CRM requests, in the words shown to staff before they are sent to Google and repeated in the privacy policy. One list, so the connect screen,
// the policy and the code (GMAIL_CONNECT_SCOPES in server/auth/gmail-oauth-config.ts) cannot drift apart: a test compares them.
export const GMAIL_PERMISSION_LINES = [
  {
    scope: "https://www.googleapis.com/auth/gmail.send",
    title: "Send email on your behalf",
    optional: false,
    why: "quotes and follow-up emails that you choose to send go out from your own Gmail address.",
  },
  {
    scope: "https://www.googleapis.com/auth/gmail.metadata",
    title: "View email message metadata",
    optional: true,
    why: "so the CRM can notice when a customer replies to an email it sent and stop the automatic follow-ups. Only labels and basic headers of the conversations the CRM itself started are read, never the message content.",
  },
] as const;
