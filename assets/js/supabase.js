/**
 * supabase.js — Supabase Client & Database Helper Functions
 * Ashraff Hospital Kalmunai — AMH Patient Management System
 *
 * Initializes the Supabase client and provides helper functions
 * for all database operations used throughout the application.
 */

'use strict';

/* ============================================================
   SUPABASE CLIENT INITIALIZATION
   ============================================================ */

/**
 * The initialized Supabase client.
 * @type {import('@supabase/supabase-js').SupabaseClient}
 */
let supabaseClient = null;

/**
 * Initialize the Supabase client using config.js values.
 * Must be called once before any DB operations.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function initSupabase() {
  if (supabaseClient) return supabaseClient;

  if (!window.supabase) {
    throw new Error('Supabase JS library not loaded. Check CDN script tag.');
  }

  if (
    !AMH_CONFIG.SUPABASE_URL ||
    AMH_CONFIG.SUPABASE_URL === 'https://YOUR_PROJECT_ID.supabase.co'
  ) {
    console.error('⚠️ Supabase URL not configured. Edit config.js with your project URL.');
  }

  supabaseClient = window.supabase.createClient(
    AMH_CONFIG.SUPABASE_URL,
    AMH_CONFIG.SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: 'amh_admin_session',
      },
    }
  );

  return supabaseClient;
}

/**
 * Get the initialized Supabase client (throws if not initialized).
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getDB() {
  if (!supabaseClient) return initSupabase();
  return supabaseClient;
}

/* ============================================================
   PATIENT DATABASE OPERATIONS
   ============================================================ */

/**
 * Register a new patient by calling the generate_patient_id function
 * and inserting the patient record.
 * @param {Object} patientData - Patient fields
 * @param {string} patientData.full_name
 * @param {number} patientData.age
 * @param {string} patientData.gender
 * @param {string} patientData.address
 * @param {string} patientData.nic_number
 * @param {string} patientData.phone_number
 * @param {string} [patientData.guardian_name]
 * @param {string} [patientData.guardian_phone]
 * @param {string} [patientData.created_by_admin] - UUID if created by admin
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function registerPatient(patientData) {
  try {
    const db = getDB();

    // Step 1: Generate unique patient ID via callable RPC.
    // generate_patient_id() is a SECURITY DEFINER function that atomically
    // increments the per-year counter and returns e.g. "AMH2026000001".
    // The BEFORE INSERT trigger also handles null unique_patient_id,
    // but calling the RPC first lets us return the ID to the caller
    // immediately without a second DB round-trip.
    const { data: unique_patient_id, error: idError } = await db.rpc('generate_patient_id');
    if (idError || !unique_patient_id) {
      return { data: null, error: 'Failed to generate patient ID: ' + (idError?.message || 'empty result') };
    }

    // Step 2: Insert patient record
    const insertPayload = {
      unique_patient_id,
      full_name:        patientData.full_name.trim(),
      age:              parseInt(patientData.age, 10),
      gender:           patientData.gender,
      address:          patientData.address?.trim() || null,       // ← was: .trim() crash on undefined
      nic_number:       normalizeNIC(patientData.nic_number),
      phone_number:     normalizePhone(patientData.phone_number),
      guardian_name:    patientData.guardian_name?.trim() || null,
      guardian_phone:   patientData.guardian_phone
                          ? normalizePhone(patientData.guardian_phone)
                          : null,
      created_by_admin: patientData.created_by_admin || null,
    };

    const { data, error } = await db
      .from('patients')
      .insert(insertPayload)
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        if (error.message.includes('nic_number')) {
          return { data: null, error: 'A patient with this NIC number is already registered.' };
        }
        if (error.message.includes('phone_number')) {
          return { data: null, error: 'A patient with this phone number is already registered.' };
        }
      }
      return { data: null, error: error.message };
    }

    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Authenticate a patient by unique_patient_id and last 4 digits of NIC.
 * @param {string} patientId - e.g. "AMH2026000123"
 * @param {string} nicLast4 - Last 4 characters of NIC
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function authenticatePatient(patientId, nicLast4) {
  try {
    const db = getDB();

    const { data, error } = await db
      .from('patients')
      .select('*')
      .eq('unique_patient_id', patientId.trim().toUpperCase())
      .eq('is_active', true)
      .single();

    if (error || !data) {
      return { data: null, error: 'Patient ID not found. Please check and try again.' };
    }

    // Verify NIC last 4 digits (case-insensitive)
    const storedNic = data.nic_number || '';
    const storedLast4 = storedNic.slice(-4).toUpperCase();
    const inputLast4 = nicLast4.trim().toUpperCase();

    if (storedLast4 !== inputLast4) {
      return { data: null, error: 'Invalid NIC verification code. Please try again.' };
    }

    // Update last_login_at
    await db
      .from('patients')
      .update({ last_login_at: new Date().toISOString() })
      .eq('id', data.id);

    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Fetch a patient by their UUID.
 * @param {string} patientUUID
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function getPatientById(patientUUID) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('patients')
      .select('*')
      .eq('id', patientUUID)
      .single();

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Search patients by unique ID, NIC, name, or phone for admin use.
 * @param {string} searchTerm
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function searchPatients(searchTerm) {
  try {
    const db = getDB();
    const term = searchTerm.trim();

    const { data, error } = await db
      .from('patients')
      .select('id, unique_patient_id, full_name, nic_number, phone_number, age, gender')
      .or(
        `unique_patient_id.ilike.%${term}%,` +
        `full_name.ilike.%${term}%,` +
        `nic_number.ilike.%${term}%,` +
        `phone_number.ilike.%${term}%`
      )
      .eq('is_active', true)
      .limit(20);

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Check if a NIC number is already registered.
 * @param {string} nic
 * @returns {Promise<boolean>}
 */
