# Salon Booking Backend - cURL Collection

Replace these placeholders before running:

```text
BASE_URL=http://localhost:3000
ACCESS_TOKEN=<session.access_token from /api/auth/verify-otp>
ADMIN_ACCESS_TOKEN=<session.access_token for a user with role=admin>
SERVICE_ID=<service uuid>
BOOKING_ID=<booking uuid>
PAYMENT_ORDER_ID=<razorpay order id>
PAYMENT_ID=<razorpay payment id>
RAZORPAY_SIGNATURE=<razorpay signature>
BLOCKED_SLOT_ID=<blocked slot uuid>
```

For Windows PowerShell, use `curl.exe` to avoid the `curl` alias.

## Health

```bash
curl -X GET "http://localhost:3000/health"
```

## Auth

### Send OTP

```bash
curl -X POST "http://localhost:3000/api/auth/send-otp" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "+919999999999"
  }'
```

When `OTP_DEV_MODE=true`, the response includes `devOtp`.

### Verify OTP

```bash
curl -X POST "http://localhost:3000/api/auth/verify-otp" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "+919999999999",
    "otp": "123456",
    "name": "Rahul Sharma"
  }'
```

Save `session.access_token` from the response and use it as `<ACCESS_TOKEN>`.

## User

### Get My Profile

```bash
curl -X GET "http://localhost:3000/api/users/me" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Update My Profile

```bash
curl -X PATCH "http://localhost:3000/api/users/me" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Rahul Sharma",
  }'
```

## Services

### List Services

```bash
curl -X GET "http://localhost:3000/api/services"
```

### Get Service By ID

```bash
curl -X GET "http://localhost:3000/api/services/<SERVICE_ID>"
```

## Slots

### Get Available Slots

```bash
curl -X GET "http://localhost:3000/api/slots?service_id=<SERVICE_ID>&date=2026-07-01"
```

Use a future date. The response `slot_start` values are UTC ISO strings.

## Bookings

### Create Booking

```bash
curl -X POST "http://localhost:3000/api/bookings" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "service_id": "<SERVICE_ID>",
    "slot_start": "2026-07-01T05:30:00.000Z",
    "payment_method": "online"
  }'
```

Allowed `payment_method` values:

```text
online
cash
pay_after_service
```

Use `cash` or `pay_after_service` to confirm the booking without creating a Razorpay order.

### Create Booking - Pay Cash After Service

```bash
curl -X POST "http://localhost:3000/api/bookings" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "service_id": "<SERVICE_ID>",
    "slot_start": "2026-07-01T05:30:00.000Z",
    "payment_method": "cash"
  }'
```

### Create Booking - Pay After Service

```bash
curl -X POST "http://localhost:3000/api/bookings" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "service_id": "<SERVICE_ID>",
    "slot_start": "2026-07-01T05:30:00.000Z",
    "payment_method": "pay_after_service"
  }'
```

### Get Upcoming Bookings

```bash
curl -X GET "http://localhost:3000/api/bookings/upcoming" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Get Booking History

```bash
curl -X GET "http://localhost:3000/api/bookings/history" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Get Booking By ID

```bash
curl -X GET "http://localhost:3000/api/bookings/<BOOKING_ID>" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Cancel Booking

```bash
curl -X POST "http://localhost:3000/api/bookings/<BOOKING_ID>/cancel" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "Change of plans"
  }'
```

### Reschedule Booking

```bash
curl -X POST "http://localhost:3000/api/bookings/<BOOKING_ID>/reschedule" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "new_slot_start": "2026-07-02T06:00:00.000Z"
  }'
```

## Payments

### Create Razorpay Order For Existing Booking

```bash
curl -X POST "http://localhost:3000/api/payments/create-order" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "booking_id": "<BOOKING_ID>"
  }'
```

Requires `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env`.

### Verify Payment

```bash
curl -X POST "http://localhost:3000/api/payments/verify" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "razorpay_order_id": "<PAYMENT_ORDER_ID>",
    "razorpay_payment_id": "<PAYMENT_ID>",
    "razorpay_signature": "<RAZORPAY_SIGNATURE>"
  }'
```

### Razorpay Webhook

```bash
curl -X POST "http://localhost:3000/api/payments/webhook" \
  -H "Content-Type: application/json" \
  -H "x-razorpay-signature: <RAZORPAY_WEBHOOK_SIGNATURE>" \
  -d '{
    "event": "payment.captured",
    "payload": {
      "payment": {
        "entity": {
          "id": "<PAYMENT_ID>",
          "order_id": "<PAYMENT_ORDER_ID>"
        }
      }
    }
  }'
```

For real testing, Razorpay generates the webhook signature using `RAZORPAY_WEBHOOK_SECRET`.

## Ratings

### Create Rating

```bash
curl -X POST "http://localhost:3000/api/ratings" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "booking_id": "<BOOKING_ID>",
    "stars": 5,
    "comment": "Great service"
  }'
```

The booking must belong to the logged-in user and have `status=completed`.

### List Ratings For Service

```bash
curl -X GET "http://localhost:3000/api/ratings/service/<SERVICE_ID>"
```

## Admin

Admin endpoints require a Bearer token for a user whose `role` is `admin`.

### Create Service

```bash
curl -X POST "http://localhost:3000/api/admin/services" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Haircut",
    "description": "Classic haircut and styling",
    "duration_minutes": 30,
    "price_paise": 50000,
    "image_url": "https://example.com/haircut.jpg",
    "is_active": true
  }'
```

### Update Service

```bash
curl -X PATCH "http://localhost:3000/api/admin/services/<SERVICE_ID>" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Premium Haircut",
    "description": "Haircut with wash and styling",
    "duration_minutes": 45,
    "price_paise": 75000,
    "image_url": "https://example.com/premium-haircut.jpg",
    "is_active": true
  }'
```

### Deactivate Service

```bash
curl -X DELETE "http://localhost:3000/api/admin/services/<SERVICE_ID>" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### Block Slot

```bash
curl -X POST "http://localhost:3000/api/admin/blocked-slots" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "slot_start": "2026-07-01T05:30:00.000Z",
    "reason": "Shop maintenance"
  }'
```

### Remove Blocked Slot

```bash
curl -X DELETE "http://localhost:3000/api/admin/blocked-slots/<BLOCKED_SLOT_ID>" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### List Admin Bookings

```bash
curl -X GET "http://localhost:3000/api/admin/bookings" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### List Admin Bookings By Date

```bash
curl -X GET "http://localhost:3000/api/admin/bookings?date=2026-07-01" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### List Admin Bookings By Date And Status

```bash
curl -X GET "http://localhost:3000/api/admin/bookings?date=2026-07-01&status=confirmed" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

Allowed status values: `pending_payment`, `confirmed`, `cancelled`, `completed`.

### Mark Booking Complete

```bash
curl -X POST "http://localhost:3000/api/admin/bookings/<BOOKING_ID>/complete" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### Update Shop Config

```bash
curl -X PATCH "http://localhost:3000/api/admin/config" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "open_time": "09:00",
    "close_time": "21:00",
    "slot_minutes": 30,
    "capacity_per_slot": 5,
    "timezone": "Asia/Kolkata"
  }'
```
