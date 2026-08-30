import { Router } from 'express';
import { z } from 'zod';
import { supabase, supabaseAnon } from '../db/supabase';
import { /* config removed */ } from '../config';
import { asyncHandler } from '../utils/asyncHandler';
import { validate } from '../middleware/validate';
import { serverError } from '../utils/errors';

const router = Router();

const emailSchema = z.string().email('Please enter a valid email address');

const sendOtpBody = z.object({ email: emailSchema });
const verifyOtpBody = z.object({
  email: emailSchema,
  otp: z.string().regex(/^\d{6}$/),
  name: z.string().min(1).max(120).optional(),
});

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

async function ensureProfileForAuthUser(params: {
  authUserId: string;
  email: string;
  name?: string;
}) {
  const { authUserId, email, name } = params;
  const identifier = normalizeEmail(email);
  const { data: profileByIdentifier, error: profileSelectError } = await supabase
    .from('profiles')
    .select('*')
    .eq('phone', identifier)
    .maybeSingle();
  if (profileSelectError) throw profileSelectError;

  if (!profileByIdentifier) {
    const { data, error } = await supabase
      .from('profiles')
      .insert({ id: authUserId, phone: identifier, name: name ?? null })
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  if (profileByIdentifier.id !== authUserId) {
    const { error: bookingUpdateError } = await supabase
      .from('bookings')
      .update({ user_id: authUserId })
      .eq('user_id', profileByIdentifier.id);
    if (bookingUpdateError) throw bookingUpdateError;

    const { error: ratingUpdateError } = await supabase
      .from('ratings')
      .update({ user_id: authUserId })
      .eq('user_id', profileByIdentifier.id);
    if (ratingUpdateError) throw ratingUpdateError;

    const { data, error } = await supabase
      .from('profiles')
      .update({ id: authUserId, name: name ?? profileByIdentifier.name, updated_at: new Date().toISOString() })
      .eq('id', profileByIdentifier.id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  if (name && name !== profileByIdentifier.name) {
    const { data, error } = await supabase
      .from('profiles')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', authUserId)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  return profileByIdentifier;
}

async function createSupabaseSession(email: string, otp: string, name?: string) {
  const normalizedEmail = normalizeEmail(email);
  const { data: authData, error: verifyError } = await supabaseAnon.auth.verifyOtp({
    email: normalizedEmail,
    token: otp,
    type: 'email',
  });
  if (verifyError || !authData.session || !authData.user) {
    throw verifyError ?? serverError('Could not create Supabase session');
  }

  const profile = await ensureProfileForAuthUser({
    authUserId: authData.user.id,
    email: normalizedEmail,
    name,
  });

  return { session: authData.session, user: authData.user, profile };
}

// dev token helpers live in src/utils/devToken

// POST /api/auth/send-otp
router.post(
  '/send-otp',
  validate(sendOtpBody),
  asyncHandler(async (req, res) => {
    const { email } = req.body as z.infer<typeof sendOtpBody>;
    const normalizedEmail = normalizeEmail(email);
    const { error } = await supabaseAnon.auth.signInWithOtp({
      email: normalizedEmail,
      options: {
        shouldCreateUser: true,
      },
    });

    if (error) throw error;

    return res.json({ message: 'OTP sent', email: normalizedEmail });
  })
);

// POST /api/auth/verify-otp
router.post(
  '/verify-otp',
  validate(verifyOtpBody),
  asyncHandler(async (req, res) => {
    const { email, otp, name } = req.body as z.infer<typeof verifyOtpBody>;

    const { session, user, profile } = await createSupabaseSession(email, otp, name);

    return res.json({
      session,
      user: {
        id: user.id,
        phone: profile.phone,
        name: profile.name,
        role: profile.role,
      },
      needsProfile: !profile.name,
    });
  })
);

export default router;