async function isNICTaken(nic) {
  try {
    const db = getDB();
    const { data } = await db
      .from('patients')
      .select('id')
      .eq('nic_number', normalizeNIC(nic))
      .single();
    return !!data;
  } catch {
    return false;
  }
}

/**
 * Check if a phone number is already registered.
 * @param {string} phone
 * @returns {Promise<boolean>}
 */
async function isPhoneTaken(phone) {
  try {
    const db = getDB();
    const { data } = await db
      .from('patients')
      .select('id')
      .eq('phone_number', normalizePhone(phone))
      .single();
    return !!data;
  } catch {
    return false;
  }
}

/* ============================================================
   BOOKING OPERATIONS
   ============================================================ */

/**
 * Fetch OPD bookings for a patient.
 * @param {string} patientId - Patient UUID
 * @param {Object} [filters]
 * @param {string} [filters.status] - Filter by status
 * @param {number} [filters.limit] - Max results (default 10)
 * @param {number} [filters.offset] - Pagination offset
 * @returns {Promise<{data: Array|null, count: number, error: string|null}>}
 */
async function getPatientOPDBookings(patientId, filters = {}) {
  try {
    const db = getDB();
    const limit = filters.limit || 10;
    const offset = filters.offset || 0;

    let query = db
      .from('opd_bookings')
      .select(`
        *,
        opd_slot_templates (
          start_time,
          end_time,
          day_of_week
        )
      `, { count: 'exact' })
      .eq('patient_id', patientId)
      .order('booking_date', { ascending: false })
      .order('booked_at',    { ascending: false })   // booked_at = TIMESTAMPTZ on opd_bookings
      .range(offset, offset + limit - 1);

    if (filters.status) {
      query = query.eq('status', filters.status);
    }

    const { data, error, count } = await query;
    if (error) return { data: null, count: 0, error: error.message };
    return { data, count: count || 0, error: null };
  } catch (err) {
    return { data: null, count: 0, error: err.message };
  }
}

/**
 * Fetch clinic bookings for a patient.
 * @param {string} patientId - Patient UUID
 * @param {Object} [filters]
 * @returns {Promise<{data: Array|null, count: number, error: string|null}>}
 */
