import express from 'express';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { GroqLLM } from './groq-llm.js';
import { SchedulingEngine } from './scheduling-engine.js';
import { TwilioWhatsAppClient } from './twilio-client.js';
import { GoogleCalendarService } from './google-calendar.js';

dotenv.config();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Initialize services
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseKey) {
  throw new Error('SUPABASE_SERVICE_ROLE_KEY must be set for server-side writes when RLS is enabled');
}
const supabase = createClient(process.env.SUPABASE_URL, supabaseKey);
const whatsapp = new TwilioWhatsAppClient(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN,
  `whatsapp:${process.env.TWILIO_WHATSAPP_FROM}`
);
const llm = new GroqLLM(process.env.GROQ_API_KEY);
const scheduler = new SchedulingEngine(supabase);
const calendar = new GoogleCalendarService(supabase);

const menuText = {
  en: 'Hello! What would you like to do?\n\n1️⃣ Book appointment\n2️⃣ Reschedule\n3️⃣ Cancel appointment',
  hi: 'नमस्ते! आप क्या करना चाहते हैं?\n\n1️⃣ अपॉइंटमेंट बुक करें\n2️⃣ अपॉइंटमेंट बदलें\n3️⃣ अपॉइंटमेंट कैंसल करें'
};

async function getOrCreatePatientSession(patient) {
  if (!patient || !patient.patient_id) {
    throw new Error('Patient record is required to create or load a session');
  }

  const { data: session, error } = await supabase
    .from('patient_sessions')
    .select('*')
    .eq('patient_id', patient.patient_id)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (session) {
    return session;
  }

  const { data: newSession, error: insertError } = await supabase
    .from('patient_sessions')
    .insert({
      clinic_id: patient.clinic_id || null,
      patient_id: patient.patient_id,
      state: 'idle',
      language: patient.language || 'en',
      context: {}
    })
    .select()
    .single();

  if (insertError) {
    throw insertError;
  }

  return newSession;
}

async function updatePatientSession(session) {
  const { error } = await supabase
    .from('patient_sessions')
    .update({
      state: session.state,
      language: session.language,
      context: session.context,
      updated_at: new Date().toISOString()
    })
    .eq('session_id', session.session_id);

  if (error) {
    throw error;
  }
}

async function fetchAvailableSlots(patient, date) {
  if (!patient.clinic_id) {
    return [];
  }

  const { data, error } = await supabase
    .from('slots')
    .select('time_start, time_end')
    .eq('clinic_id', patient.clinic_id)
    .eq('date', date)
    .eq('status', 'available')
    .order('time_start', { ascending: true })
    .limit(5);

  if (error || !data) {
    return [];
  }

  return data.map(slot => `${slot.time_start}-${slot.time_end}`);
}

async function loadClinicSchedule(clinicId) {
  const { data: schedule, error } = await supabase
    .from('clinic_schedule')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return schedule || null;
}

async function loadClinicAndDoctor(clinicId) {
  const { data: clinic, error: clinicError } = await supabase
    .from('clinics')
    .select('*')
    .eq('clinic_id', clinicId)
    .single();

  if (clinicError) {
    throw clinicError;
  }

  const { data: doctor, error: doctorError } = await supabase
    .from('doctors')
    .select('*')
    .eq('doctor_id', clinic.doctor_id)
    .single();

  if (doctorError) {
    throw doctorError;
  }

  return { clinic, doctor };
}

function normalizeSlotString(slot) {
  return Array.isArray(slot)
    ? `${slot[0]}-${slot[1]}`
    : slot;
}

function getCandidateTimeRange(context, schedule) {
  if (context.timeRange && context.timeRange.start && context.timeRange.end) {
    return {
      start: Math.max(
        parseInt(context.timeRange.start.split(':')[0], 10) * 60 + parseInt(context.timeRange.start.split(':')[1], 10),
        parseInt(schedule.start_time.split(':')[0], 10) * 60 + parseInt(schedule.start_time.split(':')[1], 10)
      ),
      end: Math.min(
        parseInt(context.timeRange.end.split(':')[0], 10) * 60 + parseInt(context.timeRange.end.split(':')[1], 10),
        parseInt(schedule.end_time.split(':')[0], 10) * 60 + parseInt(schedule.end_time.split(':')[1], 10)
      )
    };
  }

  if (context.time && /^\d{1,2}:\d{2}$/.test(context.time)) {
    const minutes = parseInt(context.time.split(':')[0], 10) * 60 + parseInt(context.time.split(':')[1], 10);
    return { start: minutes, end: minutes + 15 };
  }

  if (context.time) {
    const period = llm.getHourRangeForTimePeriod(context.time);
    return {
      start: Math.max(period.start * 60, parseInt(schedule.start_time.split(':')[0], 10) * 60 + parseInt(schedule.start_time.split(':')[1], 10)),
      end: Math.min(period.end * 60, parseInt(schedule.end_time.split(':')[0], 10) * 60 + parseInt(schedule.end_time.split(':')[1], 10))
    };
  }

  return null;
}

