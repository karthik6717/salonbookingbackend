# SalonXZ Backend

Node.js + Express + TypeScript + Supabase backend for a single-salon booking app.

## Features

- Phone OTP login via Fast2SMS with Supabase Auth sessions
- Browse services and available slots
- Book a slot with atomic capacity checks
- Cancel or reschedule with a 2-hour cutoff
- Razorpay payment verification, webhook handling, and refunds
- Customer ratings
- Admin APIs for services, blocked slots, daily bookings, and shop config
- SMS reminders via cron
- Render deployment support

## Stack

| Layer | Tech |
|---|---|
| Runtime | Node 20, Express 5, TypeScript |
| DB | Supabase Postgres |
| Auth | Supabase Auth + `profiles` |
| OTP/SMS | Fast2SMS |
| Payments | Razorpay |
| Cron | node-cron |
| Hosting | Render |

## Setup

### 1. Supabase

Create a Supabase project, then run these SQL files in order:

```text
db/migrations/001_init.sql
db/migrations/002_seed.sql
db/migrations/003_supabase_auth_fast2sms.sql
```

From Supabase Project Settings -> API, copy:

```env
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
```

### 2. Fast2SMS

Create a Fast2SMS account and copy the API key:

```env
FAST2SMS_API_KEY=
FAST2SMS_SENDER_ID=
FAST2SMS_ROUTE=q
```

For local development, keep:

```env
OTP_DEV_MODE=true
```

When enabled, OTPs are logged and returned as `devOtp`.

### 3. Razorpay

Use Razorpay test mode during development:

```env
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
```

The webhook endpoint is:

```text
/api/payments/webhook
```

### 4. Local Dev

```bash
cp .env.example .env
npm install
npm run dev
```

On Windows PowerShell, use:

```powershell
npm.cmd run dev
```

Server runs at:

```text
http://localhost:3000
```

Health check:

```text
GET /health
```

### 5. Promote Admin

After the user verifies OTP once:

```sql
UPDATE profiles SET role = 'admin' WHERE phone = '+919999999999';
```

## Auth Flow

1. `POST /api/auth/send-otp` with `{ phone }`
2. User enters OTP
3. `POST /api/auth/verify-otp` with `{ phone, otp }`
4. Backend verifies Fast2SMS OTP
5. Backend creates/fetches Supabase Auth user
6. Backend returns Supabase `session`
7. Client sends `Authorization: Bearer <session.access_token>` to protected APIs

## API Quick Reference

### Auth

| Method | Path | Body |
|---|---|---|
| POST | `/api/auth/send-otp` | `{ phone }` |
| POST | `/api/auth/verify-otp` | `{ phone, otp, name? }` |

### User

| Method | Path |
|---|---|
| GET | `/api/users/me` |
| PATCH | `/api/users/me` |

### Services

| Method | Path |
|---|---|
| GET | `/api/services` |
| GET | `/api/services/:id` |

### Slots

| Method | Path |
|---|---|
| GET | `/api/slots?service_id=...&date=YYYY-MM-DD` |

### Bookings

| Method | Path |
|---|---|
| POST | `/api/bookings` |
| GET | `/api/bookings/upcoming` |
| GET | `/api/bookings/history` |
| GET | `/api/bookings/:id` |
| POST | `/api/bookings/:id/cancel` |
| POST | `/api/bookings/:id/reschedule` |

### Payments

| Method | Path |
|---|---|
| POST | `/api/payments/create-order` |
| POST | `/api/payments/verify` |
| POST | `/api/payments/webhook` |

### Ratings

| Method | Path |
|---|---|
| POST | `/api/ratings` |
| GET | `/api/ratings/service/:serviceId` |

### Admin

| Method | Path |
|---|---|
| POST/PATCH/DELETE | `/api/admin/services` |
| POST/DELETE | `/api/admin/blocked-slots` |
| GET | `/api/admin/bookings?date=...&status=...` |
| POST | `/api/admin/bookings/:id/complete` |
| PATCH | `/api/admin/config` |

## Booking Flow

1. Verify OTP and persist the returned Supabase session on the client.
2. `GET /api/services`
3. `GET /api/slots?service_id=&date=`
4. `POST /api/bookings`
5. Open Razorpay Checkout if `razorpayOrder` is returned.
6. `POST /api/payments/verify`
7. Booking status becomes `confirmed`.

## License

ISC
