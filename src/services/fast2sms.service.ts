import axios from 'axios';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { config } from '../config';
import { badRequest, tooMany, unauthorized } from '../utils/errors';

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const DAILY_LIMIT = 5;
const MAX_RETRY_COUNT = 5;

type OtpRecord = {
  phone: string;
  otp_hash: string;
  expires_at: string;
  retry_count: number;
  created_at: string;
  verified_at?: string | null;
};

const memoryOtpStore = new Map<string, OtpRecord[]>();

function normalizeFast2SmsPhone(phone: string) {
  return phone.replace(/^\+91/, '').replace(/^\+/, '');
}

function generateOtp() {
  return crypto.randomInt(100000, 1_000_000).toString();
}

function hashOtp(phone: string, otp: string) {
  return crypto
    .createHmac('sha256', config.otpHashSecret)
    .update(`${phone}:${otp}`)
    .digest('hex');
}

async function sendFast2Sms(phone: string, message: string) {
  if (config.otpDevMode || !config.fast2sms.apiKey) {
    // eslint-disable-next-line no-console
    console.log(`[Fast2SMS-DEV] to=${phone} message=${message}`);
    return { dev: true };
  }

  const body = new URLSearchParams({
    route: config.fast2sms.route,
    numbers: normalizeFast2SmsPhone(phone),
    message,
  });

  if (config.fast2sms.senderId) {
    body.set('sender_id', config.fast2sms.senderId);
  }

  const res = await axios.post('https://www.fast2sms.com/dev/bulkV2', body, {
    headers: {
      authorization: config.fast2sms.apiKey,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    timeout: 10000,
  });
  return res.data;
}

async function getLatestDbOtp(phone: string) {
  const { data, error } = await supabase
    .from('otp_verifications')
    .select('*')
    .eq('phone', phone)
    .is('verified_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as OtpRecord | null;
}

async function insertDbOtp(record: OtpRecord) {
  const { error } = await supabase.from('otp_verifications').insert(record);
  if (error) throw error;
}

async function updateDbRetry(phone: string, createdAt: string, retryCount: number) {
  const { error } = await supabase
    .from('otp_verifications')
    .update({ retry_count: retryCount })
    .eq('phone', phone)
    .eq('created_at', createdAt);
  if (error) throw error;
}

async function markDbOtpVerified(phone: string, createdAt: string) {
  const { error } = await supabase
    .from('otp_verifications')
    .update({ verified_at: new Date().toISOString() })
    .eq('phone', phone)
    .eq('created_at', createdAt);
  if (error) throw error;
}

function getMemoryRecords(phone: string) {
  const records = memoryOtpStore.get(phone) ?? [];
  const validish = records.filter((r) => Date.now() - new Date(r.created_at).getTime() < 24 * 60 * 60 * 1000);
  memoryOtpStore.set(phone, validish);
  return validish;
}

function getLatestMemoryOtp(phone: string) {
  return getMemoryRecords(phone)
    .filter((r) => !r.verified_at)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0] ?? null;
}

async function assertCanSend(phone: string) {
  const sinceCooldown = new Date(Date.now() - RESEND_COOLDOWN_MS).toISOString();
  const sinceDay = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [{ count: recentCount, error: recentError }, { count: dailyCount, error: dailyError }] =
    await Promise.all([
      supabase
        .from('otp_verifications')
        .select('phone', { count: 'exact', head: true })
        .eq('phone', phone)
        .gte('created_at', sinceCooldown),
      supabase
        .from('otp_verifications')
        .select('phone', { count: 'exact', head: true })
        .eq('phone', phone)
        .gte('created_at', sinceDay),
    ]);

  if (recentError || dailyError) throw recentError ?? dailyError;
  if ((recentCount ?? 0) > 0) throw tooMany('Please wait before requesting another OTP');
  if ((dailyCount ?? 0) >= DAILY_LIMIT) throw tooMany('Daily OTP limit reached');
}

function assertCanSendInMemory(phone: string) {
  const records = getMemoryRecords(phone);
  const recent = records.some((r) => Date.now() - new Date(r.created_at).getTime() < RESEND_COOLDOWN_MS);
  if (recent) throw tooMany('Please wait before requesting another OTP');
  if (records.length >= DAILY_LIMIT) throw tooMany('Daily OTP limit reached');
}

export async function sendFast2SmsMessage(phone: string, message: string) {
  return sendFast2Sms(phone, message);
}

export async function sendOtp(phone: string) {
  const otp = generateOtp();
  const now = new Date();
  const record: OtpRecord = {
    phone,
    otp_hash: hashOtp(phone, otp),
    expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
    retry_count: 0,
    created_at: now.toISOString(),
    verified_at: null,
  };

  let usedMemoryFallback = false;
  try {
    await assertCanSend(phone);
    await insertDbOtp(record);
  } catch (e) {
    usedMemoryFallback = true;
    assertCanSendInMemory(phone);
    memoryOtpStore.set(phone, [...getMemoryRecords(phone), record]);
    // eslint-disable-next-line no-console
    console.warn('[otp] using in-memory fallback store', e);
  }

  await sendFast2Sms(phone, `Your SalonXZ OTP is ${otp}. It expires in 5 minutes.`);

  return {
    expiresInSeconds: OTP_TTL_MS / 1000,
    resendCooldownSeconds: RESEND_COOLDOWN_MS / 1000,
    store: usedMemoryFallback ? 'memory' : 'supabase',
    ...(config.otpDevMode ? { devOtp: otp } : {}),
  };
}

export async function verifyOtp(phone: string, otp: string) {
  const expectedHash = hashOtp(phone, otp);

  try {
    const latest = await getLatestDbOtp(phone);
    if (!latest) throw badRequest('No active OTP. Request a new one.');
    if (new Date(latest.expires_at).getTime() < Date.now()) throw badRequest('OTP expired');
    if (latest.retry_count >= MAX_RETRY_COUNT) {
      throw tooMany('Too many failed attempts. Request a new OTP.');
    }
    if (latest.otp_hash !== expectedHash) {
      await updateDbRetry(phone, latest.created_at, latest.retry_count + 1);
      throw unauthorized('Invalid OTP');
    }
    await markDbOtpVerified(phone, latest.created_at);
    return { verified: true };
  } catch (e) {
    const latest = getLatestMemoryOtp(phone);
    if (!latest) throw e;
    if (new Date(latest.expires_at).getTime() < Date.now()) throw badRequest('OTP expired');
    if (latest.retry_count >= MAX_RETRY_COUNT) {
      throw tooMany('Too many failed attempts. Request a new OTP.');
    }
    if (latest.otp_hash !== expectedHash) {
      latest.retry_count += 1;
      throw unauthorized('Invalid OTP');
    }
    latest.verified_at = new Date().toISOString();
    return { verified: true };
  }
}
