// The limits and the answer shape of the manual email composers (Leads, Contacts, Get in Touch), shared by the browser and the server.
//
// A send that is refused for a reason the person can act on is RETURNED, never thrown: a production build replaces the message of an error thrown by a Server
// Action with "Minified React error #441", so a thrown "Connect your Gmail account" never reached the person who needed it.

export const EMAIL_SUBJECT_LIMIT = 300;
export const EMAIL_BODY_LIMIT = 20_000;

export type EmailSendAnswer = { ok: true } | { ok: false; error: string };

/** What is wrong with the text before it is sent, or null. */
export function composerProblem(subject: string, body: string): string | null {
  if (!subject.trim() || !body.trim()) return "Subject and message are both required";
  if (subject.trim().length > EMAIL_SUBJECT_LIMIT) return `The subject can be at most ${EMAIL_SUBJECT_LIMIT} characters.`;
  const length = body.trim().length;
  if (length > EMAIL_BODY_LIMIT) {
    return `The message is ${length.toLocaleString("en-US")} characters long and the limit is ${EMAIL_BODY_LIMIT.toLocaleString("en-US")}. Shorten it before sending.`;
  }
  return null;
}
