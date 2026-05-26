# WhatsApp Clinic Bot (WCB)
## Technical Specification & Implementation Guide

---

## Executive Summary

WCB is a production-grade, multi-tenant WhatsApp appointment booking system for private clinics. Built on deterministic scheduling logic (no AI guessing) with LLM used *only* for language understanding.

**Core principles:**
- Messaging via Twilio WhatsApp Sandbox
- Deterministic scheduling engine (all business logic)
- LLM for intent/language only (Groq, free tier)
- Multi-clinic support (strict tenant isolation)
- Google Calendar integration (OAuth per doctor)
- PostgreSQL via Supabase

**Design:** All scheduling, conflict detection, availability checks are deterministic rules. LLM only classifies intent and parses fields.

---

## Architecture

### System Flow

```
Patient WhatsApp Message
    ↓
Twilio Webhook (signature validated)
    ↓
Backend: Tenant resolution by clinic_id
    ↓
Groq LLM: Detect language, extract intent
    ↓
Intent Router (book/reschedule/cancel/escalate)
    ↓
Scheduling Engine: Check availability, prevent conflicts
    ↓
Database: Clinic-scoped operations
    ↓
Google Calendar: Auto-create/update/delete events
    ↓
WhatsApp Response (via Twilio)
```

### Components

**1. Twilio Integration**
- WhatsApp Sandbox for testing
- Webhook for inbound messages
- REST API for outbound

**2. Backend (Node.js/Express)**
- Webhook validation (HMAC-SHA1)
- Clinic routing & tenant isolation
- Session management (conversation state)
- Error handling & escalation

**3. Groq LLM**
- Language detection (Hindi/English/Hinglish)
- Intent classification (book/reschedule/cancel)
- Field extraction (dates, names)
- Low confidence → human escalation

**4. Scheduling Engine**
- Slot generation from clinic config
- Availability checks
- Conflict prevention
- Break/block enforcement
- **Completely deterministic** (no ML)

**5. Database (Supabase PostgreSQL)**
- Multi-tenant schema (clinic_id scoping)
- Patient sessions (state persistence)
- Appointment lifecycle (book→reschedule→cancel)
- Conversation logs (compliance)
- Row-level security (RLS) policies

**6. Google Calendar**
- OAuth-based per-doctor access
- Auto-create events on booking
- Auto-update on reschedule
- Auto-delete on cancellation
- Acts as system of record for appointments

---

## Data Model

### Core Tables

**clinics**
- `clinic_id` (PK)
- `name`, `bot_phone`, `human_support_phone`
- `doctor_id` (FK)
- Scoping key for all tenant data

**doctors**
- `doctor_id` (PK)
- `name`, `email`, `phone`
- `google_email`, `google_oauth_token`, `google_calendar_id`

**patients**
- `patient_id` (PK)
- `clinic_id` (FK) — scoped to clinic
- `phone` (E.164), `name`, `language`
- `created_at`, `last_interaction_at`

**appointments**
- `appointment_id` (PK)
- `clinic_id` (FK) — scoped
- `patient_id`, `doctor_id`, `slot_id`
- `scheduled_at`, `status` ('booked'|'cancelled'|'completed')
- `google_event_id` (Calendar sync)

**slots**
- `slot_id` (PK)
- `clinic_id`, `date`, `time_start`, `time_end`
- `status` ('available'|'booked'|'blocked')
- Generated from `clinic_schedule` config

**clinic_schedule**
- `start_time`, `end_time`, `slot_duration_minutes`
- `working_days` (0=Mon, 6=Sun)
- Determines slot generation

**blocks**
- `clinic_id`, `date`, `start_time`, `end_time`
- `reason` (lunch, off, meeting)
- Exclude time from slot availability

**patient_sessions**
- `patient_id`, `clinic_id`
- `state` ('idle'|'awaiting_date'|'awaiting_slot')
- `context` (JSONB) — store intermediate data

**conversation_logs**
- Full audit trail (inbound/outbound)
- Intent, language, timestamp
- For compliance & debugging

