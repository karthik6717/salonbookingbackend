import dayjs from 'dayjs';
import { supabase, supabaseAdmin } from '../db/supabase';
import {
  sendEmail,
  isEmailConfigured,
  safeErrorMessage,
  bookingConfirmedHtml,
  bookingConfirmedSubject,
  bookingConfirmedText,
  BookingEmailData,
} from './email.service';

/**
 * Single entry point for booking notifications.
 *
 * Contract: this never throws. A booking that was saved successfully must stay
 * confirmed even if the notification pipeline fails entirely, so every path is
 * caught and recorded rather than propagated.
 *
 * Idempotency comes from two unique indexes:
 *   notifications           UNIQUE (user_id, booking_id, type)
 *   notification_log        UNIQUE (booking_id, type, channel)
 * A repeated call therefore conflicts instead of producing a second email.
 */

export type NotificationType = 'confirmation' | 'reminder' | 'cancellation';
export type Channel = 'EMAIL' | 'IN_APP' | 'SMS';

const IN_APP_TYPE_BOOKING_CONFIRMED = 'BOOKING_CONFIRMED';
const IN_APP_TYPE_ADMIN_NEW_BOOKING = 'ADMIN_NEW_BOOKING';

interface BookingRow {
  id: string;
  user_id: string;
  slot_start: string;
  amount_paise: number | null;
  services?: { name?: string; duration_minutes?: number } | null;
  profiles?: { name?: string | null } | null;
}

function formatAmount(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '—';
  return `₹${Math.round(paise / 100)}`;
}

function shortRef(bookingId: string): string {
  return bookingId.slice(0, 8).toUpperCase();
}

/**
 * Resolves the customer's email. Sign-in is email-OTP via Supabase Auth, so the
 * address lives on auth.users — `profiles` has no email column.
 */
async function resolveUserEmail(userId: string): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error) return null;
    return data.user?.email ?? null;
  } catch {
    return null;
  }
}

/** Records a channel outcome. Conflicts are expected on retries — ignore them. */
async function logChannel(
  bookingId: string,
  type: NotificationType | 'admin_new_booking',
  channel: Channel,
  status: 'sent' | 'failed',
  detail?: string,
  recipient?: string
): Promise<void> {
  try {
    await supabase.from('notification_log').upsert(
      { booking_id: bookingId, type, channel, status, detail: detail ?? null, recipient: recipient ?? null },
      { onConflict: 'booking_id,type,channel' }
    );
  } catch {
    /* logging must never break the caller */
  }
}

/**
 * Inserts an in-app notification. Returns false when one already existed, which
 * is how the caller knows the whole event was already processed.
 */
async function createInAppNotification(input: {
  userId: string;
  bookingId: string;
  type: string;
  title: string;
  message: string;
  data?: Record<string, unknown>;
}): Promise<boolean> {
  const { error } = await supabase.from('notifications').insert({
    user_id: input.userId,
    booking_id: input.bookingId,
    type: input.type,
    title: input.title,
    message: input.message,
    data: input.data ?? null,
  });
  if (!error) return true;
  // 23505 = unique_violation -> already notified for this booking + type.
  if ((error as { code?: string }).code === '23505') return false;
  throw new Error(error.message);
}

async function loadBooking(bookingId: string): Promise<BookingRow | null> {
  const { data, error } = await supabase
    .from('bookings')
    .select('id, user_id, slot_start, amount_paise, services:service_id(name,duration_minutes), profiles:user_id(name)')
    .eq('id', bookingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as unknown as BookingRow;
}

async function notifyAdminsOfNewBooking(booking: BookingRow, customerName: string, serviceName: string) {
  const { data: admins } = await supabase.from('profiles').select('id').eq('role', 'admin');
  if (!admins?.length) return;

  const when = `${dayjs(booking.slot_start).format('DD MMM YYYY')} at ${dayjs(booking.slot_start).format('h:mm A')}`;
  for (const admin of admins) {
    try {
      await createInAppNotification({
        userId: admin.id,
        bookingId: booking.id,
        type: IN_APP_TYPE_ADMIN_NEW_BOOKING,
        title: 'New Booking',
        message: `${customerName} booked ${serviceName} for ${when}.`,
        data: { bookingId: booking.id, serviceName },
      });
    } catch {
      /* one admin failing must not stop the others */
    }
  }
}

/**
 * Fires the BOOKING_CONFIRMED event: in-app notification for the customer,
 * confirmation email, and an in-app alert for admins.
 *
 * Safe to call more than once for the same booking.
 */
export async function notifyBookingConfirmed(bookingId: string): Promise<void> {
  try {
    const booking = await loadBooking(bookingId);
    if (!booking) return;

    const customerName = booking.profiles?.name || 'Customer';
    const serviceName = booking.services?.name || 'Service';
    const start = dayjs(booking.slot_start);
    const date = start.format('DD MMM YYYY');
    const time = start.format('h:mm A');
    const duration = booking.services?.duration_minutes
      ? `${booking.services.duration_minutes} mins`
      : '—';
    const amount = formatAmount(booking.amount_paise);
    const reference = shortRef(booking.id);

    // ---- 1. In-app notification (customer) --------------------------------
    let isNewEvent = true;
    try {
      isNewEvent = await createInAppNotification({
        userId: booking.user_id,
        bookingId: booking.id,
        type: IN_APP_TYPE_BOOKING_CONFIRMED,
        title: 'Booking Confirmed',
        message: `Your appointment for ${serviceName} is confirmed for ${date} at ${time}.`,
        data: { serviceName, date, time, duration, amount, reference },
      });
      if (isNewEvent) {
        await logChannel(booking.id, 'confirmation', 'IN_APP', 'sent');
      }
    } catch (e) {
      await logChannel(booking.id, 'confirmation', 'IN_APP', 'failed', safeErrorMessage(e));
    }

    // Already notified for this booking — stop before re-sending the email.
    if (!isNewEvent) return;

    // ---- 2. Admin in-app alert -------------------------------------------
    try {
      await notifyAdminsOfNewBooking(booking, customerName, serviceName);
    } catch {
      /* non-critical */
    }

    // ---- 3. Confirmation email -------------------------------------------
    if (!isEmailConfigured()) {
      await logChannel(booking.id, 'confirmation', 'EMAIL', 'failed', 'SMTP is not configured');
      return;
    }

    const to = await resolveUserEmail(booking.user_id);
    if (!to) {
      await logChannel(booking.id, 'confirmation', 'EMAIL', 'failed', 'No email address on file');
      return;
    }

    const emailData: BookingEmailData = {
      customerName,
      serviceName,
      date,
      time,
      duration,
      amount,
      reference,
    };

    try {
      await sendEmail({
        to,
        subject: bookingConfirmedSubject(emailData),
        html: bookingConfirmedHtml(emailData),
        text: bookingConfirmedText(emailData),
      });
      await logChannel(booking.id, 'confirmation', 'EMAIL', 'sent', undefined, to);
    } catch (e) {
      // Booking stays confirmed; only the email attempt is marked failed.
      await logChannel(booking.id, 'confirmation', 'EMAIL', 'failed', safeErrorMessage(e), to);
      // eslint-disable-next-line no-console
      console.error('[notify] confirmation email failed for booking', booking.id, safeErrorMessage(e));
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[notify] notifyBookingConfirmed failed', safeErrorMessage(e));
  }
}
