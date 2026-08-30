import { Router } from 'express';
import { z } from 'zod';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound, conflict } from '../utils/errors';

const router = Router();
router.use(requireAuth);

const addCartItemBody = z.object({
  service_id: z.string().uuid(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('cart_items')
      .select('id, service_id, services:service_id (id, name, description, duration_minutes, price_paise, image_url, is_active)')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);

    return res.json(
      (data ?? []).map((item) => ({
        id: item.id,
        service: item.services,
      }))
    );
  })
);

router.post(
  '/',
  validate(addCartItemBody),
  asyncHandler(async (req, res) => {
    const { service_id } = req.body as z.infer<typeof addCartItemBody>;

    console.log(`[Cart] Adding service_id=${service_id} for user=${req.user?.id}`);
    const { data: service, error: serviceError } = await supabase
      .from('services')
      .select('id, name, description, duration_minutes, price_paise, image_url, is_active')
      .eq('id', service_id)
      .single();
    if (serviceError) throw new Error(serviceError.message);
    if (!service || !service.is_active) throw notFound('Service not found');

    const { data, error } = await supabase
      .from('cart_items')
      .insert({ user_id: req.user!.id, service_id })
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw conflict('Service already in cart');
      }
      throw new Error(error.message);
    }

    return res.status(201).json({ id: data.id, service });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const { data: item, error: selectError } = await supabase
      .from('cart_items')
      .select('id')
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (selectError) throw new Error(selectError.message);
    if (!item) throw notFound('Cart item not found');

    const { error } = await supabase
      .from('cart_items')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) throw new Error(error.message);

    return res.status(204).send();
  })
);

export default router;
