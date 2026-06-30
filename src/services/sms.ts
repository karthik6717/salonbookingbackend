import { sendFast2SmsMessage } from './fast2sms.service';

export async function sendConfirmationSms(
  phone: string,
  vars: { name: string; service: string; time: string }
) {
  return sendFast2SmsMessage(
    phone,
    `Hi ${vars.name}, your ${vars.service} booking is confirmed for ${vars.time}.`
  );
}

export async function sendReminderSms(
  phone: string,
  vars: { name: string; service: string; time: string }
) {
  return sendFast2SmsMessage(
    phone,
    `Hi ${vars.name}, reminder: your ${vars.service} booking starts at ${vars.time}.`
  );
}