async function getPatientClinicBookings(patientId, filters = {}) {
  try {
    const db = getDB();
    const limit = filters.limit || 10;
    const offset = filters.offset || 0;

    let query = db
      .from('clinic_bookings')
      .select(`
        *,
        clinic_schedules (
          clinic_name,
          doctor_name,
          start_time,
          end_time,
          day_of_week
        )
      `, { count: 'exact' })
      .eq('patient_id', patientId)
      .order('booking_date', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters.status) {
      query = query.eq('status', filters.status);
    }

    const { data, error, count } = await query;
    if (error) return { data: null, count: 0, error: error.message };
    return { data, count: count || 0, error: null };
  } catch (err) {
    return { data: null, count: 0, error: err.message };
  }
}

/**
 * Get all upcoming bookings for a patient (OPD + Clinic combined).
 * @param {string} patientId - Patient UUID
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getPatientUpcomingBookings(patientId) {
  try {
    const db = getDB();
    const today = getColomboDateString();

    const [opdResult, clinicResult] = await Promise.all([
      db
        .from('opd_bookings')
        .select(`*, opd_slot_templates(start_time, end_time)`)
        .eq('patient_id', patientId)
        .gte('booking_date', today)
        .in('status', ['pending', 'verified', 'in_consultation'])
        .order('booking_date', { ascending: true }),

      db
        .from('clinic_bookings')
        .select(`*, clinic_schedules(clinic_name, doctor_name, start_time, end_time)`)
        .eq('patient_id', patientId)
        .gte('booking_date', today)
        .in('status', ['pending', 'verified', 'in_consultation'])
        .order('booking_date', { ascending: true }),
    ]);

    if (opdResult.error) return { data: null, error: opdResult.error.message };
    if (clinicResult.error) return { data: null, error: clinicResult.error.message };

    // Tag each booking by type
    const opdBookings = (opdResult.data || []).map(b => ({ ...b, booking_type: 'opd' }));
    const clinicBookings = (clinicResult.data || []).map(b => ({ ...b, booking_type: 'clinic' }));

    // Merge and sort by date
    const combined = [...opdBookings, ...clinicBookings].sort((a, b) =>
      a.booking_date.localeCompare(b.booking_date)
    );

    return { data: combined, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Cancel a patient's OPD booking.
 * @param {string} bookingId - Booking UUID
 * @param {string} patientId - Patient UUID (for security check)
 * @param {string} [reason]
 * @returns {Promise<{error: string|null}>}
 */
