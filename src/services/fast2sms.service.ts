import axios from 'axios';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { config } from '../config';
import { badRequest, serviceUnavailable, tooMany, unauthorized } from '../utils/errors';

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

function otpStoreUnavailable(context: string) {
  return serviceUnavailable(`OTP storage unavailable while ${context}`);
}

async function sendFast2Sms(phone: string, message: string) {
  if (config.otpDevMode || !config.fast2sms.apiKey) {
    // eslint-disable-next-line no-console
    console.log(`[Fast2SMS-DEV] to=${phone} message=${message}`);
    return { dev: true };
  }

  const body: Record<string, string> = {
    route: config.fast2sms.route,
    numbers: normalizeFast2SmsPhone(phone),
    message,
  };

  if (config.fast2sms.senderId) {
    body.sender_id = config.fast2sms.senderId;
  }

  try {
    const response = await axios.post('https://www.fast2sms.com/dev/bulkV2', body, {
      headers: {
        authorization: config.fast2sms.apiKey,
        accept: 'application/json',
        'Content-Type': 'application/json',
      },
      timeout: 10000,
    });

    const payload = response.data as { status?: string | number; message?: string; [key: string]: unknown };
    const isSuccessful = payload?.status === 'success' || payload?.status === 'SUCCESS' || payload?.message === 'SMS sent successfully';

    if (!isSuccessful) {
      throw serviceUnavailable('Fast2SMS rejected the SMS request');
    }

    return payload;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      // eslint-disable-next-line no-console
      console.error('Fast2SMS status:', error.response?.status);
      // eslint-disable-next-line no-console
      console.error('Fast2SMS response:', error.response?.data);
      // eslint-disable-next-line no-console
      console.error('Fast2SMS headers:', error.response?.headers);
    } else {
      // eslint-disable-next-line no-console
      console.error('[fast2sms] delivery failed', error);
    }

    if (error instanceof Error && 'status' in error) {
      throw error;
    }

    const code = error instanceof Error && 'code' in error ? String((error as { code?: string }).code) : '';
    throw serviceUnavailable(
      code === 'ENOTFOUND'
        ? 'Fast2SMS host could not be resolved. Please verify your network or Fast2SMS endpoint access.'
        : 'Fast2SMS is currently unavailable'
    );
  }
}

async function getLatestDbOtp(phone: string) {
  try {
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
  } catch (error) {
    throw otpStoreUnavailable('loading OTP');
  }
}

async function insertDbOtp(record: OtpRecord) {
  try {
    const { error } = await supabase.from('otp_verifications').insert(record);
    if (error) throw error;
  } catch (error) {
    throw otpStoreUnavailable('persisting OTP');
  }
}

async function updateDbRetry(phone: string, createdAt: string, retryCount: number) {
  try {
    const { error } = await supabase
      .from('otp_verifications')
      .update({ retry_count: retryCount })
      .eq('phone', phone)
      .eq('created_at', createdAt);
    if (error) throw error;
  } catch (error) {
    throw otpStoreUnavailable('updating OTP retry count');
  }
}

async function markDbOtpVerified(phone: string, createdAt: string) {
  try {
    const { error } = await supabase
      .from('otp_verifications')
      .update({ verified_at: new Date().toISOString() })
      .eq('phone', phone)
      .eq('created_at', createdAt);
    if (error) throw error;
  } catch (error) {
    throw otpStoreUnavailable('marking OTP as verified');
  }
}

async function assertCanSend(phone: string) {
  try {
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
  } catch (error) {
    if (error instanceof Error && 'status' in error) {
      throw error;
    }
    throw otpStoreUnavailable('checking OTP limits');
  }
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

  await assertCanSend(phone);

  await sendFast2Sms(phone, `Your SalonXZ OTP is ${otp}. It expires in 5 minutes.`);
  await insertDbOtp(record);

  return {
    expiresInSeconds: OTP_TTL_MS / 1000,
    resendCooldownSeconds: RESEND_COOLDOWN_MS / 1000,
    store: 'supabase',
    ...(config.otpDevMode ? { devOtp: otp } : {}),
  };
}

export async function verifyOtp(phone: string, otp: string) {
  const expectedHash = hashOtp(phone, otp);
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
}
