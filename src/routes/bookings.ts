import { Router } from 'express';
import { z } from 'zod';
import Razorpay from 'razorpay';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors';
import { config } from '../config';
import { notifyBookingConfirmed } from '../services/notification.service';

const router = Router();
router.use(requireAuth);

function isRazorpayConfigured() {
  return (
    config.razorpay.keyId.startsWith('rzp_') &&
    Boolean(config.razorpay.keySecret) &&
    !config.razorpay.keyId.includes('xxx') &&
    !config.razorpay.keySecret.toLowerCase().includes('your-razorpay')
  );
}

const razorpay =
  isRazorpayConfigured()
    ? new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret })
    : null;

const createBookingBody = z.object({
  service_id: z.string().uuid(),
  slot_start: z.string().datetime(),
  payment_method: z.enum(['online', 'cash', 'pay_after_service']).optional().default('online'),
});

// POST /api/bookings
router.post(
  '/',
  validate(createBookingBody),
  asyncHandler(async (req, res) => {
    const { service_id, slot_start, payment_method } = req.body as z.infer<typeof createBookingBody>;

    if (new Date(slot_start).getTime() <= Date.now()) {
      throw badRequest('Slot must be in the future');
    }

    // Atomic capacity check via Postgres RPC
    const { data: booking, error } = await supabase.rpc('book_slot', {
      p_user_id: req.user!.id,
      p_service_id: service_id,
      p_slot_start: slot_start,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('SLOT_FULL')) throw conflict('Slot is full');
      if (msg.includes('SLOT_BLOCKED')) throw conflict('Slot is blocked');
      if (msg.includes('SERVICE_NOT_FOUND')) throw notFound('Service not found');
      throw new Error(msg);
    }

    const isPayLater = payment_method === 'cash' || payment_method === 'pay_after_service';

    if (isPayLater) {
      const { data: updated, error: updateError } = await supabase
        .from('bookings')
        .update({
          status: 'confirmed',
          payment_method,
          payment_status: 'pending',
        })
        .eq('id', booking.id)
        .select('*')
        .single();
      if (updateError) throw new Error(updateError.message);
      booking.status = updated.status;
      booking.payment_method = updated.payment_method;
      booking.payment_status = updated.payment_status;
    }

    let razorpayOrder: { id: string; amount: number; currency: string } | null = null;
    if (!isPayLater && razorpay && booking.amount_paise > 0) {
      await supabase
        .from('bookings')
        .update({ payment_method: 'online', payment_status: 'pending' })
        .eq('id', booking.id);

      const order = await razorpay.orders.create({
        amount: booking.amount_paise,
        currency: 'INR',
        receipt: `bk_${booking.id}`,
        notes: { booking_id: booking.id, user_id: req.user!.id },
      });
      await supabase.from('payments').insert({
        booking_id: booking.id,
        razorpay_order_id: order.id,
        amount_paise: booking.amount_paise,
        status: 'created',
      });
      razorpayOrder = { id: order.id, amount: Number(order.amount), currency: order.currency };
    } else if (!isPayLater && booking.amount_paise === 0) {
      // Free service: auto-confirm
      await supabase
        .from('bookings')
        .update({ status: 'confirmed', payment_method: 'online', payment_status: 'not_required' })
        .eq('id', booking.id);
      booking.status = 'confirmed';
      booking.payment_method = 'online';
      booking.payment_status = 'not_required';
    } else if (!isPayLater && !razorpay && booking.amount_paise > 0) {
      const { data: updated, error: updateError } = await supabase
        .from('bookings')
        .update({
          status: 'confirmed',
          payment_method: 'pay_after_service',
          payment_status: 'pending',
        })
        .eq('id', booking.id)
        .select('*')
        .single();
      if (updateError) throw new Error(updateError.message);
      booking.status = updated.status;
      booking.payment_method = updated.payment_method;
      booking.payment_status = updated.payment_status;
    }

    // Booking is saved. Notify only once it is actually confirmed (cash /
    // pay-after-service / free); the online path notifies after payment
    // verification instead. Fire-and-forget: notifyBookingConfirmed never
    // throws, so a mail failure cannot affect this response.
    if (booking.status === 'confirmed') {
      void notifyBookingConfirmed(booking.id);
    }

    return res.status(201).json({
      booking,
      razorpayOrder,
      razorpayKeyId: razorpay ? config.razorpay.keyId : null,
    });
  })
);

