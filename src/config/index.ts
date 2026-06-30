import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}
//comment added
function requiredAny(...names: string[]): string {
  for (const name of names) {
    const v = process.env[name];
    if (v) return v;
  }
  throw new Error(`Missing env var: ${names.join(' or ')}`);
}

function optional(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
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
