import { Router } from 'express';
import { z } from 'zod';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { badRequest, forbidden, notFound } from '../utils/errors';

const router = Router();

// POST /api/ratings
router.post(
  '/',
  requireAuth,
  validate(
    z.object({
      booking_id: z.string().uuid(),
      stars: z.number().int().min(1).max(5),
      comment: z.string().max(1000).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { booking_id, stars, comment } = req.body as {
      booking_id: string;
      stars: number;
      comment?: string;
    };

    const { data: booking } = await supabase
      .from('bookings')
      .select('id, user_id, service_id, status')
      .eq('id', booking_id)
      .maybeSingle();
    if (!booking) throw notFound('Booking not found');
    if (booking.user_id !== req.user!.id) throw forbidden();
    if (booking.status !== 'completed') throw badRequest('Can only rate completed bookings');

    const { data, error } = await supabase
      .from('ratings')
      .insert({
        booking_id,
        user_id: req.user!.id,
        service_id: booking.service_id,
        stars,
        comment: comment ?? null,
      })
      .select('*')
      .single();
    if (error) {
      if (error.code === '23505') throw badRequest('Already rated');
      throw new Error(error.message);
    }
    return res.status(201).json(data);
  })
);

// GET /api/ratings/service/:serviceId — public list
router.get(
  '/service/:serviceId',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('ratings')
      .select('id, stars, comment, created_at')
      .eq('service_id', req.params.serviceId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

export default router;