// GET /api/bookings/upcoming
router.get(
  '/upcoming',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('bookings')
      .select('*, services:service_id (id, name, image_url)')
      .eq('user_id', req.user!.id)
      .in('status', ['pending_payment', 'confirmed'])
      .gte('slot_start', new Date().toISOString())
      .order('slot_start', { ascending: true });
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

// GET /api/bookings/history
router.get(
  '/history',
  asyncHandler(async (req, res) => {
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('bookings')
      .select('*, services:service_id (id, name, image_url)')
      .eq('user_id', req.user!.id)
      .or(`status.in.(cancelled,completed),slot_start.lt.${nowIso}`)
      .order('slot_start', { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return res.json(data);
  })
);

// GET /api/bookings/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const { data, error } = await supabase
      .from('bookings')
      .select('*, services:service_id (id, name, image_url, duration_minutes)')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw notFound('Booking not found');
    if (data.user_id !== req.user!.id && req.user!.role !== 'admin') throw forbidden();
    return res.json(data);
  })
);

// POST /api/bookings/:id/cancel
router.post(
  '/:id/cancel',
  validate(z.object({ reason: z.string().max(500).optional() })),
  asyncHandler(async (req, res) => {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!booking) throw notFound('Booking not found');
    if (booking.user_id !== req.user!.id && req.user!.role !== 'admin') throw forbidden();

    if (booking.status === 'cancelled') throw badRequest('Already cancelled');
    if (booking.status === 'completed') throw badRequest('Cannot cancel a completed booking');

    const cutoff = new Date(booking.slot_start).getTime() - 2 * 60 * 60 * 1000;
    if (Date.now() > cutoff && req.user!.role !== 'admin') {
      throw badRequest('Cancellation window has closed (2 hours before slot)');
    }

    await supabase
      .from('bookings')
      .update({
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        cancel_reason: (req.body as { reason?: string }).reason ?? null,
      })
      .eq('id', booking.id);

    // Refund if paid
    let refund: unknown = null;
    if (razorpay) {
      const { data: pay } = await supabase
        .from('payments')
        .select('*')
        .eq('booking_id', booking.id)
        .eq('status', 'captured')
        .maybeSingle();
      if (pay?.razorpay_payment_id) {
        refund = await razorpay.payments.refund(pay.razorpay_payment_id, {
          amount: pay.amount_paise,
          notes: { booking_id: booking.id },
        });
        await supabase.from('payments').update({ status: 'refunded' }).eq('id', pay.id);
        await supabase
          .from('bookings')
          .update({ payment_status: 'refunded' })
          .eq('id', booking.id);
      }
    }

    return res.json({ message: 'Cancelled', refund });
  })
);

// POST /api/bookings/:id/reschedule
router.post(
  '/:id/reschedule',
  validate(z.object({ new_slot_start: z.string().datetime() })),
  asyncHandler(async (req, res) => {
    const { new_slot_start } = req.body as { new_slot_start: string };

    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!booking) throw notFound('Booking not found');
    if (booking.user_id !== req.user!.id && req.user!.role !== 'admin') throw forbidden();
    if (!['pending_payment', 'confirmed'].includes(booking.status)) {
      throw badRequest('Only active bookings can be rescheduled');
    }
    if (new Date(new_slot_start).getTime() <= Date.now()) {
      throw badRequest('New slot must be in the future');
    }
    const cutoff = new Date(booking.slot_start).getTime() - 2 * 60 * 60 * 1000;
    if (Date.now() > cutoff && req.user!.role !== 'admin') {
      throw badRequest('Reschedule window has closed (2 hours before slot)');
    }

    // Capacity check for new slot (not transactional — acceptable for reschedule)
    const [{ count }, { data: cfg }, { data: blocked }] = await Promise.all([
      supabase
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('slot_start', new_slot_start)
        .in('status', ['pending_payment', 'confirmed'])
        .neq('id', booking.id),
      supabase.from('shop_config').select('capacity_per_slot').eq('id', 1).single(),
      supabase.from('blocked_slots').select('id').eq('slot_start', new_slot_start).maybeSingle(),
    ]);
    if (blocked) throw conflict('New slot is blocked');
    if ((count ?? 0) >= (cfg?.capacity_per_slot ?? 0)) throw conflict('New slot is full');

    const { data: svc } = await supabase
      .from('services')
      .select('duration_minutes')
      .eq('id', booking.service_id)
      .single();
    const newEnd = new Date(
      new Date(new_slot_start).getTime() + (svc!.duration_minutes as number) * 60 * 1000
    ).toISOString();

    const { data: updated, error: updErr } = await supabase
      .from('bookings')
      .update({ slot_start: new_slot_start, slot_end: newEnd })
      .eq('id', booking.id)
      .select('*')
      .single();
    if (updErr) throw new Error(updErr.message);

    // Drop reminder notification log so a new one will be sent for the new slot
    await supabase
      .from('notification_log')
      .delete()
      .eq('booking_id', booking.id)
      .eq('type', 'reminder');

    return res.json(updated);
  })
);

export default router;