function buildCandidateSlots(schedule, date, range) {
  if (!range || range.start >= range.end) {
    return [];
  }

  const slots = [];
  let current = range.start;
  const step = Math.min(schedule.slot_duration_minutes || 15, 15);

  while (current + step <= range.end) {
    slots.push({
      time_start: `${String(Math.floor(current / 60)).padStart(2, '0')}:${String(current % 60).padStart(2, '0')}`,
      time_end: `${String(Math.floor((current + step) / 60)).padStart(2, '0')}:${String((current + step) % 60).padStart(2, '0')}`
    });
    current += step;
  }

  return slots;
}

function roundTo15Minutes(minutes) {
  return Math.floor(minutes / 15) * 15;
}

function formatDateTime(date, time) {
  return `${date}T${time}:00`;
}

function formatTimeRangeForMessage(slots, language) {
  if (!slots || slots.length === 0) return '';
  return slots.map((slot, idx) => `${idx + 1}️⃣ ${slot}`).join('\n');
}

async function getScheduleConfig(clinicId) {
  const schedule = await loadClinicSchedule(clinicId);
  if (!schedule) {
    return null;
  }

  return {
    start_time: schedule.start_time,
    end_time: schedule.end_time,
    slot_duration_minutes: Math.min(schedule.slot_duration_minutes || 15, 15),
    working_days: schedule.working_days
  };
}

async function fetchOpenSlots(patient, date, schedule, doctor, context) {
  const slotDuration = Math.min(schedule.slot_duration_minutes || 15, 15);
  const candidateRange = getCandidateTimeRange(context, schedule);
  if (!candidateRange) {
    return { availableSlots: [], reason: 'no_time_range' };
  }

  const allAvailableSlots = await scheduler.getAvailableSlots(patient.clinic_id, date, schedule);
  const candidateSlotStrings = buildCandidateSlots(schedule, date, candidateRange)
    .map(slot => `${slot.time_start}-${slot.time_end}`);

  const matchingSlots = allAvailableSlots
    .map(slot => `${slot.time_start}-${slot.time_end}`)
    .filter(slotStr => candidateSlotStrings.includes(slotStr));

  const openSlots = [];
  for (const slotStr of matchingSlots.slice(0, 20)) {
    const [start, end] = slotStr.split('-');
    const scheduledAt = formatDateTime(date, start);
    let busy = false;

    if (doctor?.google_oauth_token && doctor?.google_calendar_id) {
      const { busyPeriods } = await calendar.freeBusy(doctor.doctor_id, scheduledAt, formatDateTime(date, end));
    }

    if (!busy) {
      openSlots.push(slotStr);
    }

    if (openSlots.length >= 5) break;
  }

  return { availableSlots: openSlots, reason: 'match' };
}

async function findAlternativeOpenSlots(patient, schedule, doctor, startDate, maxDays = 2) {
  const alternatives = [];
  const slotDuration = Math.min(schedule.slot_duration_minutes || 15, 15);
  const start = new Date(startDate + 'T00:00:00');

  for (let day = 0; day <= maxDays && alternatives.length < 5; day += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + day);
    const dateString = date.toISOString().slice(0, 10);
    const dayOfWeek = new Date(dateString + 'T00:00:00').getUTCDay();
    const normalizedDay = (dayOfWeek + 6) % 7;

    if (!schedule.working_days?.includes(normalizedDay)) continue;

    const allAvailableSlots = await scheduler.getAvailableSlots(patient.clinic_id, dateString, schedule);
    for (const slot of allAvailableSlots) {
      if (alternatives.length >= 5) break;
      const slotStr = `${slot.time_start}-${slot.time_end}`;
      const scheduledAt = formatDateTime(dateString, slot.time_start);
      let busy = false;
      if (doctor?.google_oauth_token && doctor?.google_calendar_id) {
        const { busyPeriods } = await calendar.freeBusy(doctor.doctor_id, scheduledAt, formatDateTime(dateString, slot.time_end));
        busy = busyPeriods.length > 0;
      }
      if (!busy) {
        alternatives.push(slotStr);
      }
    }
  }

  return alternatives;
}

