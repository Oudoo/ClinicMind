import nodemailer from "nodemailer";
import { env } from "@/lib/env";

/**
 * Outbound e-mail for invitation and password-reset links, and notifications.
 *
 * With `SMTP_URL` set, messages go out through nodemailer (any SMTP relay:
 * SES, Postmark, Mailgun, a Google Workspace account…). Without it nothing is
 * sent. In development the message is written to the server log so a local
 * setup still works: copy the link from the log. In production the log gets
 * one line and nothing of the message, because an invitation or a reset link
 * signs its holder in, and a production log is read by more people than the
 * recipient and kept longer than the link lives. Invitation links are also
 * returned to the inviting administrator; a password reset has no other way
 * out, so configure SMTP before offering the reset form to real users.
 */
export type MailKind = "invitation" | "password_reset" | "notification" | "digest";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** What the message is, for the one line logged when it cannot be sent. */
  kind?: MailKind;
}

export interface Mailer {
  readonly name: "smtp" | "console";
  send(message: MailMessage): Promise<void>;
}

const KIND_WORDS: Record<MailKind, string> = {
  invitation: "an invitation",
  password_reset: "a password reset",
  notification: "a notification",
  digest: "a notification digest",
};

/** `a…@domain`: enough to tell an operator whose message it was, not enough to be the address. */
export function maskAddress(address: string): string {
  // Whitespace and control characters go first: the result is written inside one log line.
  const clean = address.replace(/[\s\u0000-\u001f\u007f]/g, "");
  const at = clean.lastIndexOf("@");
  if (at < 1 || at === clean.length - 1) return "…";
  return `${Array.from(clean)[0]}…${clean.slice(at)}`;
}

const consoleMailer: Mailer = {
  name: "console",
  async send(message) {
    if (process.env.NODE_ENV === "production") {
      const what = message.kind ? KIND_WORDS[message.kind] : "a message";
      console.warn(`[mail] SMTP_URL is not configured: ${what} for ${maskAddress(message.to)} was not sent.`);
      return;
    }
    console.info(
      `[mail] (no SMTP_URL configured — message logged, not sent)\n` +
        `  to:      ${message.to}\n` +
        `  subject: ${message.subject}\n` +
        message.text
          .split("\n")
          .map((line) => `  | ${line}`)
          .join("\n"),
    );
  },
};

let cached: Mailer | null = null;

export function mailer(): Mailer {
  if (cached) return cached;
  if (env.SMTP_URL) {
    const transport = nodemailer.createTransport(env.SMTP_URL);
    const from = env.MAIL_FROM ?? "ClinicMind <no-reply@localhost>";
    cached = {
      name: "smtp",
      async send({ to, subject, text }) {
        await transport.sendMail({ from, to, subject, text });
      },
    };
  } else {
    cached = consoleMailer;
  }
  return cached;
}

export async function sendMail(message: MailMessage): Promise<void> {
  await mailer().send(message);
}