### Tenant Isolation

Every query scoped by `clinic_id`:

```sql
-- CORRECT: Scoped by clinic
SELECT * FROM appointments 
WHERE clinic_id = $clinicId AND patient_id = $patientId;

-- WRONG: Not scoped
SELECT * FROM appointments 
WHERE patient_id = $patientId; -- Leaks across clinics!
```

RLS policies enforce this at the database level as a secondary safeguard.

---

## API Surface

### Public Endpoints

**POST /webhook**
- Twilio WhatsApp webhook
- Validates signature (HMAC-SHA1)
- Routes inbound messages

**GET /health**
- Health check

### Clinic Admin Endpoints

**POST /clinic/onboard**
- Initial clinic setup
- Creates clinic + doctor records
- Generates bot phone assignment

**POST /admin/clinic/:clinicId/slots**
- Bulk create slots for a date
- Admin-only (requires auth)
- Example:
  ```json
  POST /admin/clinic/abc-123/slots
  {
    "doctorId": "doc-456",
    "date": "2024-02-15",
    "timeSlots": [
      {"start": "09:00", "end": "09:30"},
      {"start": "10:00", "end": "10:30"}
    ]
  }
  ```

**POST /admin/clinic/:clinicId/config**
- Update working hours, breaks
- Example:
  ```json
  {
    "startTime": "08:30",
    "endTime": "18:00",
    "slotDurationMinutes": 30,
    "workingDays": [0,1,2,3,4],
    "breaks": [
      {"startTime": "12:30", "endTime": "13:30"}
    ]
  }
  ```

### Doctor Endpoints

**GET /doctor/:doctorId/appointments**
- List upcoming appointments
- Filtered by clinic

**GET /doctor/:doctorId/availability**
- Remaining slots for next 7 days

---

## Message Flows

### 1. Patient Books Appointment

```
Patient: "I want to book an appointment"
    ↓
Bot: "What date? [Feb 15] [Feb 16] [Feb 17]"
    ↓
Patient: "Feb 15"
    ↓
Bot: "What time? [09:00] [10:00] [14:00]"
    ↓
Patient: "10:00"
    ↓
Bot: "✅ Confirmed for Feb 15 at 10:00 AM"
    ↓
System: Create appointment, book slot, update Google Calendar
```

### 2. Patient Reschedules

```
Patient: "Can I reschedule?"
    ↓
Bot: "Which appointment? [Feb 15 10:00] [Feb 20 14:00]"
    ↓
Patient: "Feb 15"
    ↓
Bot: "New date? [Feb 16] [Feb 17] [Feb 18]"
    ↓
Patient: "Feb 16"
    ↓
Bot: "New time? [09:00] [10:00] [15:00]"
    ↓
Patient: "10:00"
    ↓
Bot: "✅ Rescheduled to Feb 16 at 10:00 AM"
    ↓
System: Update appointment, free old slot, update Google Calendar
```

### 3. Low Confidence / Escalation

```
Patient: [Ambiguous or unsupported query]
    ↓
LLM: low_confidence intent
    ↓
System: Log escalation, notify clinic support
    ↓
Bot: "Please wait. Clinic team will contact you."
    ↓
Clinic: Human takes over via WhatsApp
```

---

## Scheduling Engine (Deterministic)

**Input:** Clinic config (working hours, slot duration, breaks) + date

**Process:**
1. Validate date is within operating days
2. Generate all potential slots for the day (deterministic)
3. Subtract booked slots (from appointments table)
4. Subtract blocked time (from blocks table)
5. Return available slots

**Example:**

```javascript
const config = {
  startTime: '09:00',
  endTime: '18:00',
  slotDurationMinutes: 30,
  workingDays: [0, 1, 2, 3, 4], // Mon-Fri
  breaks: [{startTime: '12:30', endTime: '13:30'}] // Lunch
};

const availableSlots = scheduler.getAvailableSlots(
  clinicId,
  '2024-02-15',
  config
);

// Returns:
[
  {time_start: '09:00', time_end: '09:30'},
  {time_start: '09:30', time_end: '10:00'},
  // ... (skips lunch break)
  {time_start: '14:00', time_end: '14:30'},
  // ... etc
]
```