async function bookAppointment(patient, clinic, doctor, date, slotString) {
  const [time_start, time_end] = slotString.split('-');
  const scheduled_at = formatDateTime(date, time_start);
  const durationMinutes = 15;

  const { data: existingSlot, error: slotError } = await supabase
    .from('slots')
    .select('*')
    .eq('clinic_id', clinic.clinic_id)
    .eq('date', date)
    .eq('time_start', time_start)
    .eq('time_end', time_end)
    .maybeSingle();

  if (slotError) {
    throw slotError;
  }

  let slotId;
  if (existingSlot) {
    if (existingSlot.status !== 'available') {
      return { success: false, message: 'Slot already booked or blocked' };
    }

    const { error: updateError } = await supabase
      .from('slots')
      .update({ status: 'booked' })
      .eq('slot_id', existingSlot.slot_id);

    if (updateError) {
      throw updateError;
    }

    slotId = existingSlot.slot_id;
  } else {
    const { data: insertedSlot, error: insertError } = await supabase
      .from('slots')
      .insert([{ clinic_id: clinic.clinic_id, doctor_id: clinic.doctor_id, date: clinic.date, time_start, time_end, status: 'booked' }])
      .select()
      .single();

    if (insertError) {
      throw insertError;
    }

    slotId = insertedSlot.slot_id;
  }

  const appointmentPayload = {
    clinic_id: clinic.clinic_id,
    patient_id: patient.patient_id,
    doctor_id: clinic.doctor_id,
    slot_id: slotId,
    scheduled_at,
    status: 'booked'
  };

  const { data: appointment, error: appointmentError } = await supabase
    .from('appointments')
    .insert([appointmentPayload])
    .select()
    .single();

  if (appointmentError) {
    await supabase.from('slots').update({ status: 'available' }).eq('slot_id', slotId);
    throw appointmentError;
  }

  await supabase.from('slots').update({ appointment_id: appointment.appointment_id }).eq('slot_id', slotId);

  if (doctor?.google_oauth_token && doctor?.google_calendar_id) {
      await calendar.createEvent(doctor.doctor_id, { ...appointment, scheduled_at }, durationMinutes, clinic.timezone || 'Asia/Kolkata');
  }

  return { success: true, appointment };
}

function buildClinicOnboardResponse(clinic, doctor, schedule) {
  return {
    clinic_id: clinic.clinic_id,
    doctor_id: doctor.doctor_id,
    schedule_id: schedule.schedule_id,
    message: 'Clinic onboarded successfully.'
  };
}

function validateTimeFormat(time) {
  return /^\d{2}:\d{2}$/.test(time);
}

function parseWorkingDays(days) {
  if (!Array.isArray(days)) return null;
  return days.map(Number).filter(d => d >= 0 && d <= 6);
}

function parseLooseDate(text) {
  const normalized = String(text).toLowerCase();
  const monthMap = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
    jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9,
    oct: 10, nov: 11, dec: 12
  };
  const monthPattern = Object.keys(monthMap).sort((a, b) => b.length - a.length).join('|');

  let match = normalized.match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s*)?(${monthPattern})`));
  if (!match) {
    match = normalized.match(new RegExp(`(${monthPattern})\\s*(\\d{1,2})(?:st|nd|rd|th)?`));
  }

  if (!match) {
    // Try day-only like "26th" and assume current month
    const dayOnly = normalized.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/);
    if (!dayOnly) return null;

    const day = parseInt(dayOnly[1], 10);
    const today = new Date();
    let candidate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), day));
    if (candidate.getUTCDate() !== day) return null;
    if (candidate < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))) {
      // move to next month
      candidate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, day));
    }

    return candidate.toISOString().slice(0, 10);
  }

  let day = parseInt(match[1], 10);
  let monthName = match[2];
  if (!monthMap[monthName]) {
    day = parseInt(match[2], 10);
    monthName = match[1];
  }

  const month = monthMap[monthName];
  if (!month || day < 1 || day > 31) return null;

  const today = new Date();
  const candidate = new Date(Date.UTC(today.getUTCFullYear(), month - 1, day));
  if (candidate.getUTCDate() !== day) return null;
  if (candidate < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))) {
    candidate.setUTCFullYear(today.getUTCFullYear() + 1);
  }

  return candidate.toISOString().slice(0, 10);
}

function parseLooseTimeRange(text) {
  // Examples handled: "between 6 and 8pm", "6-8pm", "6pm to 8pm", "anytime between 6 to 8pm"
  const normalized = String(text).toLowerCase();

  const rangeRe = /(?:(?:between|from)\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|\-|and|till|until|\u2013|\u2014)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i;
  const m = normalized.match(rangeRe);
  if (!m) return null;

  function to24(hStr, mStr, ampm) {
    let h = parseInt(hStr, 10);
    const m = mStr ? parseInt(mStr, 10) : 0;
    if (ampm) {
      const a = ampm.toLowerCase();
      if (a === 'pm' && h < 12) h += 12;
      if (a === 'am' && h === 12) h = 0;
    }
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // If start am/pm missing but end has am/pm, inherit end's am/pm for start
  const startAmp = m[3] || m[6] || null;
  const endAmp = m[6] || null;
  const start = to24(m[1], m[2], startAmp);
  const end = to24(m[4], m[5], endAmp);

  return { start, end };
}
/**
 * WEBHOOK VALIDATION - Twilio request signature verification
 */
function validateTwilioWebhook(req) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  const url = process.env.TWILIO_WEBHOOK_URL || `https://${req.get('host')}/webhook`;
  const params = Object.assign({}, req.body);

  const signature = req.get('X-Twilio-Signature') || '';
  const data = url + Object.keys(params)
    .sort()
    .map(key => key + params[key])
    .join('');

  const hash = crypto
    .createHmac('sha1', token)
    .update(data)
    .digest('Base64');

  return hash === signature;
}

