import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config';

/**
 * Transactional email over SMTP (Gmail App Password).
 *
 * Credentials come from server-side env vars only and are never logged. If SMTP
 * is not configured the module degrades to a no-op that reports a clear reason,
 * so local development never blocks on mail setup.
 */

let transporter: Transporter | null = null;

export function isEmailConfigured(): boolean {
  return Boolean(config.smtp.host && config.smtp.user && config.smtp.password);
}

function getTransporter(): Transporter {
  if (!transporter) {
    if (config.smtp.allowInsecureTls) {
      // eslint-disable-next-line no-console
      console.warn(
        '[email] SMTP_ALLOW_INSECURE_TLS is on — TLS certificate verification is DISABLED. Development only.'
      );
    }
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: config.smtp.user, pass: config.smtp.password },
      ...(config.smtp.allowInsecureTls ? { tls: { rejectUnauthorized: false } } : {}),
    });
  }
  return transporter;
}

/** Strips anything credential-shaped before an error reaches a log or the DB. */
export function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  let msg = raw;
  if (config.smtp.password) msg = msg.split(config.smtp.password).join('***');
  if (config.smtp.user) msg = msg.split(config.smtp.user).join('***');
  return msg.slice(0, 500);
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendEmail({ to, subject, html, text }: SendEmailInput): Promise<void> {
  if (!isEmailConfigured()) throw new Error('SMTP is not configured');
  await getTransporter().sendMail({
    from: `"${config.smtp.fromName}" <${config.smtp.user}>`,
    to,
    subject,
    text,
    html,
  });
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const CREAM = '#F8F5F1';
const BROWN = '#7B5B46';
const CHARCOAL = '#2D2926';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface BookingEmailData {
  customerName: string;
  serviceName: string;
  date: string;
  time: string;
  duration: string;
  amount: string;
  reference: string;
}

export function bookingConfirmedSubject(d: BookingEmailData): string {
  return `${config.smtp.fromName} Booking Confirmed — ${d.date} at ${d.time}`;
}

export function bookingConfirmedText(d: BookingEmailData): string {
  return [
    `Hello ${d.customerName},`,
    '',
    `Your ${config.smtp.fromName} appointment has been successfully confirmed.`,
    '',
    'BOOKING DETAILS',
    `Service: ${d.serviceName}`,
    `Date: ${d.date}`,
    `Time: ${d.time}`,
    `Duration: ${d.duration}`,
    `Amount: ${d.amount}`,
    `Booking Reference: ${d.reference}`,
    '',
    `Thank you for choosing ${config.smtp.fromName}.`,
    'We look forward to seeing you.',
  ].join('\n');
}

export function bookingConfirmedHtml(d: BookingEmailData): string {
  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:10px 0;color:#6B5B50;font-size:14px;">${escapeHtml(label)}</td>
      <td style="padding:10px 0;color:${CHARCOAL};font-size:14px;font-weight:600;text-align:right;">${escapeHtml(value)}</td>
    </tr>`;

  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:${CREAM};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CREAM};padding:24px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
               style="max-width:520px;background:#FFFFFF;border:1px solid rgba(123,91,70,0.15);border-radius:16px;padding:28px;font-family:Helvetica,Arial,sans-serif;">
          <tr><td style="padding-bottom:4px;color:${BROWN};font-size:13px;letter-spacing:2px;text-transform:uppercase;">
            ${escapeHtml(config.smtp.fromName)}
          </td></tr>
          <tr><td style="padding-bottom:16px;color:${CHARCOAL};font-size:24px;font-weight:700;">
            Booking Confirmed
          </td></tr>
          <tr><td style="padding-bottom:8px;color:${CHARCOAL};font-size:15px;">
            Hello ${escapeHtml(d.customerName)},
          </td></tr>
          <tr><td style="padding-bottom:20px;color:#6B5B50;font-size:15px;line-height:1.5;">
            Your appointment has been successfully confirmed.
          </td></tr>
          <tr><td>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                   style="border-top:1px solid rgba(123,91,70,0.15);border-bottom:1px solid rgba(123,91,70,0.15);">
              ${row('Service', d.serviceName)}
              ${row('Date', d.date)}
              ${row('Time', d.time)}
              ${row('Duration', d.duration)}
              ${row('Amount', d.amount)}
              ${row('Booking Reference', d.reference)}
            </table>
          </td></tr>
          <tr><td style="padding-top:22px;color:#6B5B50;font-size:14px;line-height:1.6;">
            Thank you for choosing ${escapeHtml(config.smtp.fromName)}.<br />We look forward to seeing you.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}
