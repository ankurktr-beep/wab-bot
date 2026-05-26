/**
 * Scheduling Engine
 * 
 * Pure, deterministic logic for slot management.
 * No LLM, no async externals.
 * 
 * Responsibilities:
 * - Generate slots based on clinic config
 * - Check availability
 * - Prevent conflicts
 * - Enforce working hours/breaks
 */

export class SchedulingEngine {
  constructor(supabase) {
    this.supabase = supabase;
  }

  /**
   * Get available slots for a given date
   * 
   * @param {string} clinicId 
   * @param {string} date - YYYY-MM-DD
   * @param {object} clinicConfig - working_hours, slot_duration, breaks
   * @returns {array} Available slots with time_start, time_end
   */
  async getAvailableSlots(clinicId, date, clinicConfig) {
    // Validate date format
    if (!this.isValidDate(date)) {
      throw new Error('Invalid date format: use YYYY-MM-DD');
    }

    // Check if clinic operates on this day
    const dayOfWeek = this.getDayOfWeek(date);
    if (!clinicConfig.working_days?.includes(dayOfWeek)) {
      return [];
    }

    // Generate all potential slots for this day
    const allSlots = this.generateSlotsForDay(date, clinicConfig);

    // Get booked slots for this date
    const { data: bookedSlots } = await this.supabase
      .from('slots')
      .select('time_start, time_end')
      .eq('clinic_id', clinicId)
      .eq('date', date)
      .eq('status', 'booked');

    // Get blocked time periods (doctor unavailable)
    const { data: blocks } = await this.supabase
      .from('blocks')
      .select('start_time, end_time')
      .eq('clinic_id', clinicId)
      .eq('date', date);

    // Filter out booked and blocked slots
    const availableSlots = allSlots.filter(slot => {
      // Check against booked slots
      for (const booked of bookedSlots || []) {
        if (this.timesOverlap(slot, booked)) return false;
      }

      // Check against blocks
      for (const block of blocks || []) {
        if (this.timesOverlap(slot, block)) return false;
      }

      return true;
    });

    return availableSlots;
  }

  /**
   * Generate all potential slots for a day
   * 
   * Deterministic: given config, always produces same slots
   */
  generateSlotsForDay(date, config) {
    const slots = [];
    const { start_time, end_time, slot_duration_minutes, breaks } = config;

    let current = this.parseTime(start_time);
    const end = this.parseTime(end_time);
    const duration = Math.min(slot_duration_minutes || 15, 15);

    while (current < end) {
      const slotEnd = current + duration;

      // Check if this slot overlaps any break
      const overlapsBreak = (breaks || []).some(brk => {
        const breakStart = this.parseTime(brk.start_time);
        const breakEnd = this.parseTime(brk.end_time);
        return !(slotEnd <= breakStart || current >= breakEnd);
      });

      if (!overlapsBreak && slotEnd <= end) {
        slots.push({
          time_start: this.formatTime(current),
          time_end: this.formatTime(slotEnd)
        });
      }

      current = slotEnd;
    }

    return slots;
  }

  /**
   * Check if two time ranges overlap
   * Both have .time_start and .time_end (or .start_time and .end_time)
   */
  timesOverlap(slot1, slot2) {
    const s1Start = this.parseTime(slot1.time_start || slot1.start_time);
    const s1End = this.parseTime(slot1.time_end || slot1.end_time);
    const s2Start = this.parseTime(slot2.time_start || slot2.start_time);
    const s2End = this.parseTime(slot2.time_end || slot2.end_time);

    return !(s1End <= s2Start || s1Start >= s2End);
  }

  /**
   * Parse HH:MM to minutes since midnight
   */
  parseTime(timeStr) {
    const [h, m] = timeStr.split(':').map(Number);
    return h * 60 + m;
  }

  /**
   * Format minutes since midnight to HH:MM
   */
  formatTime(minutes) {
    const h = Math.floor(minutes / 60).toString().padStart(2, '0');
    const m = (minutes % 60).toString().padStart(2, '0');
    return `${h}:${m}`;
  }

  /**
   * Validate YYYY-MM-DD format
   */
  isValidDate(dateStr) {
    return /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && !isNaN(new Date(dateStr).getTime());
  }

  /**
   * Get day of week (0 = Monday, 6 = Sunday)
   */
  getDayOfWeek(dateStr) {
    const d = new Date(dateStr + 'T00:00:00Z');
    return (d.getUTCDay() + 6) % 7; // JavaScript returns 0=Sunday, we want 0=Monday
  }

  /**
   * Get working days enum
   */
  static get DAYS() {
    return {
      MONDAY: 0,
      TUESDAY: 1,
      WEDNESDAY: 2,
      THURSDAY: 3,
      FRIDAY: 4,
      SATURDAY: 5,
      SUNDAY: 6
    };
  }

  /**
   * Validate clinic config schema
   */
  static validateClinicConfig(config) {
    const required = ['start_time', 'end_time', 'slot_duration_minutes', 'working_days'];
    const missing = required.filter(k => !config[k]);
    
    if (missing.length) {
      throw new Error(`Missing config fields: ${missing.join(', ')}`);
    }

    // Validate time format
    if (!/^\d{2}:\d{2}$/.test(config.start_time) || !/^\d{2}:\d{2}$/.test(config.end_time)) {
      throw new Error('Time format must be HH:MM');
    }

    // Validate working days
    if (!Array.isArray(config.working_days) || config.working_days.length === 0) {
      throw new Error('working_days must be a non-empty array');
    }

    return true;
  }
}
