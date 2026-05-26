/**
 * Google Calendar Service
 * 
 * OAuth-based calendar sync
 * - Create events on appointment booking
 * - Update events on reschedule
 * - Delete events on cancellation
 * - Calendar acts as system of record fallback
 */

import { google } from 'googleapis';

export class GoogleCalendarService {
  constructor(supabase) {
    this.supabase = supabase;
    this.calendar = google.calendar('v3');
  }

  /**
   * Create calendar event for a booked appointment
   */
  async createEvent(doctorId, appointment, durationMinutes = 15, timezone = 'Asia/Kolkata') {
    try {
      // Get doctor's Google credentials from DB
      const { data: doctor } = await this.supabase
        .from('doctors')
        .select('google_oauth_token, google_calendar_id')
        .eq('doctor_id', doctorId)
        .single();

      if (!doctor?.google_oauth_token || !doctor?.google_calendar_id) {
        console.warn(`[Calendar] Doctor ${doctorId} has no Google Calendar configured`);
        return null; // Skip if not configured
      }

      // Get patient details
      const { data: patient } = await this.supabase
        .from('patients')
        .select('name, phone')
        .eq('patient_id', appointment.patient_id)
        .single();

      // Refresh token if needed
      const auth = await this.getAuthClient(doctor.google_oauth_token);

      // Create event
      const event = {
        summary: `Appointment - ${patient.name}`,
        description: `Patient: ${patient.name}\nPhone: ${patient.phone}`,
        start: {
          dateTime: appointment.scheduled_at,
          timeZone: timezone
        },
        end: {
          dateTime: this.addMinutes(appointment.scheduled_at, durationMinutes),
          timeZone: timezone
        },
        attendees: [
          {
            email: doctor.google_email,
            organizer: true,
            responseStatus: 'accepted'
          },
          {
            email: patient.email || null,
            responseStatus: 'needsAction'
          }
        ].filter(a => a.email),
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'email', minutes: 1440 }, // 1 day before
            { method: 'popup', minutes: 30 } // 30 min before
          ]
        }
      };

      const result = await this.calendar.events.insert({
        auth,
        calendarId: doctor.google_calendar_id,
        resource: event
      });

      // Store Google event ID in DB for future reference
      await this.supabase
        .from('appointments')
        .update({ google_event_id: result.data.id })
        .eq('appointment_id', appointment.appointment_id);

      console.log(`[Calendar] Created event ${result.data.id} for appointment ${appointment.appointment_id}`);
      return result.data;
    } catch (error) {
      console.error('[Calendar Create Error]', error);
      // Don't throw — calendar sync is best-effort
      return null;
    }
  }

  async freeBusy(doctorId, timeMin, timeMax, timezone = 'Asia/Kolkata') {
    try {
      const { data: doctor } = await this.supabase
        .from('doctors')
        .select('google_oauth_token, google_calendar_id')
        .eq('doctor_id', doctorId)
        .single();

      if (!doctor?.google_oauth_token || !doctor?.google_calendar_id) {
        return { busyPeriods: [], error: 'Doctor calendar not configured' };
      }

      const auth = await this.getAuthClient(doctor.google_oauth_token);
      const response = await this.calendar.freebusy.query({
        auth,
        requestBody: {
          timeMin,
          timeMax,
          timeZone: timezone,
          items: [{ id: doctor.google_calendar_id }]
        }
      });

      const busyPeriods = response.data.calendars?.[doctor.google_calendar_id]?.busy || [];
      return { busyPeriods };
    } catch (error) {
      console.error('[Calendar FreeBusy Error]', error);
      return { busyPeriods: [], error };
    }
  }

  /**
   * Update calendar event on reschedule
   */
  async updateEvent(doctorId, appointment, newDateTime) {
    try {
      const { data: doctor } = await this.supabase
        .from('doctors')
        .select('google_oauth_token, google_calendar_id')
        .eq('doctor_id', doctorId)
        .single();

      if (!doctor?.google_oauth_token || !appointment.google_event_id) {
        return null;
      }

      const auth = await this.getAuthClient(doctor.google_oauth_token);

      const event = await this.calendar.events.get({
        auth,
        calendarId: doctor.google_calendar_id,
        eventId: appointment.google_event_id
      });

      // Update time
      event.data.start.dateTime = newDateTime;
      event.data.end.dateTime = this.addMinutes(newDateTime, 30);

      await this.calendar.events.update({
        auth,
        calendarId: doctor.google_calendar_id,
        eventId: appointment.google_event_id,
        resource: event.data
      });

      console.log(`[Calendar] Updated event ${appointment.google_event_id}`);
      return event.data;
    } catch (error) {
      console.error('[Calendar Update Error]', error);
      return null;
    }
  }

  /**
   * Delete calendar event on cancellation
   */
  async deleteEvent(doctorId, appointment) {
    try {
      const { data: doctor } = await this.supabase
        .from('doctors')
        .select('google_oauth_token, google_calendar_id')
        .eq('doctor_id', doctorId)
        .single();

      if (!doctor?.google_oauth_token || !appointment.google_event_id) {
        return null;
      }

      const auth = await this.getAuthClient(doctor.google_oauth_token);

      await this.calendar.events.delete({
        auth,
        calendarId: doctor.google_calendar_id,
        eventId: appointment.google_event_id
      });

      console.log(`[Calendar] Deleted event ${appointment.google_event_id}`);
      return true;
    } catch (error) {
      console.error('[Calendar Delete Error]', error);
      return null;
    }
  }

  /**
   * Get OAuth client with refresh token handling
   */
  async getAuthClient(oauthToken) {
    const oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );

    // Parse token (might need refreshing)
    let tokens = typeof oauthToken === 'string' ? JSON.parse(oauthToken) : oauthToken;

    oauth2Client.setCredentials(tokens);

    // Check if token needs refresh
    if (new Date(tokens.expiry_date) < new Date()) {
      const { credentials } = await oauth2Client.refreshAccessToken();
      tokens = credentials;

      // Update in DB
      await this.supabase
        .from('doctors')
        .update({ google_oauth_token: JSON.stringify(tokens) })
        .eq('google_oauth_token', oauthToken);
    }

    return oauth2Client;
  }

  /**
   * Helper: Add minutes to datetime
   */
  addMinutes(datetime, minutes) {
    const d = new Date(datetime);
    d.setMinutes(d.getMinutes() + minutes);
    return d.toISOString();
  }
}
