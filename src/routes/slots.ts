import { Router } from 'express';
import { z } from 'zod';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { supabase } from '../db/supabase';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { badRequest, notFound } from '../utils/errors';

dayjs.extend(utc);
dayjs.extend(timezone);

const router = Router();

const slotsQuery = z.object({
  service_id: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
});

// GET /api/slots?service_id=...&date=YYYY-MM-DD
router.get(
  '/',
  validate(slotsQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { service_id, date } = req.query as unknown as z.infer<typeof slotsQuery>;

    const { data: svc } = await supabase
      .from('services')
      .select('id, duration_minutes, is_active')
      .eq('id', service_id)
      .maybeSingle();
    if (!svc || !svc.is_active) throw notFound('Service not found');

    const { data: cfg } = await supabase
      .from('shop_config')
      .select('open_time, close_time, slot_minutes, capacity_per_slot, timezone')
      .eq('id', 1)
      .single();
    if (!cfg) throw new Error('Shop config missing');

    const tz = cfg.timezone || 'Asia/Kolkata';

    // Build slot list in shop's timezone, return UTC ISO strings
    const dayStart = dayjs.tz(`${date} ${cfg.open_time}`, tz);
    const dayEnd = dayjs.tz(`${date} ${cfg.close_time}`, tz);
    if (!dayStart.isValid() || !dayEnd.isValid()) {
      throw badRequest('Invalid date');
    }

    const slots: { slot_start: string }[] = [];
    let cursor = dayStart;
    while (cursor.add(cfg.slot_minutes, 'minute').isBefore(dayEnd) ||
           cursor.add(cfg.slot_minutes, 'minute').isSame(dayEnd)) {
      slots.push({ slot_start: cursor.utc().toISOString() });
      cursor = cursor.add(cfg.slot_minutes, 'minute');
    }
    if (slots.length === 0) return res.json([]);

    const rangeStart = dayStart.utc().toISOString();
    const rangeEnd = dayEnd.utc().toISOString();

    const [{ data: bookings }, { data: blocked }] = await Promise.all([
      supabase
        .from('bookings')
        .select('slot_start, status')
        .gte('slot_start', rangeStart)
        .lt('slot_start', rangeEnd)
        .in('status', ['pending_payment', 'confirmed']),
      supabase
        .from('blocked_slots')
        .select('slot_start')
        .gte('slot_start', rangeStart)
        .lt('slot_start', rangeEnd),
    ]);

    const countMap = new Map<string, number>();
    (bookings ?? []).forEach((b) => {
      const k = new Date(b.slot_start).toISOString();
      countMap.set(k, (countMap.get(k) ?? 0) + 1);
    });
    const blockedSet = new Set((blocked ?? []).map((b) => new Date(b.slot_start).toISOString()));

    const now = Date.now();
    const out = slots.map((s) => {
      const used = countMap.get(s.slot_start) ?? 0;
      const isBlocked = blockedSet.has(s.slot_start);
      const isPast = new Date(s.slot_start).getTime() <= now;
      const available = isBlocked || isPast ? 0 : Math.max(0, cfg.capacity_per_slot - used);
      return {
        slot_start: s.slot_start,
        capacity: cfg.capacity_per_slot,
        booked: used,
        available_count: available,
        blocked: isBlocked,
      };
    });

    return res.json(out);
  })
);

export default router;
