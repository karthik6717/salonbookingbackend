import { Router } from 'express';
import { z } from 'zod';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/errors';

const router = Router();

router.use(requireAuth);

router.get(
  '/me',
  asyncHandler(async (req, res) => {
    const { data: user, error } = await supabase
      .from('profiles')
      .select('id, phone, name, role, created_at')
      .eq('id', req.user!.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!user) throw notFound('User not found');
    return res.json(user);
  })
);

const updateMeBody = z.object({
  name: z.string().min(1).max(120).optional(),
});

router.patch(
  '/me',
  validate(updateMeBody),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof updateMeBody>;
    const { data, error } = await supabase
      .from('profiles')
      .update({ ...body, updated_at: new Date().toISOString() })
      .eq('id', req.user!.id)
      .select('id, phone, name, role')
      .single();
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

export default router;