/**
 * POST /webhook - Main Twilio WhatsApp webhook endpoint
 */
app.post('/webhook', async (req, res) => {
  try {
    // Validate signature
    if (!validateTwilioWebhook(req)) {
      console.error('[Webhook] Invalid signature');
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { From: senderPhone, Body: messageText } = req.body;
    const normalizedPhone = senderPhone.replace('whatsapp:', '');

    console.log(`[Webhook] Message from ${normalizedPhone}: "${messageText}"`);

    // Get or create patient
    let { data: patient, error: patientError } = await supabase
      .from('patients')
      .select('*')
      .eq('phone', normalizedPhone)
      .maybeSingle();

    if (patientError) {
      throw patientError;
    }

    if (!patient) {
      if (!process.env.DEFAULT_CLINIC_ID) {
        throw new Error('DEFAULT_CLINIC_ID must be set in .env to create new patient records');
      }

      const insertData = {
        clinic_id: process.env.DEFAULT_CLINIC_ID,
        phone: normalizedPhone,
        name: 'Patient',
        language: 'en'
      };

      const { data: newPatient, error: insertError } = await supabase
        .from('patients')
        .insert(insertData)
        .select()
        .single();

      if (insertError) {
        throw insertError;
      }

      patient = newPatient;
    }

    if (!patient || !patient.phone) {
      throw new Error('Unable to resolve patient record for session creation');
    }

    // Update last interaction
    await supabase
      .from('patients')
      .update({ last_interaction_at: new Date().toISOString() })
      .eq('phone', normalizedPhone);

    // Detect language and load patient session state
    const language = await llm.detectLanguage(messageText);
    const session = await getOrCreatePatientSession(patient);
    session.language = language;

    const normalizedBody = String(messageText).trim().toLowerCase();
    const numericIntentMap = {
      '1': 'book_appointment',
      '2': 'reschedule',
      '3': 'cancel',
      '१': 'book_appointment',
      '२': 'reschedule',
      '३': 'cancel'
    };

    let responseText = '';
    let intent = session.context.intent || 'unknown';

    // If the session is idle but the incoming message already contains date or time,
    // treat it as a booking request and let the booking flow handle it immediately.
    if (session.state === 'idle' && intent === 'unknown') {
      let maybeDate = await llm.extractDateFromText(messageText, language);
      let maybeTime = await llm.extractTimeFromText(messageText, language);

      // Fallback heuristics for short forms
      if ((!maybeDate || maybeDate === 'UNKNOWN') && !maybeTime) {
        const pd = parseLooseDate(messageText);
        if (pd) maybeDate = pd;
      }

      // Try parsing time range like "6 to 8pm"
      const maybeRange = parseLooseTimeRange(messageText);
      if (maybeRange) {
        maybeTime = null; // prefer range
      }

      if ((maybeDate && maybeDate !== 'UNKNOWN') || (maybeTime && maybeTime !== 'UNKNOWN') || maybeRange) {
        intent = 'book_appointment';
        session.context.intent = intent;
        session.state = 'booking_in_progress';

        if (maybeDate && maybeDate !== 'UNKNOWN') {
          session.context.date = maybeDate;
          console.log(`[Session] Preloaded date from idle message: ${maybeDate}`);
        }
        if (maybeRange) {
          session.context.timeRange = maybeRange;
          console.log(`[Session] Preloaded time range from idle message: ${JSON.stringify(maybeRange)}`);
        } else if (maybeTime && maybeTime !== 'UNKNOWN') {
          session.context.time = maybeTime;
          console.log(`[Session] Preloaded time from idle message: ${maybeTime}`);
        }
      }
    }

    // NEW LLM-DRIVEN FLOW
    if (session.state === 'booking_in_progress' && session.context.intent === 'book_appointment') {
      // Extract date and time from the message if present
      let extractedDate = await llm.extractDateFromText(messageText, language);
      const extractedTime = await llm.extractTimeFromText(messageText, language);

      if (!extractedDate || extractedDate === 'UNKNOWN') {
        extractedDate = parseLooseDate(messageText);
      }

      if (extractedDate && extractedDate !== 'UNKNOWN') {
        session.context.date = extractedDate;
        console.log(`[Session] Extracted date: ${extractedDate}`);
      }
      if (extractedTime && extractedTime !== 'UNKNOWN') {
        session.context.time = extractedTime;
        console.log(`[Session] Extracted time: ${extractedTime}`);
      }

      // Check if we have date, time, or a time range
      const extractedRange = parseLooseTimeRange(messageText);
      if (extractedRange) {
        session.context.timeRange = extractedRange; // { start: '18:00', end: '20:00' }
        console.log(`[Session] Extracted time range: ${JSON.stringify(extractedRange)}`);
      }

      const hasDate = session.context.date && session.context.date !== 'UNKNOWN';
      const hasTime = (session.context.time && session.context.time !== 'UNKNOWN') || session.context.timeRange;

      if (!hasDate) {
        responseText = language === 'hi'
          ? 'कृपया तिथि बताएं (उदाहरण: 26 मई, कल, अगला सोमवार)?'
          : 'Please tell me the date (e.g., May 26, tomorrow, next Monday)?';
        session.state = 'booking_in_progress';
      } else if (!hasTime) {
        responseText = language === 'hi'
          ? 'कृप्या समय बताएं (उदाहरण: 4pm, 16:00, दोपहर)?'
          : 'Please tell me the time (e.g., 4pm, 16:00, afternoon)?';
        session.state = 'booking_in_progress';
      } else {
        const schedule = await loadClinicSchedule(patient.clinic_id);
        if (!schedule) {
          responseText = language === 'hi'
            ? 'कृपया क्लिनिक का शेड्यूल पहले सेट करें।'
            : 'Please configure clinic working hours before booking.';
          session.state = 'idle';
          session.context = {};
        } else {
          const dateObj = new Date(`${session.context.date}T00:00:00Z`);
          const dayOfWeek = dateObj.getUTCDay();
          const normalizedDay = (dayOfWeek + 6) % 7;

          if (!schedule.working_days?.includes(normalizedDay)) {
            responseText = language === 'hi'
              ? `क्षमा करें, ${session.context.date} को क्लिनिक बंद है। कृपया कोई अन्य कार्यदिवस चुनें।`
              : `Sorry, the clinic is not open on ${session.context.date}. Please choose another working day.`;
            session.state = 'booking_in_progress';
          } else {
            const { clinic, doctor } = await loadClinicAndDoctor(patient.clinic_id);
            if (!doctor) {
              responseText = language === 'hi'
                ? 'डॉक्टर की जानकारी उपलब्ध नहीं है। कृपया क्लिनिक से संपर्क करें।'
                : 'Doctor information is missing. Please contact the clinic.';
              session.state = 'idle';
              session.context = {};
            } else {
              const { availableSlots } = await fetchOpenSlots(patient, session.context.date, schedule, doctor, session.context);

              if (availableSlots.length > 0) {
                const slotMessage = language === 'hi'
                  ? `${session.context.date} को उपलब्ध स्लॉट:\n\n`
                  : `Available slots for ${session.context.date}:\n\n`;
                responseText = slotMessage + formatTimeRangeForMessage(availableSlots, language) + '\n\n' +
                  (language === 'hi'
                    ? 'कृपया अपनी पसंदीदा स्लॉट संख्या भेजें।'
                    : 'Please reply with your preferred slot number.');
                session.state = 'selecting_time_slot';
                session.context.availableSlots = availableSlots;
              } else {
                const alternatives = await findAlternativeOpenSlots(patient, schedule, doctor, session.context.date, 2);
                if (alternatives.length > 0) {
                  const altMessage = language === 'hi'
                    ? `इस समय कोई स्लॉट उपलब्ध नहीं है। यहाँ अन्य खुले स्लॉट हैं:\n\n`
                    : `No slots are available at your requested time. Here are other open slots:\n\n`;
                  responseText = altMessage + formatTimeRangeForMessage(alternatives, language) + '\n\n' +
                    (language === 'hi'
                      ? 'कृपया अपनी पसंदीदा स्लॉट संख्या भेजें।'
                      : 'Please reply with your preferred slot number.');
                  session.state = 'selecting_time_slot';
                  session.context.availableSlots = alternatives;
                } else {
                  const clinicPhone = clinic.human_support_phone || clinic.bot_phone || 'clinic';
                  responseText = language === 'hi'
                    ? `माफ़ कीजिए, इस समय कोई स्लॉट सुनिश्चित नहीं किया जा सकता। कृपया डॉक्टर या रिसेप्शनिस्ट से चर्चा करने के लिए ${clinicPhone} पर कॉल करें।`
                    : `Sorry, we cannot confirm a slot right now. Please call the clinic at ${clinicPhone} to discuss with the doctor/receptionist.`;
                  session.state = 'idle';
                  session.context = {};
                }
              }
            }
          }
        }
      }
    } else if (session.state === 'selecting_time_slot') {
      // User selected a time slot from the list
      const slotIndex = parseInt(messageText.trim()) - 1;
      const availableSlots = session.context.availableSlots || [];
      
      if (slotIndex >= 0 && slotIndex < availableSlots.length) {
        const selectedSlot = availableSlots[slotIndex];
        session.context.selectedSlot = selectedSlot;
        session.context.time = selectedSlot;
        console.log(`[Slot Selection] User selected slot: ${selectedSlot}`);

        // Move to confirmation
        const confirmMsg = await llm.generateConfirmationMessage(session.context, language);
        responseText = language === 'hi'
          ? `क्या यह सही है? ${confirmMsg}\n\nहाँ या नहीं से जवाब दें।`
          : `Is this correct? ${confirmMsg}\n\nPlease reply yes or no.`;
        session.state = 'awaiting_confirmation';
      } else {
        responseText = language === 'hi'
          ? 'कृपया वैध स्लॉट संख्या भेजें।'
          : 'Please reply with a valid slot number.';
      }
    } else if (session.state === 'awaiting_confirmation') {
      // Check if user confirmed
      const confirmed = /^(yes|y|sure|ok|haan|हाँ|ह|ठीक)$/i.test(messageText.trim());
      
      if (confirmed) {
        try {
          const { clinic, doctor } = await loadClinicAndDoctor(patient.clinic_id);
          const selectedSlot = session.context.selectedSlot || session.context.time;
          const bookingResult = await bookAppointment(patient, clinic, doctor, session.context.date, selectedSlot);

          if (bookingResult.success) {
            responseText = language === 'hi'
              ? `✅ आपका अपॉइंटमेंट ${session.context.date} को ${selectedSlot} पर सफलतापूर्वक बुक हो गया है!`
              : `✅ Your appointment is confirmed for ${session.context.date} at ${selectedSlot}.`;
            session.state = 'idle';
            session.context = {};
          } else {
            const schedule = await loadClinicSchedule(patient.clinic_id);
            const alternatives = await findAlternativeOpenSlots(patient, schedule, doctor, session.context.date, 2);
            if (alternatives.length > 0) {
              responseText = language === 'hi'
                ? `माफ़ कीजिए, वह स्लॉट अब उपलब्ध नहीं है। यहाँ अन्य खुले स्लॉट हैं:

${formatTimeRangeForMessage(alternatives, language)}

कृपया अपनी पसंदीदा स्लॉट संख्या भेजें।`
                : `Sorry, that slot is no longer available. Here are other open slots:

${formatTimeRangeForMessage(alternatives, language)}

Please reply with your preferred slot number.`;
              session.state = 'selecting_time_slot';
              session.context.availableSlots = alternatives;
            } else {
              const clinicPhone = clinic.human_support_phone || clinic.bot_phone || 'clinic';
              responseText = language === 'hi'
                ? `माफ़ कीजिए, कोई खुला स्लॉट नहीं मिला। कृपया डॉक्टर या रिसेप्शनिस्ट से चर्चा करने के लिए ${clinicPhone} पर कॉल करें।`
                : `Sorry, no open slots are available. Please call the clinic at ${clinicPhone} to discuss with the doctor/receptionist.`;
              session.state = 'idle';
              session.context = {};
            }
          }
        } catch (err) {
          console.error('[Booking Error]', err);
          responseText = language === 'hi'
            ? 'बुकिंग के दौरान त्रुटि हुई। कृपया बाद में पुनः प्रयास करें।'
            : 'An error occurred while booking. Please try again later.';
          session.state = 'idle';
          session.context = {};
        }
      } else {
        // User said "No" - try to extract what they want to correct
        const extractedDate = await llm.extractDateFromText(messageText, language);
        const extractedTime = await llm.extractTimeFromText(messageText, language);

        if (extractedDate && extractedDate !== session.context.date) {
          session.context.date = extractedDate;
          console.log(`[Correction] Updated date to: ${extractedDate}`);
        }
        if (extractedTime && extractedTime !== session.context.time) {
          session.context.time = extractedTime;
          console.log(`[Correction] Updated time to: ${extractedTime}`);
        }

        // Check what's still missing and re-confirm
        const hasDate = session.context.date && session.context.date !== 'UNKNOWN';
        const hasTime = session.context.time && session.context.time !== 'UNKNOWN';

        if (!hasDate || !hasTime) {
          responseText = language === 'hi'
            ? 'ठीक है, कृपया बताएं कि आप कब अपॉइंटमेंट बुक करना चाहते हैं?'
            : 'Okay, please tell me the correct date and time for the appointment.';
          session.state = 'booking_in_progress';
        } else {
          // Re-generate confirmation with corrected data
          const confirmMsg = await llm.generateConfirmationMessage(session.context, language);
          responseText = language === 'hi'
            ? `क्या यह सही है? ${confirmMsg}\n\nहाँ या नहीं से जवाब दें।`
            : `Is this correct? ${confirmMsg}\n\nPlease reply yes or no.`;
        }
      }
    } else {
      // IDLE STATE - Detect intent from user message
      intent = numericIntentMap[normalizedBody] || await llm.detectIntent(messageText, language);
      session.context.intent = intent;

      console.log(`[Intent] ${intent} (${language})`);

      if (intent === 'book_appointment') {
        session.state = 'booking_in_progress';
        responseText = language === 'hi'
          ? 'ठीक है! मुझे बताएं कि आप कब अपॉइंटमेंट बुक करना चाहते हैं (तारीख और समय)?'
          : 'Great! When would you like to book an appointment? (Please provide date and time)';
      } else if (intent === 'reschedule') {
        session.state = 'booking_in_progress';
        responseText = language === 'hi'
          ? 'कृपया बताएं कि आप किस तारीख पर पुनर्निर्धारित करना चाहते हैं?'
          : 'When would you like to reschedule? Please provide a date and time.';
      } else if (intent === 'cancel') {
        responseText = language === 'hi'
          ? 'मुझे खेद है कि आप अपॉइंटमेंट रद्द करना चाहते हैं। कृपया बताएं कि कौन सा अपॉइंटमेंट रद्द करना है।'
          : 'Sorry to hear you want to cancel. Please let me know which appointment to cancel.';
      } else {
        responseText = menuText[language];
        session.state = 'idle';
        session.context = {};
      }
    }

    await updatePatientSession(session);

    // Log inbound conversation (use clinic_id + patient_id per schema)
    try {
      const { data: inData, error: inError } = await supabase
        .from('conversation_logs')
        .insert({
          clinic_id: patient.clinic_id,
          patient_id: patient.patient_id,
          direction: 'inbound',
          message_text: messageText,
          intent: session.context.intent || intent,
          language,
          timestamp: new Date().toISOString()
        })
        .select();

      if (inError) {
        console.error('[Log Error] Failed to persist inbound message', inError);
      } else {
        console.log('[Log] Inbound message persisted', inData && inData[0] ? inData[0].log_id || '(row)' : '(row)');
      }
    } catch (err) {
      console.error('[Log Exception] Failed to persist inbound message', err);
    }

    console.log(`[Response] ${responseText.substring(0, 100)}...`);
    // Persist outbound message for audit/testing
    try {
      const { data: logData, error: logError } = await supabase
        .from('conversation_logs')
        .insert({
          patient_phone: normalizedPhone,
          direction: 'outbound',
          message_text: responseText,
          intent: session.context.intent || intent,
          language,
          timestamp: new Date().toISOString()
        })
        .select();

      if (logError) {
        console.error('[Log Error] Failed to persist outbound message', logError);
      } else {
        console.log('[Log] Outbound message persisted', logData && logData[0] ? logData[0].id || '(row)' : '(row)');
      }
    } catch (err) {
      console.error('[Log Exception] Failed to persist outbound message', err);
    }
    await whatsapp.sendText(normalizedPhone, responseText);

    res.status(200).send('OK');
  } catch (error) {
    console.error('[Webhook Error]', error);
    res.status(200).send('OK'); // Always return 200 to Twilio
  }
});

/**
 * GET /health - Health check endpoint
 */
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    service: 'WCB (WhatsApp Clinic Bot)',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

/**
 * POST /admin/clinic/:clinicId/slots - Create timeslots (admin only)
 */
app.post('/clinic/onboard', async (req, res) => {
  try {
    const {
      clinicName,
      botPhone,
      humanSupportPhone,
      timezone = 'Asia/Kolkata',
      doctorName,
      doctorEmail,
      doctorPhone,
      googleEmail,
      googleCalendarId,
      googleOauthToken,
      startTime = '09:00',
      endTime = '18:00',
      slotDurationMinutes = 15,
      workingDays = [0, 1, 2, 3, 4]
    } = req.body;

    if (!clinicName || !botPhone || !doctorName || !doctorEmail) {
      return res.status(400).json({ error: 'clinicName, botPhone, doctorName, and doctorEmail are required' });
    }

    if (!validateTimeFormat(startTime) || !validateTimeFormat(endTime)) {
      return res.status(400).json({ error: 'Time must be in HH:MM format' });
    }

    if (slotDurationMinutes > 15) {
      return res.status(400).json({ error: 'slotDurationMinutes must be 15 or less' });
    }

    const doctorPayload = {
      name: doctorName,
      email: doctorEmail,
      phone: doctorPhone || null,
      google_email: googleEmail || doctorEmail,
      google_oauth_token: googleOauthToken ? JSON.stringify(googleOauthToken) : null,
      google_calendar_id: googleCalendarId || null
    };

    const { data: doctor, error: doctorError } = await supabase
      .from('doctors')
      .insert([doctorPayload])
      .select()
      .single();

    if (doctorError) throw doctorError;

    const clinicPayload = {
      name: clinicName,
      doctor_id: doctor.doctor_id,
      bot_phone: botPhone,
      human_support_phone: humanSupportPhone || null,
      timezone
    };

    const { data: clinic, error: clinicError } = await supabase
      .from('clinics')
      .insert([clinicPayload])
      .select()
      .single();

    if (clinicError) throw clinicError;

    const schedulePayload = {
      clinic_id: clinic.clinic_id,
      start_time: startTime,
      end_time: endTime,
      slot_duration_minutes: Math.min(slotDurationMinutes, 15),
      working_days: parseWorkingDays(workingDays)
    };

    const { data: schedule, error: scheduleError } = await supabase
      .from('clinic_schedule')
      .insert([schedulePayload])
      .select()
      .single();

    if (scheduleError) throw scheduleError;

    res.status(201).json(buildClinicOnboardResponse(clinic, doctor, schedule));
  } catch (error) {
    console.error('[Onboard Error]', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/admin/clinic/:clinicId/config', async (req, res) => {
  try {
    const { clinicId } = req.params;
    const {
      startTime,
      endTime,
      slotDurationMinutes = 15,
      workingDays,
      timezone
    } = req.body;

    if (!startTime || !endTime || !workingDays) {
      return res.status(400).json({ error: 'startTime, endTime, and workingDays are required' });
    }

    if (!validateTimeFormat(startTime) || !validateTimeFormat(endTime)) {
      return res.status(400).json({ error: 'Time must be in HH:MM format' });
    }

    if (slotDurationMinutes > 15) {
      return res.status(400).json({ error: 'slotDurationMinutes must be 15 or less' });
    }

    const normalizedWorkingDays = parseWorkingDays(workingDays);

    const { data: existingSchedule, error: existingError } = await supabase
      .from('clinic_schedule')
      .select('*')
      .eq('clinic_id', clinicId)
      .limit(1)
      .maybeSingle();

    if (existingError) throw existingError;

    let schedule;
    if (existingSchedule) {
      const { data, error } = await supabase
        .from('clinic_schedule')
        .update({
          start_time: startTime,
          end_time: endTime,
          slot_duration_minutes: Math.min(slotDurationMinutes, 15),
          working_days: normalizedWorkingDays,
          updated_at: new Date().toISOString()
        })
        .eq('schedule_id', existingSchedule.schedule_id)
        .select()
        .single();

      if (error) throw error;
      schedule = data;
    } else {
      const { data, error } = await supabase
        .from('clinic_schedule')
        .insert([{
          clinic_id: clinicId,
          start_time: startTime,
          end_time: endTime,
          slot_duration_minutes: Math.min(slotDurationMinutes, 15),
          working_days: normalizedWorkingDays
        }])
        .select()
        .single();

      if (error) throw error;
      schedule = data;
    }

    if (timezone) {
      await supabase.from('clinics').update({ timezone }).eq('clinic_id', clinicId);
    }

    res.status(200).json({ success: true, schedule });
  } catch (error) {
    console.error('[Config Error]', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * START SERVER
 */
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 WCB Server running on port ${PORT}`);
  console.log(`📱 Webhook: POST http://localhost:${PORT}/webhook`);
  console.log(`💚 Health: GET http://localhost:${PORT}/health`);
  console.log(`\n📖 Expose webhook via: ngrok http ${PORT}\n`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  process.exit(0);
});