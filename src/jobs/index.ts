import cron from 'node-cron';
import dayjs from 'dayjs';
import { supabase } from '../db/supabase';
import { sendReminderSms } from '../services/sms';

// Every 5 minutes: send reminders for bookings starting in 55-65 min window
export function startReminderJob() {
  cron.schedule('*/5 * * * *', async () => {
    try {
      const from = new Date(Date.now() + 55 * 60 * 1000).toISOString();
      const to = new Date(Date.now() + 65 * 60 * 1000).toISOString();

      const { data: bookings, error } = await supabase
        .from('bookings')
        .select('id, slot_start, profiles:user_id(phone,name), services:service_id(name)')
        .eq('status', 'confirmed')
        .gte('slot_start', from)
        .lte('slot_start', to);
      if (error) throw error;

      for (const b of bookings ?? []) {
        const { data: already } = await supabase
          .from('notification_log')
          .select('id')
          .eq('booking_id', b.id)
          .eq('type', 'reminder')
          .maybeSingle();
        if (already) continue;

        const phone = (b as any).profiles?.phone;
        const name = (b as any).profiles?.name ?? 'Customer';
        const service = (b as any).services?.name ?? 'Service';
        if (!phone) continue;

        try {
          await sendReminderSms(phone, {
            name,
            service,
            time: dayjs(b.slot_start).format('h:mm A'),
          });
          await supabase.from('notification_log').insert({
            booking_id: b.id,
            type: 'reminder',
            status: 'sent',
          });
        } catch (e) {
          await supabase.from('notification_log').insert({
            booking_id: b.id,
            type: 'reminder',
            status: 'failed',
            detail: String(e),
          });
        }
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[cron:reminder] error', e);
    }
  });
}

// Daily at 00:30: auto-mark past confirmed bookings as completed
export function startAutoCompleteJob() {
  cron.schedule('30 0 * * *', async () => {
    try {
      const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      await supabase
        .from('bookings')
        .update({ status: 'completed' })
        .lt('slot_end', cutoff)
        .eq('status', 'confirmed');
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[cron:autocomplete] error', e);
    }
  });
}

export function startAllJobs() {
  startReminderJob();
  startAutoCompleteJob();
  // eslint-disable-next-line no-console
  console.log('[cron] jobs scheduled');
}
