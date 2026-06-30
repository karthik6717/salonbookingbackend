import { Router, raw } from 'express';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { supabase } from '../db/supabase';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { badRequest, forbidden, notFound, serverError } from '../utils/errors';
import { config } from '../config';
import { sendConfirmationSms } from '../services/sms';
import dayjs from 'dayjs';

const router = Router();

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

// POST /api/payments/create-order — re-create a Razorpay order for a booking (e.g. retry)
router.post(
  '/create-order',
  requireAuth,
  validate(z.object({ booking_id: z.string().uuid() })),
  asyncHandler(async (req, res) => {
    if (!razorpay) throw serverError('Payments not configured');
    const { booking_id } = req.body as { booking_id: string };

    const { data: booking } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', booking_id)
      .maybeSingle();
    if (!booking) throw notFound('Booking not found');
    if (booking.user_id !== req.user!.id) throw forbidden();
    if (booking.status !== 'pending_payment') throw badRequest('Booking not pending payment');

    const order = await razorpay.orders.create({
      amount: booking.amount_paise,
      currency: 'INR',
      receipt: `bk_${booking.id}`,
      notes: { booking_id: booking.id },
    });
    await supabase.from('payments').insert({
      booking_id: booking.id,
      razorpay_order_id: order.id,
      amount_paise: booking.amount_paise,
      status: 'created',
    });
    return res.json({
      orderId: order.id,
      amount: Number(order.amount),
      currency: order.currency,
      razorpayKeyId: config.razorpay.keyId,
    });
  })
);

// POST /api/payments/verify — called by client after Razorpay checkout success
router.post(
  '/verify',
  requireAuth,
  validate(
    z.object({
      razorpay_order_id: z.string(),
      razorpay_payment_id: z.string(),
      razorpay_signature: z.string(),
    })
  ),
  asyncHandler(async (req, res) => {
    if (!config.razorpay.keySecret) throw serverError('Payments not configured');
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body as {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    };

    const expected = crypto
      .createHmac('sha256', config.razorpay.keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');
    if (expected !== razorpay_signature) throw badRequest('Invalid signature');

    const { data: payment } = await supabase
      .from('payments')
      .select('*')
      .eq('razorpay_order_id', razorpay_order_id)
      .maybeSingle();
    if (!payment) throw notFound('Payment not found');

    await supabase
      .from('payments')
      .update({ razorpay_payment_id, status: 'captured' })
      .eq('id', payment.id);

    const { data: booking } = await supabase
      .from('bookings')
      .update({ status: 'confirmed', payment_method: 'online', payment_status: 'paid' })
      .eq('id', payment.booking_id)
      .select('*, profiles:user_id(phone,name), services:service_id(name)')
      .single();

    // Fire-and-forget confirmation SMS
    if (booking?.profiles?.phone) {
      sendConfirmationSms(booking.profiles.phone, {
        name: booking.profiles.name ?? 'Customer',
        service: booking.services?.name ?? 'Service',
        time: dayjs(booking.slot_start).format('DD MMM, h:mm A'),
      })
        .then(() =>
          supabase.from('notification_log').upsert(
            { booking_id: booking.id, type: 'confirmation', status: 'sent' },
            { onConflict: 'booking_id,type' }
          )
        )
        .catch((e) =>
          supabase.from('notification_log').upsert(
            { booking_id: booking.id, type: 'confirmation', status: 'failed', detail: String(e) },
            { onConflict: 'booking_id,type' }
          )
        );
    }

    return res.json({ message: 'Payment verified', booking });
  })
);

// POST /api/payments/webhook — Razorpay → us. Mounted with raw body in app.ts.
export const webhookRouter = Router();
webhookRouter.post(
  '/webhook',
  raw({ type: '*/*' }),
  asyncHandler(async (req, res) => {
    const signature = req.headers['x-razorpay-signature'] as string | undefined;
    if (!signature || !config.razorpay.webhookSecret) {
      return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Missing signature' } });
    }
    const expected = crypto
      .createHmac('sha256', config.razorpay.webhookSecret)
      .update(req.body as Buffer)
      .digest('hex');
    if (expected !== signature) {
      return res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: 'Invalid signature' } });
    }

    const payload = JSON.parse((req.body as Buffer).toString('utf8'));
    const event = payload.event as string;

    if (event === 'payment.captured' || event === 'payment.authorized') {
      const entity = payload.payload?.payment?.entity;
      if (entity?.order_id) {
        const { data: payment } = await supabase
          .from('payments')
          .select('*')
          .eq('razorpay_order_id', entity.order_id)
          .maybeSingle();
        if (payment && payment.status !== 'captured') {
          await supabase
            .from('payments')
            .update({ razorpay_payment_id: entity.id, status: 'captured' })
            .eq('id', payment.id);
          await supabase
            .from('bookings')
            .update({ status: 'confirmed', payment_method: 'online', payment_status: 'paid' })
            .eq('id', payment.booking_id);
        }
      }
    } else if (event === 'payment.failed') {
      const entity = payload.payload?.payment?.entity;
      if (entity?.order_id) {
        await supabase
          .from('payments')
          .update({ status: 'failed' })
          .eq('razorpay_order_id', entity.order_id);
      }
    } else if (event === 'refund.processed') {
      const entity = payload.payload?.refund?.entity;
      if (entity?.payment_id) {
        const { data: payment } = await supabase
          .from('payments')
          .update({ status: 'refunded' })
          .eq('razorpay_payment_id', entity.payment_id)
          .select('booking_id')
          .maybeSingle();
        if (payment?.booking_id) {
          await supabase
            .from('bookings')
            .update({ payment_status: 'refunded' })
            .eq('id', payment.booking_id);
        }
      }
    }

    return res.json({ received: true });
  })
);

export default router;
