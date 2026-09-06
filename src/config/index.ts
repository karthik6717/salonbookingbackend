import 'dotenv/config';

/**
 * Reads an env var, tolerating the two mistakes hosting dashboards invite:
 *
 *   1. Pasting the whole .env line into the VALUE field, so SMTP_HOST ends up
 *      as "SMTP_HOST=smtp.gmail.com". This produced a real production outage —
 *      DNS tried to resolve the literal string "SMTP_HOST=smtp.gmail.com".
 *   2. Wrapping the value in quotes, or leaving stray whitespace.
 *
 * Internal spaces are preserved (Gmail App Passwords contain them).
 */
function readEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;

  let v = raw.trim();
  if (v.startsWith(`${name}=`)) v = v.slice(name.length + 1).trimStart();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1);
  }
  return v;
}

function required(name: string): string {
  const v = readEnv(name);
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function requiredAny(...names: string[]): string {
  for (const name of names) {
    const v = readEnv(name);
    if (v) return v;
  }
  throw new Error(`Missing env var: ${names.join(' or ')}`);
}

function optional(name: string, fallback: string): string {
  const v = readEnv(name);
  return v === undefined || v === '' ? fallback : v;
}

export const config = {
  env: optional('NODE_ENV', 'development'),
  port: parseInt(optional('PORT', '3000'), 10),

  supabase: {
    url: required('SUPABASE_URL'),
    anonKey: required('SUPABASE_ANON_KEY'),
    serviceRoleKey: requiredAny('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY'),
  },

  fast2sms: {
    apiKey: optional('FAST2SMS_API_KEY', ''),
    senderId: optional('FAST2SMS_SENDER_ID', ''),
    route: optional('FAST2SMS_ROUTE', 'q'),
  },

  // Transactional email. Resend's HTTPS API is preferred because Railway
  // blocks outbound SMTP (ports 25/465/587) on Free/Trial/Hobby plans; port
  // 443 is never filtered. SMTP below stays as the local-dev fallback and for
  // hosts that do allow it.
  //
  // `from` MUST be an address on a domain verified in Resend — the same sender
  // already used for Supabase Auth OTP emails.
  resend: {
    apiKey: optional('RESEND_API_KEY', ''),
    from: optional('EMAIL_FROM', ''),
  },

  // Server-side only — these values must never reach the frontend bundle.
  smtp: {
    host: optional('SMTP_HOST', ''),
    port: parseInt(optional('SMTP_PORT', '465'), 10),
    secure: optional('SMTP_SECURE', 'true') === 'true',
    user: optional('SMTP_USER', ''),
    password: optional('SMTP_PASSWORD', ''),
    fromName: optional('SMTP_FROM_NAME', 'Sam Haircut Salon'),
    // LOCAL DEVELOPMENT ONLY. TLS-inspecting antivirus (e.g. Avast Mail Shield)
    // re-signs the SMTP connection with a root Node does not trust, which makes
    // certificate verification fail on the developer's machine. This flag skips
    // that check and is force-disabled when NODE_ENV=production, so it can never
    // weaken a deployed environment. Prefer disabling the AV's mail scanning.
    allowInsecureTls:
      optional('NODE_ENV', 'development') !== 'production' &&
      optional('SMTP_ALLOW_INSECURE_TLS', 'false') === 'true',
  },

  razorpay: {
    keyId: optional('RAZORPAY_KEY_ID', ''),
    keySecret: optional('RAZORPAY_KEY_SECRET', ''),
    webhookSecret: optional('RAZORPAY_WEBHOOK_SECRET', ''),
  },

  allowedOrigins: optional('ALLOWED_ORIGINS', '*')
    .split(',')
    .map((s) => s.trim()),

  otpDevMode: optional('OTP_DEV_MODE', 'false') === 'true',
  otpHashSecret: requiredAny('OTP_HASH_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY'),
};

export const isProd = config.env === 'production';
