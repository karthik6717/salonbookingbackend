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
let transporterHost: string | null = null;
let transporterCreatedAt = 0;

const HOST_PIN_TTL_MS = 5 * 60 * 1000;

/** Resend (HTTPS) when configured, otherwise SMTP. */
export function emailProvider(): 'resend' | 'smtp' | 'none' {
  if (config.resend.apiKey && config.resend.from) return 'resend';
  if (config.smtp.host && config.smtp.user && config.smtp.password) return 'smtp';
  return 'none';
}

export function isEmailConfigured(): boolean {
  return emailProvider() !== 'none';
}

/** Human-readable provider summary for the boot log. Never includes secrets. */
export function emailProviderSummary(): string {
  switch (emailProvider()) {
    case 'resend':
      return `Resend HTTPS API, from ${config.resend.from}`;
    case 'smtp':
      return `SMTP ${config.smtp.host}:${config.smtp.port} secure=${config.smtp.secure} as ${config.smtp.user}`;
    default:
      return 'not configured';
  }
}

/**
 * Sends via Resend's REST API over HTTPS (port 443), which is unaffected by
 * the SMTP egress blocks imposed by Railway's Free/Trial/Hobby plans.
 * Uses global fetch — no extra dependency.
 */
async function sendViaResend({ to, subject, html, text }: SendEmailInput): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resend.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `${config.smtp.fromName} <${config.resend.from}>`,
      to: [to],
      subject,
      html,
      text,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    // Resend returns { message, name } on error — surface it, it is precise.
    const body = await res.text().catch(() => '');
    let detail = body.slice(0, 200);
    try {
      const parsed = JSON.parse(body) as { message?: string; name?: string };
      if (parsed.message) detail = `${parsed.name ? parsed.name + ': ' : ''}${parsed.message}`;
    } catch {
      /* keep raw body */
    }
    throw new Error(`Resend ${res.status}: ${detail}`);
  }
}

/**
 * Resolves the SMTP host to an IPv4 address.
 *
 * Nodemailer resolves both A and AAAA records and then picks one at RANDOM.
 * On hosts that have an IPv6 interface but no IPv6 route (Render and most
 * container platforms), the IPv6 picks fail with ENETUNREACH — so roughly half
 * of all sends failed intermittently in production while local worked fine.
 *
 * Connecting to a literal IP makes nodemailer skip its own resolution, so we
 * pass `servername` to keep SNI and certificate validation against the real
 * hostname. Returns null on failure, in which case we fall back to the hostname.
 */
async function resolveIpv4(host: string): Promise<string | null> {
  try {
    const { promises: dns } = await import('node:dns');
    // dns.lookup (not resolve4) — it honours the OS resolver, so it works both
    // in containers and on machines whose configured nameserver is a local stub
    // that rejects direct queries.
    const { address } = await dns.lookup(host, { family: 4 });
    return address ?? null;
  } catch {
    return null;
  }
}

/** Drops the cached transport so the next send re-resolves the host. */
function resetTransporter(): void {
  transporter = null;
  transporterHost = null;
}

async function getTransporter(): Promise<Transporter> {
  const expired = Date.now() - transporterCreatedAt > HOST_PIN_TTL_MS;
  if (transporter && !expired) return transporter;
  if (expired) resetTransporter();

  const ipv4 = await resolveIpv4(config.smtp.host);
  transporterHost = ipv4 ?? config.smtp.host;
  transporterCreatedAt = Date.now();

  if (config.smtp.allowInsecureTls) {
    // eslint-disable-next-line no-console
    console.warn(
      '[email] SMTP_ALLOW_INSECURE_TLS is on — TLS certificate verification is DISABLED. Development only.'
    );
  }

  transporter = nodemailer.createTransport({
    host: transporterHost,
    port: config.smtp.port,
    secure: config.smtp.secure,
    // Keep SNI + certificate validation pinned to the real hostname even when
    // `host` above is a literal IPv4 address.
    name: config.smtp.host,
    auth: { user: config.smtp.user, pass: config.smtp.password },
    tls: {
      servername: config.smtp.host,
      ...(config.smtp.allowInsecureTls ? { rejectUnauthorized: false } : {}),
    },
  });

  return transporter;
}

/** Network-level failures worth retrying once against a freshly resolved host. */
function isTransientNetworkError(error: unknown): boolean {
  const code = (error as { code?: string })?.code ?? '';
  return ['ENETUNREACH', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ECONNRESET', 'EPIPE'].includes(code);
}

/** Strips anything credential-shaped before an error reaches a log or the DB. */
export function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  let msg = raw;
  if (config.smtp.password) msg = msg.split(config.smtp.password).join('***');
  if (config.smtp.user) msg = msg.split(config.smtp.user).join('***');
  if (config.resend.apiKey) msg = msg.split(config.resend.apiKey).join('***');
  return msg.slice(0, 500);
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  const provider = emailProvider();
  if (provider === 'none') throw new Error('Email is not configured (set RESEND_API_KEY + EMAIL_FROM, or SMTP_*)');
  if (provider === 'resend') return sendViaResend(input);
  return sendViaSmtp(input);
}

async function sendViaSmtp({ to, subject, html, text }: SendEmailInput): Promise<void> {
  const message = {
    from: `"${config.smtp.fromName}" <${config.smtp.user}>`,
    to,
    subject,
    text,
    html,
  };

  try {
    const t = await getTransporter();
    await t.sendMail(message);
  } catch (error) {
    // A pinned address can go stale or be unroutable — re-resolve once.
    if (!isTransientNetworkError(error)) throw error;
    resetTransporter();
    const t = await getTransporter();
    await t.sendMail(message);
  }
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