**No ML, No Guessing.** Every slot is computed the same way every time.

---

## LLM Integration (Groq)

### Responsibilities

✅ **Allowed:**
- Detect language (Hindi/English/Hinglish)
- Extract intent (book/reschedule/cancel)
- Parse dates, names, phone numbers
- Low-confidence detection

❌ **NOT Allowed:**
- Scheduling decisions
- Slot allocation
- Availability checks
- Confirmation logic
- Any database write

### Intent Classification

```
Message: "I want to book an appointment"
  → Intent: 'book'

Message: "Can I change my time?"
  → Intent: 'reschedule'

Message: "Never mind, cancel that"
  → Intent: 'cancel'

Message: "Tell me about your services"
  → Intent: 'escalate' (unsupported)
```

### Language Detection

```
Message: "नमस्ते, मुझे अपॉइंटमेंट चाहिए"
  → Language: 'hi'
  
Message: "Hi, I need an appointment"
  → Language: 'en'
  
Message: "मुझे 2pm की slot चाहिए"
  → Language: 'hi' (Hinglish)
```

### Cost

**Free tier:** 10k requests/day  
**Usage per interaction:** ~2-3 calls (detect language, extract intent, parse field)  
**Enough for:** 3,000+ patient interactions/day

---

## Multi-Tenancy Security

### Clinic Isolation

Every table has `clinic_id`. Every query filters by `clinic_id`:

```javascript
// BACKEND CODE
const { data: appointment } = await supabase
  .from('appointments')
  .select('*')
  .eq('clinic_id', clinicId)  // ← Always filter
  .eq('appointment_id', appointmentId);
```

### Row-Level Security (RLS)

PostgreSQL policies enforce isolation at the database layer:

```sql
CREATE POLICY clinic_read_own ON appointments
  FOR SELECT
  USING (clinic_id = (
    SELECT clinic_id FROM clinics 
    WHERE doctor_id = auth.uid()
  ));
```

Even if backend code forgets `clinic_id` filter, RLS blocks the query.

### Webhook Validation

All Twilio requests validated with HMAC-SHA1:

```javascript
const signature = crypto
  .createHmac('sha1', TWILIO_AUTH_TOKEN)
  .update(data)
  .digest('Base64');

if (hash !== signature) {
  return res.status(401).json({ error: 'Unauthorized' });
}
```

---

## Google Calendar Integration

### OAuth Flow

1. Doctor authorizes WCB to access their Google Calendar
2. OAuth token stored (encrypted in production)
3. Token refreshed automatically on expiry

### Event Lifecycle

**Booking:**
```
Appointment created in DB
  → Calendar event created (title: "Appointment - Patient Name")
  → event_id stored in appointments table
```

**Reschedule:**
```
Appointment time updated in DB
  → Fetch existing calendar event (by event_id)
  → Update event time
  → Attendees notified automatically
```

**Cancellation:**
```
Appointment status = 'cancelled' in DB
  → Delete calendar event
  → Attendees notified
```

### Sync Fallback

If Google Calendar is unavailable:
- Appointment still creates in database (primary)
- Calendar event skips (non-blocking)
- Logged as warning

Calendar is a convenience, not a bottleneck.

---

## Error Handling & Escalation

### When to Escalate

