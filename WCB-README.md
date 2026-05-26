# WhatsApp Clinic Bot (WCB)
## Complete Project Delivery

---

## What You're Getting

A **production-grade, multi-tenant WhatsApp appointment system** for private clinics with:

✅ **Deterministic Scheduling Engine** — All business logic (no ML guessing)  
✅ **Multi-Clinic Support** — Strict tenant isolation, single infrastructure  
✅ **LLM Language Layer** — Intent + Hindi/English only (Groq, free tier)  
✅ **Google Calendar Sync** — OAuth-based, auto create/update/delete events  
✅ **Twilio WhatsApp** — Sandbox-tested, production-ready  
✅ **PostgreSQL DB** — Supabase, RLS policies, audit trails  

**Not included:** Payments, SMS, voice, medical advice, AI scheduling

---

## Project Structure

```
WCB/
├── wcb-server.js                    ← Main Express app
├── WCB-TECHNICAL-SPEC.md            ← Complete technical documentation
│
├── engine/
│   └── scheduling-engine.js         ← Deterministic slot logic
│
├── llm/
│   └── groq-llm-wcs.js              ← Language detection, intent extraction
│
├── calendar/
│   └── google-calendar.js           ← OAuth, event sync
│
├── messaging/
│   └── twilio-client.js             ← WhatsApp REST API wrapper
│
├── database/
│   └── schema-wcb.sql               ← PostgreSQL migrations + RLS
│
├── package.json                      ← Dependencies
├── .env.example                      ← Configuration template
└── README.md                         ← This file
```

---

## Core Concepts

### Architecture

```
Patient WhatsApp Message
    ↓ (via Twilio webhook)
Backend: Tenant isolation + language detection
    ↓ (Groq LLM for intent only)
Scheduling Engine: Deterministic availability check
    ↓ (Check DB for booked slots + blocks)
Appointment Create/Update/Delete
    ↓ (Clinic-scoped, all tables)
Google Calendar: OAuth event sync
    ↓
WhatsApp Response
```

### Multi-Tenancy

Every table has `clinic_id`. Every query scoped by it:

```javascript
// ✅ CORRECT
const appt = await db
  .from('appointments')
  .select('*')
  .eq('clinic_id', clinicId)    // ← Always
  .eq('appointment_id', aptId);

// ❌ WRONG
const appt = await db
  .from('appointments')
  .select('*')
  .eq('appointment_id', aptId);  // Leaks across clinics!
```

Row-Level Security (RLS) enforces this at the database layer as a secondary safeguard.

### Deterministic Scheduling

**No ML, no guessing.** Given the same clinic config + date, the system always produces the same slots.

```
Clinic config:
  - Working hours: 09:00 - 18:00
  - Slot duration: 30 min
  - Lunch break: 12:30 - 13:30
  - Working days: Mon-Fri

For 2024-02-15 (Thursday):
  Generate: [09:00, 09:30, 10:00, 10:30, ... 12:00, 12:30 (skipped), 13:00, ... 17:30]
  Remove booked slots
  Remove blocked time
  Return available
```

Logic is 100% transparent & auditable.

---

## Quick Start (30 minutes)

### Prerequisites

- Node.js 18+
- Twilio account (free)
- Supabase account (free)
- Groq API key (free)
- Google OAuth credentials (for Calendar)

### 1. Clone & Install

```bash
git clone <repo>
cd wcb
npm install
```

### 2. Configure

```bash
cp .env.example .env
# Edit .env with:
# - TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM
# - GROQ_API_KEY
# - SUPABASE_URL, SUPABASE_KEY
# - GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI
```

### 3. Database

```bash
# In Supabase SQL Editor:
# 1. Copy database/schema-wcb.sql
# 2. Run all migrations
# 3. Check tables created
```

### 4. Run Server

```bash
node wcb-server.js
# 🚀 WCB Server running on port 3000
```

### 5. Expose Webhook (for local testing)

```bash
ngrok http 3000
# Forwarding https://abc123.ngrok.io -> http://localhost:3000
```

### 6. Configure Twilio

In Twilio Console:
- Messaging → WhatsApp Sandbox → Webhook URL
- Set to: `https://abc123.ngrok.io/webhook`
- Save

### 7. Test

Send WhatsApp message to Twilio number → bot responds!

---

## File Reference

| File | Purpose |
|------|---------|
| **wcb-server.js** | Main Express server, webhook handler, tenant routing, session management |
| **engine/scheduling-engine.js** | Deterministic slot generation, availability checks, conflict detection |
| **llm/groq-llm-wcs.js** | Language detection, intent extraction, field parsing (Groq API) |
| **calendar/google-calendar.js** | OAuth token management, event CRUD, calendar sync |
| **messaging/twilio-client.js** | Twilio REST API wrapper (send text, buttons, lists) |
| **database/schema-wcb.sql** | PostgreSQL schema: 9 tables, indexes, RLS policies |
| **WCB-TECHNICAL-SPEC.md** | Complete technical documentation (read this) |

---

## Key Features

### Patient Interactions

**Book Appointment**
- Patient: "I want to book"
- Bot: Shows available dates (buttons)
- Patient picks date → Bot shows times
- Patient picks time → Bot confirms & creates appointment
- Automatic Google Calendar event

**Reschedule Appointment**
- Patient: "Can I reschedule?"
- Bot: Shows their upcoming appointments
- Patient picks which one
- Bot: Shows available new times
- Patient confirms → appointment updated, calendar updated