async function cancelOPDBooking(bookingId, patientId, reason = 'Cancelled by patient') {
  try {
    const db = getDB();
    const { error } = await db
      .from('opd_bookings')
      .update({ status: 'cancelled' })
      .eq('id', bookingId)
      .eq('patient_id', patientId)
      .in('status', ['pending']);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Cancel a patient's clinic booking.
 * @param {string} bookingId
 * @param {string} patientId
 * @param {string} [reason]
 * @returns {Promise<{error: string|null}>}
 */
async function cancelClinicBooking(bookingId, patientId, reason = 'Cancelled by patient') {
  try {
    const db = getDB();
    const { error } = await db
      .from('clinic_bookings')
      .update({ status: 'cancelled' })
      .eq('id', bookingId)
      .eq('patient_id', patientId)
      .in('status', ['pending']);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Book an OPD slot using the atomic Supabase function.
 * @param {string} patientId
 * @param {string} bookingDate - "YYYY-MM-DD"
 * @param {string} templateId - UUID
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function bookOPDSlot(patientId, bookingDate, templateId) {
  try {
    const db = getDB();
    const { data, error } = await db.rpc('book_opd_slot', {
      p_patient_id: patientId,
      p_booking_date: bookingDate,
      p_template_id: templateId,
    });

    if (error) return { data: null, error: error.message };
    if (!data.success) return { data: null, error: data.error };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Book a clinic slot directly into clinic_bookings table.
 * clinicId = schedule UUID (id from clinic_schedules row).
 * @param {string} patientId
 * @param {string} scheduleId - UUID of clinic_schedules row
 * @param {string} bookingDate - "YYYY-MM-DD"
 * @param {string} templateId - same as scheduleId (we use schedule as template)
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function bookClinicSlot(patientId, scheduleId, bookingDate, templateId) {
  try {
    const db = getDB();

    // Count existing bookings for this schedule+date to assign slot number
    const { count, error: countErr } = await db
      .from('clinic_bookings')
      .select('*', { count: 'exact', head: true })
      .eq('schedule_id', scheduleId)
      .eq('booking_date', bookingDate);

    if (countErr) return { data: null, error: countErr.message };

    const slotNumber = (count || 0) + 1;

    // Check capacity against schedule max_slots
    const { data: sched, error: schedErr } = await db
      .from('clinic_schedules')
      .select('max_slots')
      .eq('id', scheduleId)
      .single();

    if (schedErr) return { data: null, error: schedErr.message };
    if (slotNumber > sched.max_slots) {
      return { data: null, error: 'This clinic session is fully booked for the selected date.' };
    }

    // Check for duplicate booking
    const { data: existing, error: dupErr } = await db
      .from('clinic_bookings')
      .select('id')
      .eq('patient_id', patientId)
      .eq('schedule_id', scheduleId)
      .eq('booking_date', bookingDate)
      .maybeSingle();

    if (dupErr) return { data: null, error: dupErr.message };
    if (existing) return { data: null, error: 'You already have a booking for this clinic session on this date.' };

    // Insert the booking — use slot_number (actual DB column name)
    const { data: booking, error: insertErr } = await db
      .from('clinic_bookings')
      .insert({
        patient_id: patientId,
        schedule_id: scheduleId,
        booking_date: bookingDate,
        slot_number: slotNumber,
        status: 'pending',
      })
      .select()
      .single();

    if (insertErr) return { data: null, error: insertErr.message };

    return {
      data: {
        success: true,
        booking_id: booking.id,
        slot_number: slotNumber,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/* ============================================================
   SLOT TEMPLATE OPERATIONS
   ============================================================ */

/**
 * Get OPD slot templates for a given day of week.
 * @param {number} dayOfWeek - 0 (Sun) to 6 (Sat)
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getOPDTemplatesByDay(dayOfWeek) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('opd_slot_templates')
      .select('*')
      .eq('day_of_week', dayOfWeek)
      .eq('is_active', true)
      .order('start_time', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get OPD slot availability for a specific date using the Supabase function.
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getOPDAvailability(dateStr) {
  try {
    const db = getDB();
    const { data, error } = await db.rpc('get_opd_availability', { p_date: dateStr });
    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get clinic slot availability for a specific date.
 * clinicId = clinic_name string (from clinic_schedules).
 * Returns same shape as OPD availability: array of template objects with available/booked_count.
 * @param {string} clinicId - clinic_name value
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getClinicAvailability(clinicId, dateStr) {
  try {
    const db = getDB();

    // Get the day of week for the requested date (0=Sun..6=Sat)
    const dow = new Date(dateStr + 'T00:00:00').getDay();

    // Fetch all active schedules for this clinic on this day of week
    const { data: schedules, error: schedErr } = await db
      .from('clinic_schedules')
      .select('*')
      .eq('clinic_name', clinicId)
      .eq('day_of_week', dow)
      .eq('is_active', true)
      .order('start_time', { ascending: true });

    if (schedErr) return { data: null, error: schedErr.message };
    if (!schedules || schedules.length === 0) return { data: [], error: null };

    // For each schedule, count how many bookings exist for that date
    const results = await Promise.all(schedules.map(async (sched) => {
      const { count } = await db
        .from('clinic_bookings')
        .select('*', { count: 'exact', head: true })
        .eq('schedule_id', sched.id)
        .eq('booking_date', dateStr);

      const bookedCount = count || 0;
      const available = Math.max(0, sched.max_slots - bookedCount);

      return {
        template_id: sched.id,      // schedule UUID used as template_id
        schedule_id: sched.id,
        clinic_name: sched.clinic_name,
        doctor_name: sched.doctor_name,
        start_time: sched.start_time,
        end_time: sched.end_time,
        max_slots: sched.max_slots,
        booked_count: bookedCount,
        available: available,
        day_of_week: sched.day_of_week,
        room: sched.room || null,
      };
    }));

    return { data: results, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get all OPD templates (all days) for admin management.
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getAllOPDTemplates() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('opd_slot_templates')
      .select('*')
      .order('day_of_week', { ascending: true })
      .order('start_time', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Create a new OPD slot template.
 * @param {Object} templateData
 * @param {string} adminId
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function createOPDTemplate(templateData, adminId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('opd_slot_templates')
      .insert({ ...templateData, created_by: adminId })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return { data: null, error: 'A time slot already exists at this start time for this day.' };
      }
      return { data: null, error: error.message };
    }
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Update an OPD slot template.
 * @param {string} templateId
 * @param {Object} updates
 * @returns {Promise<{error: string|null}>}
 */
async function updateOPDTemplate(templateId, updates) {
  try {
    const db = getDB();
    const { error } = await db
      .from('opd_slot_templates')
      .update(updates)
      .eq('id', templateId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Soft-delete (deactivate) an OPD slot template.
 * @param {string} templateId
 * @returns {Promise<{error: string|null}>}
 */
async function deactivateOPDTemplate(templateId) {
  return updateOPDTemplate(templateId, { is_active: false });
}

/**
 * Get all clinic schedules for a clinic by clinic_name (all days).
 * clinicId is actually the clinic_name string from clinic_schedules.
 * @param {string} clinicId - clinic_name value
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getClinicTemplates(clinicId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('clinic_schedules')
      .select('*')
      .eq('clinic_name', clinicId)
      .eq('is_active', true)
      .order('day_of_week', { ascending: true })
      .order('start_time', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Create a clinic slot template.
 * @param {Object} templateData
 * @param {string} adminId
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function createClinicTemplate(templateData, adminId) {
  try {
    const db = getDB();
    // FIX: was 'clinic_slot_templates' (table doesn't exist).
    // clinic_schedules is the correct table for clinic slot definitions.
    const { data, error } = await db
      .from('clinic_schedules')
      .insert({ ...templateData, created_by: adminId })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return { data: null, error: 'A time slot already exists at this start time for this clinic/day.' };
      }
      return { data: null, error: error.message };
    }
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Soft-delete (deactivate) a clinic slot template.
 * @param {string} templateId
 * @returns {Promise<{error: string|null}>}
 */
async function deactivateClinicTemplate(templateId) {
  try {
    const db = getDB();
    // FIX: was 'clinic_slot_templates' (table doesn't exist).
    const { error } = await db
      .from('clinic_schedules')
      .update({ is_active: false })
      .eq('id', templateId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/* ============================================================
   CLINIC OPERATIONS
   ============================================================ */

/**
 * Get all active clinics.
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getActiveClinics() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('clinics')
      .select('*')
      .eq('is_active', true)
      .order('clinic_name', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get all clinics (active + inactive) for admin management.
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getAllClinics() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('clinics')
      .select('*')
      .order('clinic_name', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Create a new clinic.
 * @param {Object} clinicData
 * @param {string} adminId
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function createClinic(clinicData, adminId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('clinics')
      .insert({ ...clinicData, created_by: adminId })
      .select()
      .single();

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Update a clinic.
 * @param {string} clinicId
 * @param {Object} updates
 * @returns {Promise<{error: string|null}>}
 */
async function updateClinic(clinicId, updates) {
  try {
    const db = getDB();
    const { error } = await db
      .from('clinics')
      .update(updates)
      .eq('id', clinicId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/* ============================================================
   BLOCKED DATES OPERATIONS
   ============================================================ */

/**
 * Get all blocked dates (future and past).
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getBlockedDates() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('blocked_dates')
      .select('*')
      .order('blocked_date', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get blocked dates as an array of date strings for calendar display.
 * @returns {Promise<string[]>} Array of "YYYY-MM-DD" strings
 */
async function getBlockedDateStrings() {
  const { data } = await getBlockedDates();
  if (!data) return [];
  return data.map(row => row.blocked_date);
}

/**
 * Add a blocked date.
 * @param {string} date - "YYYY-MM-DD"
 * @param {string} reason
 * @param {string} adminId
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function addBlockedDate(date, reason, adminId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('blocked_dates')
      .insert({ blocked_date: date, reason, blocked_by: adminId })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return { data: null, error: 'This date is already blocked.' };
      }
      return { data: null, error: error.message };
    }
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Remove a blocked date.
 * @param {string} blockedDateId - UUID
 * @returns {Promise<{error: string|null}>}
 */
async function removeBlockedDate(blockedDateId) {
  try {
    const db = getDB();
    const { error } = await db
      .from('blocked_dates')
      .delete()
      .eq('id', blockedDateId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Count bookings on a specific date (used for block-date warning).
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<number>}
 */
async function countBookingsOnDate(dateStr) {
  try {
    const db = getDB();
    const [opdResult, clinicResult] = await Promise.all([
      db
        .from('opd_bookings')
        .select('id', { count: 'exact', head: true })
        .eq('booking_date', dateStr)
        .not('status', 'in', '("cancelled","no_show")'),
      db
        .from('clinic_bookings')
        .select('id', { count: 'exact', head: true })
        .eq('booking_date', dateStr)
        .not('status', 'in', '("cancelled","no_show")'),
    ]);

    return (opdResult.count || 0) + (clinicResult.count || 0);
  } catch {
    return 0;
  }
}

/* ============================================================
   ADMIN QUEUE / BOOKING STATUS OPERATIONS
   ============================================================ */

/**
 * Get today's OPD queue for admin.
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getTodaysOPDQueue(dateStr) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('opd_bookings')
      .select(`
        *,
        patients (
          unique_patient_id,
          full_name,
          nic_number,
          phone_number,
          age,
          gender
        ),
        opd_slot_templates (
          start_time,
          end_time
        )
      `)
      .eq('booking_date', dateStr)
      .order('template_id', { ascending: true })   // template_id = FK to opd_slot_templates
      .order('slot_number', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get today's clinic queue for admin.
 * @param {string} clinicId
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getTodaysClinicQueue(clinicId, dateStr) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('clinic_bookings')
      .select(`
        *,
        patients (
          unique_patient_id,
          full_name,
          nic_number,
          phone_number,
          age,
          gender
        ),
        clinic_schedules (
          clinic_name,
          doctor_name,
          start_time,
          end_time
        )
      `)
      .eq('schedule_id', clinicId)
      .eq('booking_date', dateStr)
      .order('slot_number', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Update a booking's status (OPD or clinic).
 * @param {string} bookingType - 'opd' | 'clinic'
 * @param {string} bookingId - UUID
 * @param {string} newStatus
 * @param {string} adminId - UUID of admin making the change
 * @returns {Promise<{error: string|null}>}
 */
async function updateBookingStatus(bookingType, bookingId, newStatus, adminId) {
  try {
    const db = getDB();
    const table = bookingType === 'opd' ? 'opd_bookings' : 'clinic_bookings';

    const updates = { status: newStatus };
    if (newStatus === 'verified') {
      updates.verified_by = adminId;
      updates.verified_at = new Date().toISOString();
    }

    const { error } = await db
      .from(table)
      .update(updates)
      .eq('id', bookingId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/* ============================================================
   PRESCRIPTION OPERATIONS
   ============================================================ */

/**
 * Issue a prescription.
 * @param {Object} prescriptionData
 * @param {string} adminId
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function issuePrescription(prescriptionData, adminId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('prescriptions')
      .insert({ ...prescriptionData, issued_by: adminId })
      .select()
      .single();

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Get prescriptions for a patient.
 * @param {string} patientId
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getPatientPrescriptions(patientId) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('prescriptions')
      .select(`
        *,
        admin_users!prescriptions_issued_by_fkey (
          full_name
        )
      `)
      .eq('patient_id', patientId)
      .order('issued_at', { ascending: false });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Mark a prescription as collected by pharmacy.
 * @param {string} prescriptionId
 * @param {string} adminId
 * @returns {Promise<{error: string|null}>}
 */
async function markPrescriptionCollected(prescriptionId, adminId) {
  try {
    const db = getDB();
    const { error } = await db
      .from('prescriptions')
      .update({
        pharmacy_collected: true,
        collected_at: new Date().toISOString(),
        collected_by_admin: adminId,
      })
      .eq('id', prescriptionId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/* ============================================================
   ADMIN USER OPERATIONS
   ============================================================ */

/**
 * Get all admin users.
 * @returns {Promise<{data: Array|null, error: string|null}>}
 */
async function getAllAdmins() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('admin_users')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Fetch admin record by their Supabase Auth UID.
 * Uses RPC function to bypass RLS on first login.
 * @param {string} authUid
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function getAdminByAuthId(authUid) {
  try {
    const db = getDB();

    // Primary: RPC with SECURITY DEFINER — bypasses RLS, works on first login
    // get_admin_by_id() is defined in schema.sql
    const { data: rpcData, error: rpcError } = await db
      .rpc('get_admin_by_id', { p_id: authUid });

    if (!rpcError && rpcData && rpcData.length > 0) {
      return { data: rpcData[0], error: null };
    }

    // Fallback: direct query (works once admin is logged in and RLS allows self-read)
    const { data, error } = await db
      .from('admin_users')
      .select('*')
      .eq('id', authUid)
      .eq('is_active', true)
      .maybeSingle();

    if (error) return { data: null, error: error.message };
    if (!data)  return { data: null, error: 'Admin account not found or inactive.' };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Toggle admin active status.
 * @param {string} adminId - UUID
 * @param {boolean} isActive
 * @returns {Promise<{error: string|null}>}
 */
async function setAdminActiveStatus(adminId, isActive) {
  try {
    const db = getDB();
    const { error } = await db
      .from('admin_users')
      .update({ is_active: isActive })
      .eq('id', adminId);

    if (error) return { error: error.message };
    return { error: null };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Insert an admin_users record (called after Supabase Auth user creation).
 * @param {Object} adminData - { id, full_name, email, role, created_by }
 * @returns {Promise<{data: Object|null, error: string|null}>}
 */
async function insertAdminRecord(adminData) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('admin_users')
      .insert(adminData)
      .select()
      .single();

    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/* ============================================================
   AUDIT LOG OPERATIONS
   ============================================================ */

/**
 * Write an audit log entry.
 * @param {Object} logData
 * @param {string} logData.admin_id
 * @param {string} logData.action_type
 * @param {string} [logData.target_table]
 * @param {string} [logData.target_id]
 * @param {Object} [logData.details]
 * @returns {Promise<{error: string|null}>}
 */
async function writeAuditLog(logData) {
  try {
    const db = getDB();
    const { error } = await db.from('audit_logs').insert({
      admin_id: logData.admin_id,
      action_type: logData.action_type,
      target_table: logData.target_table || null,
      target_id: logData.target_id || null,
      details: logData.details || null,
      performed_at: new Date().toISOString(),
    });

    if (error) {
      console.warn('Audit log write failed:', error.message);
      return { error: error.message };
    }
    return { error: null };
  } catch (err) {
    console.warn('Audit log exception:', err.message);
    return { error: err.message };
  }
}

/**
 * Fetch paginated audit logs for super admin.
 * @param {Object} filters
 * @param {string} [filters.adminId]
 * @param {string} [filters.actionType]
 * @param {string} [filters.dateFrom]
 * @param {string} [filters.dateTo]
 * @param {number} [filters.limit]
 * @param {number} [filters.offset]
 * @returns {Promise<{data: Array|null, count: number, error: string|null}>}
 */
async function getAuditLogs(filters = {}) {
  try {
    const db = getDB();
    const limit = filters.limit || 50;
    const offset = filters.offset || 0;

    let query = db
      .from('audit_logs')
      .select(`
        *,
        admin_users (
          full_name,
          role,
          email
        )
      `, { count: 'exact' })
      .order('performed_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters.adminId) query = query.eq('admin_id', filters.adminId);
    if (filters.actionType) query = query.eq('action_type', filters.actionType);
    if (filters.dateFrom) query = query.gte('performed_at', filters.dateFrom);
    if (filters.dateTo) query = query.lte('performed_at', filters.dateTo);

    const { data, error, count } = await query;
    if (error) return { data: null, count: 0, error: error.message };
    return { data, count: count || 0, error: null };
  } catch (err) {
    return { data: null, count: 0, error: err.message };
  }
}

/* ============================================================
   REPORTS / ANALYTICS
   ============================================================ */

/**
 * Get today's OPD stats for the dashboard.
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {Promise<Object>} { total, completed, noShow, pending }
 */
async function getTodaysOPDStats(dateStr) {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('opd_bookings')
      .select('status')
      .eq('booking_date', dateStr);

    if (error || !data) return { total: 0, completed: 0, noShow: 0, pending: 0 };

    return {
      total: data.length,
      completed: data.filter(b => b.status === 'completed').length,
      noShow: data.filter(b => b.status === 'no_show').length,
      pending: data.filter(b => b.status === 'pending').length,
    };
  } catch {
    return { total: 0, completed: 0, noShow: 0, pending: 0 };
  }
}

/**
 * Get monthly registration count for the last 12 months.
 * @returns {Promise<Array<{month: string, count: number}>>}
 */
async function getMonthlyRegistrations() {
  try {
    const db = getDB();
    const { data, error } = await db
      .from('patients')
      .select('created_at')
      .order('created_at', { ascending: true });

    if (error || !data) return [];

    // Group by year-month
    const counts = {};
    data.forEach(row => {
      const date = new Date(row.created_at);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      counts[key] = (counts[key] || 0) + 1;
    });

    // Return last 12 months
    const result = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      result.push({
        month: new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric' }).format(d),
        count: counts[key] || 0,
      });
    }
    return result;
  } catch {
    return [];
  }
}

/* ============================================================
   REALTIME SUBSCRIPTIONS
   ============================================================ */

/**
 * Subscribe to realtime updates for OPD bookings (today's date).
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {Function} callback - Called with the payload on change
 * @returns {Object} Supabase channel (call .unsubscribe() to clean up)
 */
function subscribeToOPDBookings(dateStr, callback) {
  const db = getDB();
  return db
    .channel(`opd_bookings_${dateStr}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'opd_bookings',
        filter: `booking_date=eq.${dateStr}`,
      },
      callback
    )
    .subscribe();
}

/**
 * Subscribe to realtime updates for prescriptions for a patient.
 * @param {string} patientId - Patient UUID
 * @param {Function} callback
 * @returns {Object} Supabase channel
 */
function subscribeToPrescriptions(patientId, callback) {
  const db = getDB();
  return db
    .channel(`prescriptions_${patientId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'prescriptions',
        filter: `patient_id=eq.${patientId}`,
      },
      callback
    )
    .subscribe();
}

/* ============================================================
   AUTO-INITIALIZE ON LOAD
   ============================================================ */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    try { initSupabase(); } catch (err) { console.error('Supabase init failed:', err.message); }
  });
} else {
  try { initSupabase(); } catch (err) { console.error('Supabase init failed:', err.message); }
}
