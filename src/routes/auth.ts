import { Router } from 'express';
import { z } from 'zod';
import { supabase, supabaseAnon } from '../db/supabase';
import { sendOtp, verifyOtp } from '../services/fast2sms.service';
import { asyncHandler } from '../utils/asyncHandler';
import { validate } from '../middleware/validate';
import { serverError } from '../utils/errors';

const router = Router();

const phoneSchema = z
  .string()
  .regex(/^\+91[6-9]\d{9}$/, 'Phone must be Indian E.164 format: +91XXXXXXXXXX');

const sendOtpBody = z.object({ phone: phoneSchema });
const verifyOtpBody = z.object({
  phone: phoneSchema,
  otp: z.string().regex(/^\d{6}$/),
  name: z.string().min(1).max(120).optional(),
});

function phoneToSyntheticEmail(phone: string) {
  return `${phone.replace(/^\+/, '').toLowerCase()}@phone.salonxz.local`;
}

async function ensureProfileForAuthUser(params: {
  authUserId: string;
  phone: string;
  name?: string;
}) {
  const { authUserId, phone, name } = params;
  const { data: profileByPhone, error: profileSelectError } = await supabase
    .from('profiles')
    .select('*')
    .eq('phone', phone)
    .maybeSingle();
  if (profileSelectError) throw profileSelectError;

  if (!profileByPhone) {
    const { data, error } = await supabase
      .from('profiles')
      .insert({ id: authUserId, phone, name: name ?? null })
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  if (profileByPhone.id !== authUserId) {
    const { error: bookingUpdateError } = await supabase
      .from('bookings')
      .update({ user_id: authUserId })
      .eq('user_id', profileByPhone.id);
    if (bookingUpdateError) throw bookingUpdateError;

    const { error: ratingUpdateError } = await supabase
      .from('ratings')
      .update({ user_id: authUserId })
      .eq('user_id', profileByPhone.id);
    if (ratingUpdateError) throw ratingUpdateError;

    const { data, error } = await supabase
      .from('profiles')
      .update({ id: authUserId, name: name ?? profileByPhone.name, updated_at: new Date().toISOString() })
      .eq('id', profileByPhone.id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  if (name && name !== profileByPhone.name) {
    const { data, error } = await supabase
      .from('profiles')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', authUserId)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  return profileByPhone;
}

async function createSupabaseSession(phone: string, name?: string) {
  const email = phoneToSyntheticEmail(phone);
  const { data: linkData, error: linkError } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email,
    options: {
      data: {
        phone,
        name: name ?? null,
        auth_provider: 'fast2sms',
      },
    },
  });
  if (linkError || !linkData.properties?.email_otp || !linkData.user) {
    throw linkError ?? serverError('Could not generate Supabase auth link');
  }

  const { data: authData, error: verifyError } = await supabaseAnon.auth.verifyOtp({
    email,
    token: linkData.properties.email_otp,
    type: 'magiclink',
  });
  if (verifyError || !authData.session || !authData.user) {
    throw verifyError ?? serverError('Could not create Supabase session');
  }

  const profile = await ensureProfileForAuthUser({
    authUserId: authData.user.id,
    phone,
    name,
  });

  return { session: authData.session, user: authData.user, profile };
}

// POST /api/auth/send-otp
router.post(
  '/send-otp',
  validate(sendOtpBody),
  asyncHandler(async (req, res) => {
    const { phone } = req.body as z.infer<typeof sendOtpBody>;
    const result = await sendOtp(phone);
    return res.json({
      message: 'OTP sent',
      ...result,
    });
  })
);

// POST /api/auth/verify-otp
router.post(
  '/verify-otp',
  validate(verifyOtpBody),
  asyncHandler(async (req, res) => {
    const { phone, otp, name } = req.body as z.infer<typeof verifyOtpBody>;
    await verifyOtp(phone, otp);
    const { session, user, profile } = await createSupabaseSession(phone, name);

    return res.json({
      session,
      user: {
        id: user.id,
        phone: profile.phone,
        name: profile.name,
        role: profile.role,
      },
    });
  })
);

export default router;
