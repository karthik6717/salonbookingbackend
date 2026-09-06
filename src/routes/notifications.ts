import { Router } from 'express';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/errors';

const router = Router();
router.use(requireAuth);

/**
 * All queries are scoped to req.user.id, so a customer can only ever reach
 * their own rows even though the backend uses the service-role key. RLS on the
 * table is the second line of defence for anything hitting Supabase directly.
 */

// GET /api/notifications?limit=&unread_only=
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const limit = Math.min(parseInt(String(req.query.limit ?? '30'), 10) || 30, 100);
    let query = supabase
      .from('notifications')
      .select('id, booking_id, type, title, message, data, is_read, created_at, read_at')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (req.query.unread_only === 'true') query = query.eq('is_read', false);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return res.json(data ?? []);
  })
);

// GET /api/notifications/unread-count
router.get(
  '/unread-count',
  asyncHandler(async (req, res) => {
    const { count, error } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', req.user!.id)
      .eq('is_read', false);
    if (error) throw new Error(error.message);
    return res.json({ count: count ?? 0 });
  })
);

// POST /api/notifications/read-all
router.post(
  '/read-all',
  asyncHandler(async (req, res) => {
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', req.user!.id)
      .eq('is_read', false);
    if (error) throw new Error(error.message);
    return res.json({ message: 'All notifications marked as read' });
  })
);

// POST /api/notifications/:id/read
router.post(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id) // ownership check
      .select('id, is_read, read_at')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw notFound('Notification not found');
    return res.json(data);
  })
);

export default router;