**Cancel Appointment**
- Patient: "Cancel my appointment"
- Bot: Shows appointments to cancel
- Patient confirms → appointment deleted, slot freed, calendar event deleted

### Language Support

- Automatic detection: Hindi, English, Hinglish
- Bot responds in patient's language
- Patient preference stored in database

### Multi-Clinic

- Each clinic has unique `bot_phone`
- Same backend serves all clinics
- Complete data isolation via `clinic_id` + RLS
- Each doctor has their own Google Calendar

### Escalation

Triggers when:
- Low confidence intent (LLM)
- Unsupported query
- Database error
- Repeated failure

Action: Notify clinic's support phone, pause automation, let human take over

---

## Data Model (Highlights)

**clinics** — Tenant root  
**doctors** — OAuth tokens, Google Calendar ID  
**patients** — Scoped by clinic + phone, language preference  
**appointments** — Full lifecycle (booking → cancellation)  
**slots** — Generated from clinic config, booked/blocked status  
**blocks** — Doctor's unavailable time (lunch, off, etc.)  
**patient_sessions** — Conversation state (awaiting_date, awaiting_slot, etc.)  
**conversation_logs** — Audit trail (compliance)  
**escalations** — Human intervention tracking  

---

## Security

### Webhook Validation
- HMAC-SHA1 signature verification (Twilio standard)
- Invalid signature → 401 Unauthorized

### Tenant Isolation
- Every query filtered by `clinic_id`
- RLS policies enforced at database layer
- Doctor can only see their own clinic

### Google OAuth
- Tokens stored in database (encrypted in production)
- Auto-refresh on expiry
- Doctor can revoke access anytime

### No Sensitive Data in Logs
- Never log full phone numbers, emails
- Appointment details masked in some logs

---

## Cost Estimate

| Service | Free Tier | After Free | Notes |
|---------|-----------|-----------|-------|
| Supabase | ✅ Yes | $25/mo | 500MB DB |
| Groq | ✅ Yes | $0 | 10k req/day free |
| Twilio (sandbox) | ✅ Yes | $0.0075/msg | Unlimited inbound |
| Twilio (production) | — | $1-20/mo | After sandbox |
| Google Calendar | ✅ Yes | $0 | OAuth is free |
| Hosting (Render) | ✅ Yes | $7/mo | Or Railway |
| **Total** | **$0** | **~$30-50/mo** | Small scale |

---

## Testing Checklist

- [ ] Webhook validates Twilio signature
- [ ] Clinic isolation: can't access other clinic data
- [ ] Language detection works (Hindi/English)
- [ ] Intent routing (book/reschedule/cancel)
- [ ] Slot generation respects breaks
- [ ] Booking creates appointment + calendar event
- [ ] Reschedule frees old slot + updates calendar
- [ ] Cancellation deletes appointment + calendar event
- [ ] Escalation notifies clinic support
- [ ] Conversation logs recorded
- [ ] Session state persists

---

## Production Deployment

### Step 1: Push to GitHub

```bash
git add .
git commit -m "WCB v1"
git push origin main
```

### Step 2: Deploy to Render/Railway

**Render:**
1. Go to render.com
2. Create "Web Service"
3. Connect GitHub repo
4. Set environment variables
5. Deploy (auto from main)

**Railway:**
1. Go to railway.app
2. Create new project
3. Connect GitHub
4. Set environment variables
5. Deploy

### Step 3: Update Twilio

- Change webhook URL from ngrok to your domain
- Upgrade Twilio from sandbox to production
- Update `.env` variables

### Step 4: Enable HTTPS

- Render/Railway provide HTTPS automatically
- Supabase uses HTTPS by default

### Step 5: Monitor

- Check server logs for errors
- Monitor Groq API usage
- Backup Supabase regularly

---

## Troubleshooting

### "Invalid signature"
→ Check TWILIO_AUTH_TOKEN in .env

### "Clinic not found"
→ Sender's phone not registered as bot_phone or patient's clinic

### "No slots available"
→ All slots booked or clinic not operating that day

### "Google Calendar error"
→ Doctor's OAuth token expired or revoked
→ Appointment still created in DB (calendar is best-effort)

### "Groq rate limit"
→ Free tier: 10k/day or ~100 req/min
→ Check usage at console.groq.com

### "RLS policy denied"
→ Doctor auth token not set in Supabase
→ Session auth not configured

---

## Next Steps

1. ✅ Get this running locally (follow Quick Start)
2. ✅ Test with real clinic doctor
3. ✅ Deploy to production (Render/Railway)
4. ✅ Upgrade Twilio from sandbox
5. → Add SMS reminders (V2)
6. → Build clinic dashboard (V2)
7. → Add payments (V3)

---

## Documentation

- **WCB-TECHNICAL-SPEC.md** — Full technical design (read first if you're a developer)
- **database/schema-wcb.sql** — Database migrations with comments
- **engine/scheduling-engine.js** — Deterministic logic (well-commented)
- **This README** — Project overview

---

## Support

**For setup questions:**
→ Check WCB-TECHNICAL-SPEC.md Architecture section

**For code questions:**
→ Check file comments (every function documented)

**For database questions:**
→ Check schema-wcb.sql (migrations are self-documenting)

**For Twilio questions:**
→ https://www.twilio.com/docs/whatsapp

**For Groq questions:**
→ https://console.groq.com/docs

---

## License

MIT

---

**Version:** 1.0 (MVP)  
**Last Updated:** May 2024  
**Status:** Production-Ready for Testing  

**Made for clinics that want simple, deterministic appointment booking.** 🚀

