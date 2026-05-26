-- WhatsApp Clinic Bot (WCB) - PostgreSQL Schema
-- All tables scoped by clinic_id for multi-tenancy
-- Run in Supabase SQL Editor

-- ============================================
-- CORE TABLES
-- ============================================

-- Clinics (tenants)
CREATE TABLE clinics (
  clinic_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  doctor_id UUID NOT NULL, -- Link to doctor
  bot_phone TEXT NOT NULL UNIQUE,
  human_support_phone TEXT,
  timezone TEXT DEFAULT 'Asia/Kolkata',
  created_at TIMESTAMP DEFAULT NOW()
);

-- Doctors (typically 1 per clinic, but supports multiple)
CREATE TABLE doctors (
  doctor_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  phone TEXT,
  google_email TEXT, -- For Calendar API
  google_oauth_token TEXT, -- OAuth token (encrypted in production)
  google_calendar_id TEXT, -- Calendar ID to sync to
  created_at TIMESTAMP DEFAULT NOW()
);

-- Clinic Schedule Configuration
CREATE TABLE clinic_schedule (
  schedule_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  -- Working hours
  start_time TIME NOT NULL DEFAULT '09:00',
  end_time TIME NOT NULL DEFAULT '18:00',
  -- Slot duration in minutes
  slot_duration_minutes INTEGER DEFAULT 30,
  -- Working days (0=Mon, 1=Tue, ..., 6=Sun)
  working_days INTEGER[] DEFAULT ARRAY[0,1,2,3,4],
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Breaks/unavailable periods (lunch, off days, etc.)
CREATE TABLE blocks (
  block_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  reason TEXT, -- 'lunch', 'off', 'meeting', etc.
  created_at TIMESTAMP DEFAULT NOW()
);

-- Available Slots (pre-generated or on-demand)
CREATE TABLE slots (
  slot_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  doctor_id UUID NOT NULL REFERENCES doctors(doctor_id),
  date DATE NOT NULL,
  time_start TIME NOT NULL,
  time_end TIME NOT NULL,
  status TEXT DEFAULT 'available', -- 'available', 'booked', 'blocked'
  appointment_id UUID, -- Link to appointment if booked
  created_at TIMESTAMP DEFAULT NOW(),
  CONSTRAINT unique_slot UNIQUE(clinic_id, date, time_start, time_end)
);

-- Patients
CREATE TABLE patients (
  patient_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  phone TEXT NOT NULL, -- E.164 format: +919876543210
  name TEXT,
  email TEXT,
  language TEXT DEFAULT 'en', -- 'en' or 'hi'
  created_at TIMESTAMP DEFAULT NOW(),
  last_interaction_at TIMESTAMP,
  CONSTRAINT unique_patient UNIQUE(clinic_id, phone)
);

-- Appointments (bookings)
CREATE TABLE appointments (
  appointment_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  patient_id UUID NOT NULL REFERENCES patients(patient_id),
  doctor_id UUID NOT NULL REFERENCES doctors(doctor_id),
  slot_id UUID REFERENCES slots(slot_id),
  scheduled_at TIMESTAMP NOT NULL,
  status TEXT DEFAULT 'booked', -- 'booked', 'completed', 'cancelled', 'no_show'
  notes TEXT,
  google_event_id TEXT, -- Calendar event ID for sync
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- ============================================
-- SESSION & CONVERSATION STATE
-- ============================================

-- Patient conversation sessions
CREATE TABLE patient_sessions (
  session_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  patient_id UUID NOT NULL REFERENCES patients(patient_id),
  state TEXT DEFAULT 'idle', -- 'idle', 'awaiting_date', 'awaiting_slot', 'awaiting_confirmation'
  language TEXT DEFAULT 'en',
  context JSONB DEFAULT '{}', -- Store session-specific data (selected date, etc.)
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Conversation logs (for debugging, compliance)
CREATE TABLE conversation_logs (
  log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  patient_id UUID REFERENCES patients(patient_id),
  direction TEXT NOT NULL, -- 'inbound' | 'outbound'
  message_text TEXT,
  message_type TEXT, -- 'text', 'button', 'list', 'image'
  intent TEXT, -- Detected intent
  language TEXT,
  timestamp TIMESTAMP DEFAULT NOW()
);

-- Escalations (when human intervention needed)
CREATE TABLE escalations (
  escalation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(clinic_id),
  patient_phone TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT DEFAULT 'pending', -- 'pending', 'resolved', 'ignored'
  created_at TIMESTAMP DEFAULT NOW(),
  resolved_at TIMESTAMP
);

-- ============================================
-- INDEXES
-- ============================================

-- Clinic isolation
CREATE INDEX idx_appointments_clinic_date ON appointments(clinic_id, scheduled_at);
CREATE INDEX idx_slots_clinic_date ON slots(clinic_id, date);
CREATE INDEX idx_patients_clinic_phone ON patients(clinic_id, phone);
CREATE INDEX idx_blocks_clinic_date ON blocks(clinic_id, date);

-- Lookups
CREATE INDEX idx_appointments_patient ON appointments(patient_id);
CREATE INDEX idx_appointments_status ON appointments(status);
CREATE INDEX idx_slots_status ON slots(status);
CREATE INDEX idx_sessions_patient ON patient_sessions(patient_id);
CREATE INDEX idx_logs_clinic ON conversation_logs(clinic_id);

-- ============================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================

-- Enable RLS
ALTER TABLE clinics ENABLE ROW LEVEL SECURITY;
ALTER TABLE patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE escalations ENABLE ROW LEVEL SECURITY;

-- Policies: Doctors can only see their own clinic data
CREATE POLICY clinic_read_own
  ON appointments
  FOR SELECT
  USING (clinic_id = (
    SELECT clinic_id FROM clinics 
    WHERE doctor_id = auth.uid()
  ));

CREATE POLICY clinic_insert_own
  ON appointments
  FOR INSERT
  WITH CHECK (clinic_id = (
    SELECT clinic_id FROM clinics 
    WHERE doctor_id = auth.uid()
  ));

-- Similar policies for other tables
CREATE POLICY patient_isolation
  ON patients
  FOR SELECT
  USING (clinic_id = ANY(
    SELECT clinic_id FROM clinics 
    WHERE doctor_id = auth.uid()
  ));

-- ============================================
-- VIEWS (for analytics)
-- ============================================

-- Upcoming appointments
CREATE OR REPLACE VIEW upcoming_appointments AS
  SELECT
    a.appointment_id,
    a.clinic_id,
    a.scheduled_at,
    p.name AS patient_name,
    p.phone AS patient_phone,
    d.name AS doctor_name,
    a.status
  FROM appointments a
  JOIN patients p ON a.patient_id = p.patient_id
  JOIN doctors d ON a.doctor_id = d.doctor_id
  WHERE a.status = 'booked' 
    AND a.scheduled_at >= NOW();

-- Availability overview (slots by day)
CREATE OR REPLACE VIEW daily_availability AS
  SELECT
    clinic_id,
    date,
    COUNT(*) FILTER (WHERE status = 'available') AS available,
    COUNT(*) FILTER (WHERE status = 'booked') AS booked,
    COUNT(*) FILTER (WHERE status = 'blocked') AS blocked
  FROM slots
  GROUP BY clinic_id, date;
