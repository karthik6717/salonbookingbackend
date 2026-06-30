import { Router } from 'express';
import { supabase } from '../db/supabase';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/errors';

const router = Router();

// GET /api/services
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { data, error } = await supabase
      .from('services')
      .select('id, name, description, duration_minutes, price_paise, image_url')
      .eq('is_active', true)
      .order('name');
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

// GET /api/services/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const { data: svc, error } = await supabase
      .from('services')
      .select('id, name, description, duration_minutes, price_paise, image_url, is_active')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!svc || !svc.is_active) throw notFound('Service not found');

    const { data: ratingAgg } = await supabase
      .from('ratings')
      .select('stars')
      .eq('service_id', req.params.id);
    const ratings = ratingAgg ?? [];
    const avg =
      ratings.length === 0
        ? null
        : Number((ratings.reduce((a, r) => a + r.stars, 0) / ratings.length).toFixed(2));

    return res.json({ ...svc, rating_count: ratings.length, rating_avg: avg });
  })
);

export default router;