1. **Low confidence intent** (LLM < 70% confidence)
2. **Unsupported query** (e.g., medical question)
3. **Parsing error** (can't extract date)
4. **Database error** (unexpected, shouldn't happen)
5. **Repeated failure** (3+ attempts)

### Escalation Flow

1. Log escalation in `escalations` table
2. Send SMS to clinic's `human_support_phone`
3. Notify patient: "Please wait, clinic team will contact you"
4. Doctor takes over via WhatsApp

### No Silent Failures

Every error path either:
- Resolves (retry, escalate)
- Or informs patient (& doctor)

Never silently ignores a user message.

---

## Deployment

### Development (Local)

```bash
# Install
npm install

# Environment
cp .env.example .env
# Fill in: TWILIO_*, GROQ_*, SUPABASE_*

# Database
# Run schema-wcb.sql in Supabase SQL Editor

# Server
node wcb-server.js

# Expose webhook
ngrok http 3000
# Update Twilio webhook URL to ngrok URL
```

### Production (Render/Railway)

1. Push code to GitHub
2. Create new Web Service
3. Set environment variables
4. Deploy
5. Update Twilio webhook URL

### Environment Variables

```
TWILIO_ACCOUNT_SID=ACxxxxx
TWILIO_AUTH_TOKEN=token
TWILIO_WHATSAPP_FROM=+1415523XXXX
TWILIO_WEBHOOK_URL=https://your-domain/webhook

GROQ_API_KEY=gsk_xxxxx

SUPABASE_URL=https://xxxxx.supabase.co
SUPABASE_KEY=eyJxxxxx

GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=xxxxx
GOOGLE_REDIRECT_URI=https://your-domain/auth/google/callback

PORT=3000
NODE_ENV=production
```

---

## Testing Checklist

- [ ] Webhook signature validates
- [ ] Clinic isolation works (can't access other clinic's data)
- [ ] Language detection (Hindi/English/Hinglish)
- [ ] Intent routing (book/reschedule/cancel)
- [ ] Slot generation (deterministic, respects breaks)
- [ ] Appointment creation → Calendar event created
- [ ] Rescheduling → Slot freed + Calendar updated
- [ ] Cancellation → Slot freed + Calendar deleted
- [ ] Escalation → Clinic support notified
- [ ] Session state persists across messages
- [ ] Conversation logs recorded

---

## Roadmap

### V1 (MVP - Current)
✅ Book / reschedule / cancel  
✅ Multi-clinic support  
✅ Hindi/English  
✅ Google Calendar sync  

### V2
- [ ] SMS reminders (24h, 1h before)
- [ ] Patient feedback (post-appointment)
- [ ] Clinic dashboard (React)
- [ ] Analytics (bookings, no-shows)

### V3
- [ ] Payment integration (Razorpay)
- [ ] Multiple doctors per clinic
- [ ] Clinic queue management
- [ ] Doctor availability rules (max 3 per hour)

---

## Gotchas & Known Limitations

### Twilio Sandbox
- Limited to ~5 test numbers
- Messages expire after 72h inactivity
- Need to send "join AMAZING" daily if testing

### Google Calendar
- OAuth token expires in ~1h
- Auto-refresh in background
- If doctor revokes access, events fail silently (logged)

### Groq Free Tier
- 10k requests/day
- No SLA (for testing only)
- Rate-limited at ~100 req/min

### Supabase
- RLS can be slow on large tables (>1M rows)
- No built-in sharding (single instance)
- Backup strategy needed

---

## Support & Debugging

### Enable Logging

```javascript
// All operations logged to stdout + conversation_logs table
console.log(`[Tag] Message`);
```

### Check Twilio Webhook

Twilio Console → Phone Numbers → Manage → Messages → Webhook URL  
→ View logs there

### Check Database

Supabase Dashboard → SQL Editor:
```sql
SELECT * FROM conversation_logs 
WHERE clinic_id = 'abc-123' 
ORDER BY timestamp DESC 
LIMIT 20;

SELECT * FROM escalations 
WHERE clinic_id = 'abc-123' AND status = 'pending';
```

### Groq Rate Limits

Check quota at console.groq.com

### Google Calendar Issues

Check OAuth token expiry:
```sql
SELECT doctor_id, google_oauth_token 
FROM doctors 
WHERE google_oauth_token IS NOT NULL;
```

---

**Version:** 1.0 (MVP)  
**Last Updated:** May 2024  
**Status:** Production-Ready for Testing

