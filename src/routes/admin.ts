import { Router } from 'express';
import { z } from 'zod';
import { supabase } from '../db/supabase';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/errors';
import { createServiceImageUploadUrl, IMAGE_MIME_TYPES } from '../services/storage.service';

const router = Router();
router.use(requireAuth, requireAdmin);

// ----- Services -----
const serviceBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  duration_minutes: z.number().int().min(5).max(480),
  price_paise: z.number().int().min(0),
  image_url: z.string().url().optional(),
  is_active: z.boolean().optional(),
});

// Mints a signed upload URL so the admin browser can upload a service image
// straight to Supabase Storage. The service-role key stays on the server.
router.post(
  '/services/image-upload-url',
  validate(
    z.object({
      filename: z.string().min(1).max(200),
      content_type: z.enum(IMAGE_MIME_TYPES),
      service_id: z.string().uuid().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { filename, content_type, service_id } = req.body as {
      filename: string;
      content_type: (typeof IMAGE_MIME_TYPES)[number];
      service_id?: string;
    };
    const upload = await createServiceImageUploadUrl(service_id, filename, content_type);
    return res.status(201).json(upload);
  })
);

router.post(
  '/services',
  validate(serviceBody),
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('services')
      .insert(req.body as object)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return res.status(201).json(data);
  })
);

router.patch(
  '/services/:id',
  validate(serviceBody.partial()),
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('services')
      .update(req.body as object)
      .eq('id', req.params.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

router.delete(
  '/services/:id',
  asyncHandler(async (req, res) => {
    const { error } = await supabase
      .from('services')
      .update({ is_active: false })
      .eq('id', req.params.id);
    if (error) throw new Error(error.message);
    return res.json({ message: 'Deactivated' });
  })
);

// ----- Blocked slots -----
router.post(
  '/blocked-slots',
  validate(z.object({ slot_start: z.string().datetime(), reason: z.string().max(500).optional() })),
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('blocked_slots')
      .insert(req.body as object)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return res.status(201).json(data);
  })
);

router.delete(
  '/blocked-slots/:id',
  asyncHandler(async (req, res) => {
    const { error } = await supabase.from('blocked_slots').delete().eq('id', req.params.id);
    if (error) throw new Error(error.message);
    return res.json({ message: 'Removed' });
  })
);

// ----- Bookings overview -----
router.get(
  '/bookings',
  validate(
    z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      status: z.enum(['pending_payment', 'confirmed', 'cancelled', 'completed']).optional(),
    }),
    'query'
  ),
  asyncHandler(async (req, res) => {
    const { date, status } = req.query as { date?: string; status?: string };
    let q = supabase
      .from('bookings')
      .select('*, profiles:user_id(phone,name), services:service_id(name)')
      .order('slot_start', { ascending: true });
    if (status) q = q.eq('status', status);
    if (date) {
      const start = new Date(`${date}T00:00:00Z`).toISOString();
      const end = new Date(`${date}T23:59:59Z`).toISOString();
      q = q.gte('slot_start', start).lte('slot_start', end);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

router.post(
  '/bookings/:id/complete',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('bookings')
      .update({ status: 'completed' })
      .eq('id', req.params.id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw notFound('Booking not found');
    return res.json(data);
  })
);

// ----- Shop config -----
router.patch(
  '/config',
  validate(
    z.object({
      open_time: z
        .string()
        .regex(/^\d{2}:\d{2}$/)
        .optional(),
      close_time: z
        .string()
        .regex(/^\d{2}:\d{2}$/)
        .optional(),
      slot_minutes: z.number().int().min(5).max(120).optional(),
      capacity_per_slot: z.number().int().min(1).max(50).optional(),
      timezone: z.string().max(64).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('shop_config')
      .update({ ...(req.body as object), updated_at: new Date().toISOString() })
      .eq('id', 1)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

export default router;
