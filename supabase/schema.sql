-- ============================================================
-- AMH HOSPITAL PATIENT MANAGEMENT SYSTEM
-- Supabase SQL Schema — Complete Fixed Setup (v2)
-- Ashraff Memorial Hospital, Kalmunai
--
-- HOW TO USE:
--   1. Open Supabase project → SQL Editor → New Query
--   2. Paste this entire file and click "Run"
--   3. Done — all tables, RPCs, triggers, RLS and seed data
--      are created in one shot.
--
-- FIXES IN v2:
--   • Table renamed: admins → admin_users  (supabase.js was using admin_users)
--   • admin_users: added created_by, renamed last_login → last_login_at
--   • admin_users roles: added opd_admin, clinic_admin, pharmacy_admin, user_creator
--   • opd_slot_templates: added day_of_week, created_by; renamed max_patients→max_slots
--   • opd_bookings: renamed slot_id→template_id; added booked_at, verified_by, verified_at
--   • opd_bookings status CHECK fixed: pending/verified/in_consultation/seen/cancelled/no_show
--   • clinic_schedules: days_of_week[]→day_of_week INTEGER; max_patients→max_slots; added created_by, room
--   • clinic_bookings: added verified_by, verified_at; fixed status CHECK
--   • clinics: new table (supabase.js getActiveClinics/createClinic uses it)
--   • prescriptions: added pharmacy_collected, collected_at, collected_by_admin
--   • patients: added last_login_at, created_by_admin
--   • audit_logs: action→action_type; created_at→performed_at; table_name→target_table; record_id→target_id
--   • generate_patient_id trigger renamed to trg_fn_generate_patient_id
--   • New callable RPC: generate_patient_id() RETURNS TEXT
--   • New RPC: book_opd_slot()
--   • New RPC: get_opd_availability()
--   • New RPC: get_admin_by_id()
--   • All RLS policies updated to reference admin_users
--   • patient_id_counters counter resets per year (Asia/Colombo timezone)
-- ============================================================


-- ============================================================
-- EXTENSIONS
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";


-- ============================================================
-- SHARED: auto-update updated_at
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


-- ============================================================
-- 1. ADMIN USERS
--    Linked 1-to-1 with Supabase Auth (auth.users).
--
--    Roles:
--      super_admin    — full access, manage admins
--      admin          — general admin (OPD + clinic)
--      opd_admin      — OPD queue management only
--      clinic_admin   — Clinic queue management only
--      pharmacy_admin — Pharmacy dispensing only
--      user_creator   — Can only register patients (kiosk admin)
--      pharmacy       — alias kept for backward compat
-- ============================================================
CREATE TABLE IF NOT EXISTS public.admin_users (
  id           UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email        TEXT        NOT NULL UNIQUE,
  full_name    TEXT        NOT NULL,
  role         TEXT        NOT NULL DEFAULT 'admin'
                           CHECK (role IN (
                             'super_admin', 'admin',
                             'opd_admin', 'clinic_admin',
                             'pharmacy_admin', 'user_creator', 'pharmacy'
                           )),
  is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  last_login_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_admin_users_updated_at
  BEFORE UPDATE ON public.admin_users
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 2. PATIENT ID COUNTER  (year-based, resets each Jan 1)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.patient_id_counters (
  year        INTEGER PRIMARY KEY,
  last_number INTEGER NOT NULL DEFAULT 0
);


-- ============================================================
-- 3. PATIENTS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.patients (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  unique_patient_id TEXT        UNIQUE,             -- auto-filled by trigger/RPC
  full_name         TEXT        NOT NULL,
  age               INTEGER     CHECK (age >= 0 AND age <= 150),
  gender            TEXT        CHECK (gender IN ('Male', 'Female', 'Other')),
  nic_number        TEXT        UNIQUE,
  phone_number      TEXT,
  address           TEXT,
  guardian_name     TEXT,
  guardian_phone    TEXT,
  blood_group       TEXT,
  is_active         BOOLEAN     NOT NULL DEFAULT TRUE,
  registered_by     TEXT        DEFAULT 'kiosk',
  created_by_admin  UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  last_login_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Trigger function (BEFORE INSERT) ─────────────────────────
-- Named trg_fn_generate_patient_id to avoid conflict with the
-- callable RPC function named generate_patient_id().
CREATE OR REPLACE FUNCTION public.trg_fn_generate_patient_id()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  seq_num  INTEGER;
  year_int INTEGER;
  year_str TEXT;
BEGIN
  IF NEW.unique_patient_id IS NULL OR NEW.unique_patient_id = '' THEN
    year_int := EXTRACT(YEAR FROM NOW() AT TIME ZONE 'Asia/Colombo')::INTEGER;
    year_str := year_int::TEXT;

    INSERT INTO public.patient_id_counters (year, last_number)
    VALUES (year_int, 1)
    ON CONFLICT (year) DO UPDATE
      SET last_number = patient_id_counters.last_number + 1
    RETURNING last_number INTO seq_num;

    NEW.unique_patient_id := 'AMH' || year_str || LPAD(seq_num::TEXT, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_generate_patient_id
  BEFORE INSERT ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_generate_patient_id();

CREATE OR REPLACE TRIGGER trg_patients_updated_at
  BEFORE UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 4. CLINICS  (master list of clinic names)
--    supabase.js: getActiveClinics(), getAllClinics(), createClinic()
-- ============================================================
CREATE TABLE IF NOT EXISTS public.clinics (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_name  TEXT        NOT NULL UNIQUE,
  description  TEXT,
  is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_clinics_updated_at
  BEFORE UPDATE ON public.clinics
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 5. OPD SLOT TEMPLATES
--    One row per time slot per day-of-week.
--    day_of_week: 0=Sun, 1=Mon … 6=Sat
-- ============================================================
CREATE TABLE IF NOT EXISTS public.opd_slot_templates (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  day_of_week  INTEGER     NOT NULL CHECK (day_of_week >= 0 AND day_of_week <= 6),
  start_time   TIME        NOT NULL,
  end_time     TIME        NOT NULL,
  max_slots    INTEGER     NOT NULL DEFAULT 20 CHECK (max_slots > 0),
  label        TEXT,
  is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (day_of_week, start_time)
);

CREATE OR REPLACE TRIGGER trg_opd_slot_templates_updated_at
  BEFORE UPDATE ON public.opd_slot_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 6. BLOCKED DATES  (OPD closed on these dates)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.blocked_dates (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  blocked_date DATE        NOT NULL UNIQUE,
  reason       TEXT,
  blocked_by   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ============================================================
-- 7. OPD BOOKINGS
--    template_id → opd_slot_templates.id
--    Statuses: pending → verified → in_consultation → seen | no_show | cancelled
-- ============================================================
CREATE TABLE IF NOT EXISTS public.opd_bookings (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID        NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  template_id  UUID        NOT NULL REFERENCES public.opd_slot_templates(id) ON DELETE RESTRICT,
  booking_date DATE        NOT NULL,
  slot_number  INTEGER     NOT NULL CHECK (slot_number > 0),
  status       TEXT        NOT NULL DEFAULT 'pending'
                           CHECK (status IN (
                             'pending', 'verified', 'in_consultation',
                             'seen', 'cancelled', 'no_show'
                           )),
  booked_by    UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  verified_by  UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  verified_at  TIMESTAMPTZ,
  notes        TEXT,
  booked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (template_id, booking_date, slot_number)
);

CREATE OR REPLACE TRIGGER trg_opd_bookings_updated_at
  BEFORE UPDATE ON public.opd_bookings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 8. CLINIC SCHEDULES
--    One row per clinic per day-of-week per time slot.
--    day_of_week: 0=Sun … 6=Sat  (single integer, NOT array)
--    clinic_name references clinics.clinic_name (soft FK for flexibility)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.clinic_schedules (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_name  TEXT        NOT NULL,
  doctor_name  TEXT,
  day_of_week  INTEGER     NOT NULL CHECK (day_of_week >= 0 AND day_of_week <= 6),
  start_time   TIME,
  end_time     TIME,
  max_slots    INTEGER     NOT NULL DEFAULT 20 CHECK (max_slots > 0),
  room         TEXT,
  is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_clinic_schedules_updated_at
  BEFORE UPDATE ON public.clinic_schedules
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 9. CLINIC BOOKINGS
--    schedule_id → clinic_schedules.id
-- ============================================================
CREATE TABLE IF NOT EXISTS public.clinic_bookings (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID        NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  schedule_id  UUID        NOT NULL REFERENCES public.clinic_schedules(id) ON DELETE RESTRICT,
  booking_date DATE        NOT NULL,
  token_number INTEGER     NOT NULL CHECK (token_number > 0),
  slot_number  INTEGER,
  status       TEXT        NOT NULL DEFAULT 'pending'
                           CHECK (status IN (
                             'pending', 'verified', 'in_consultation',
                             'seen', 'cancelled', 'no_show'
                           )),
  booked_by    UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  verified_by  UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  verified_at  TIMESTAMPTZ,
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (schedule_id, booking_date, token_number)
);

CREATE OR REPLACE TRIGGER trg_clinic_bookings_updated_at
  BEFORE UPDATE ON public.clinic_bookings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 10. PRESCRIPTIONS
--     booking_id references opd_bookings.id or clinic_bookings.id
--     pharmacy_collected tracks dispensing workflow
-- ============================================================
CREATE TABLE IF NOT EXISTS public.prescriptions (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id           UUID        NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  booking_id           UUID,
  booking_type         TEXT        CHECK (booking_type IN ('opd', 'clinic')),
  diagnosis            TEXT        NOT NULL,
  medicines            TEXT        NOT NULL,
  notes                TEXT,
  doctor_name          TEXT,
  doctor_reg_number    TEXT,
  valid_until          DATE,
  issued_by            UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  issued_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dispensed            BOOLEAN     NOT NULL DEFAULT FALSE,
  pharmacy_collected   BOOLEAN     NOT NULL DEFAULT FALSE,
  collected_at         TIMESTAMPTZ,
  collected_by_admin   UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER trg_prescriptions_updated_at
  BEFORE UPDATE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================
-- 11. PHARMACY DISPENSES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.pharmacy_dispenses (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id  UUID        NOT NULL REFERENCES public.prescriptions(id) ON DELETE CASCADE,
  patient_id       UUID        NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  dispensed_by     UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  dispensed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes            TEXT,
  status           TEXT        NOT NULL DEFAULT 'dispensed'
                               CHECK (status IN ('dispensed', 'partial', 'not_available')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Auto-mark prescription.dispensed = TRUE on pharmacy dispense
CREATE OR REPLACE FUNCTION public.mark_prescription_dispensed()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('dispensed', 'partial') THEN
    UPDATE public.prescriptions
    SET dispensed = TRUE, updated_at = NOW()
    WHERE id = NEW.prescription_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_mark_prescription_dispensed
  AFTER INSERT ON public.pharmacy_dispenses
  FOR EACH ROW EXECUTE FUNCTION public.mark_prescription_dispensed();


-- ============================================================
-- 12. AUDIT LOGS  (append-only)
--     Columns match writeAuditLog() in supabase.js and audit.js:
--       action_type, target_table, target_id, performed_at
-- ============================================================
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id     UUID        REFERENCES public.admin_users(id) ON DELETE SET NULL,
  action_type  TEXT        NOT NULL,
  target_table TEXT,
  target_id    UUID,
  details      JSONB,
  ip_address   TEXT,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ============================================================
-- INDEXES
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_patients_unique_pid    ON public.patients(unique_patient_id);
CREATE INDEX IF NOT EXISTS idx_patients_nic           ON public.patients(nic_number);
CREATE INDEX IF NOT EXISTS idx_patients_phone         ON public.patients(phone_number);
CREATE INDEX IF NOT EXISTS idx_patients_full_name     ON public.patients(full_name);

CREATE INDEX IF NOT EXISTS idx_opd_bookings_patient   ON public.opd_bookings(patient_id);
CREATE INDEX IF NOT EXISTS idx_opd_bookings_date      ON public.opd_bookings(booking_date);
CREATE INDEX IF NOT EXISTS idx_opd_bookings_tmpl_date ON public.opd_bookings(template_id, booking_date);

CREATE INDEX IF NOT EXISTS idx_clinic_bkgs_patient    ON public.clinic_bookings(patient_id);
CREATE INDEX IF NOT EXISTS idx_clinic_bkgs_date       ON public.clinic_bookings(booking_date);
CREATE INDEX IF NOT EXISTS idx_clinic_bkgs_sched_date ON public.clinic_bookings(schedule_id, booking_date);

CREATE INDEX IF NOT EXISTS idx_prescriptions_patient  ON public.prescriptions(patient_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_issued   ON public.prescriptions(issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_booking  ON public.prescriptions(booking_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_dispensed ON public.prescriptions(dispensed);
CREATE INDEX IF NOT EXISTS idx_prescriptions_collected ON public.prescriptions(pharmacy_collected);

CREATE INDEX IF NOT EXISTS idx_pharmacy_rx            ON public.pharmacy_dispenses(prescription_id);
CREATE INDEX IF NOT EXISTS idx_pharmacy_patient       ON public.pharmacy_dispenses(patient_id);

CREATE INDEX IF NOT EXISTS idx_audit_admin            ON public.audit_logs(admin_id);
CREATE INDEX IF NOT EXISTS idx_audit_performed        ON public.audit_logs(performed_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action           ON public.audit_logs(action_type);

CREATE INDEX IF NOT EXISTS idx_opd_slots_dow          ON public.opd_slot_templates(day_of_week, is_active);
CREATE INDEX IF NOT EXISTS idx_clinic_sched_name_dow  ON public.clinic_schedules(clinic_name, day_of_week);


-- ============================================================
-- RLS — ROW LEVEL SECURITY
-- ============================================================
ALTER TABLE public.admin_users         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_id_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinics             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opd_slot_templates  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_dates       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opd_bookings        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinic_schedules    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinic_bookings     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pharmacy_dispenses  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs          ENABLE ROW LEVEL SECURITY;


-- ── Helper functions ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE id = auth.uid() AND is_active = TRUE
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_role()
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE r TEXT;
BEGIN
  SELECT role INTO r FROM public.admin_users
  WHERE id = auth.uid() AND is_active = TRUE;
  RETURN r;
END;
$$;


-- ── ADMIN USERS ───────────────────────────────────────────────
DROP POLICY IF EXISTS "admin_users_select" ON public.admin_users;
DROP POLICY IF EXISTS "admin_users_insert" ON public.admin_users;
DROP POLICY IF EXISTS "admin_users_update" ON public.admin_users;
DROP POLICY IF EXISTS "admin_users_delete" ON public.admin_users;

CREATE POLICY "admin_users_select" ON public.admin_users
  FOR SELECT USING (public.is_active_admin());

CREATE POLICY "admin_users_insert" ON public.admin_users
  FOR INSERT WITH CHECK (public.admin_role() = 'super_admin');

CREATE POLICY "admin_users_update" ON public.admin_users
  FOR UPDATE USING (public.admin_role() = 'super_admin');

CREATE POLICY "admin_users_delete" ON public.admin_users
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── PATIENT ID COUNTERS ────────────────────────────────────────
-- Trigger runs as SECURITY DEFINER so no direct write policy needed.
DROP POLICY IF EXISTS "counters_select" ON public.patient_id_counters;
CREATE POLICY "counters_select" ON public.patient_id_counters
  FOR SELECT USING (public.admin_role() = 'super_admin');


-- ── PATIENTS ──────────────────────────────────────────────────
DROP POLICY IF EXISTS "patients_select_admin"  ON public.patients;
DROP POLICY IF EXISTS "patients_select_anon"   ON public.patients;
DROP POLICY IF EXISTS "patients_insert_admin"  ON public.patients;
DROP POLICY IF EXISTS "patients_insert_anon"   ON public.patients;
DROP POLICY IF EXISTS "patients_update_admin"  ON public.patients;

CREATE POLICY "patients_select_admin" ON public.patients
  FOR SELECT USING (public.is_active_admin());

CREATE POLICY "patients_select_anon" ON public.patients
  FOR SELECT USING (auth.role() = 'anon');

CREATE POLICY "patients_insert_admin" ON public.patients
  FOR INSERT WITH CHECK (public.is_active_admin());

CREATE POLICY "patients_insert_anon" ON public.patients
  FOR INSERT WITH CHECK (auth.role() = 'anon');

CREATE POLICY "patients_update_admin" ON public.patients
  FOR UPDATE USING (public.is_active_admin());


-- ── CLINICS ───────────────────────────────────────────────────
DROP POLICY IF EXISTS "clinics_select"  ON public.clinics;
DROP POLICY IF EXISTS "clinics_insert"  ON public.clinics;
DROP POLICY IF EXISTS "clinics_update"  ON public.clinics;
DROP POLICY IF EXISTS "clinics_delete"  ON public.clinics;

CREATE POLICY "clinics_select" ON public.clinics
  FOR SELECT USING (TRUE);

CREATE POLICY "clinics_insert" ON public.clinics
  FOR INSERT WITH CHECK (public.admin_role() IN ('super_admin','admin','clinic_admin'));

CREATE POLICY "clinics_update" ON public.clinics
  FOR UPDATE USING (public.admin_role() IN ('super_admin','admin','clinic_admin'));

CREATE POLICY "clinics_delete" ON public.clinics
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── OPD SLOT TEMPLATES ─────────────────────────────────────────
DROP POLICY IF EXISTS "opd_slots_select"  ON public.opd_slot_templates;
DROP POLICY IF EXISTS "opd_slots_insert"  ON public.opd_slot_templates;
DROP POLICY IF EXISTS "opd_slots_update"  ON public.opd_slot_templates;
DROP POLICY IF EXISTS "opd_slots_delete"  ON public.opd_slot_templates;

CREATE POLICY "opd_slots_select" ON public.opd_slot_templates
  FOR SELECT USING (TRUE);

CREATE POLICY "opd_slots_insert" ON public.opd_slot_templates
  FOR INSERT WITH CHECK (public.admin_role() IN ('super_admin','admin','opd_admin'));

CREATE POLICY "opd_slots_update" ON public.opd_slot_templates
  FOR UPDATE USING (public.admin_role() IN ('super_admin','admin','opd_admin'));

CREATE POLICY "opd_slots_delete" ON public.opd_slot_templates
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── BLOCKED DATES ─────────────────────────────────────────────
DROP POLICY IF EXISTS "blocked_dates_select"  ON public.blocked_dates;
DROP POLICY IF EXISTS "blocked_dates_insert"  ON public.blocked_dates;
DROP POLICY IF EXISTS "blocked_dates_update"  ON public.blocked_dates;
DROP POLICY IF EXISTS "blocked_dates_delete"  ON public.blocked_dates;

CREATE POLICY "blocked_dates_select" ON public.blocked_dates
  FOR SELECT USING (TRUE);

CREATE POLICY "blocked_dates_insert" ON public.blocked_dates
  FOR INSERT WITH CHECK (public.admin_role() IN ('super_admin','admin','opd_admin'));

CREATE POLICY "blocked_dates_update" ON public.blocked_dates
  FOR UPDATE USING (public.admin_role() IN ('super_admin','admin','opd_admin'));

CREATE POLICY "blocked_dates_delete" ON public.blocked_dates
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── OPD BOOKINGS ──────────────────────────────────────────────
DROP POLICY IF EXISTS "opd_bkgs_select"  ON public.opd_bookings;
DROP POLICY IF EXISTS "opd_bkgs_insert"  ON public.opd_bookings;
DROP POLICY IF EXISTS "opd_bkgs_update"  ON public.opd_bookings;
DROP POLICY IF EXISTS "opd_bkgs_delete"  ON public.opd_bookings;

CREATE POLICY "opd_bkgs_select" ON public.opd_bookings
  FOR SELECT USING (public.is_active_admin() OR auth.role() = 'anon');

CREATE POLICY "opd_bkgs_insert" ON public.opd_bookings
  FOR INSERT WITH CHECK (public.is_active_admin() OR auth.role() = 'anon');

CREATE POLICY "opd_bkgs_update" ON public.opd_bookings
  FOR UPDATE USING (public.is_active_admin());

CREATE POLICY "opd_bkgs_delete" ON public.opd_bookings
  FOR DELETE USING (public.admin_role() IN ('super_admin','admin'));


-- ── CLINIC SCHEDULES ──────────────────────────────────────────
DROP POLICY IF EXISTS "clinic_sched_select"  ON public.clinic_schedules;
DROP POLICY IF EXISTS "clinic_sched_insert"  ON public.clinic_schedules;
DROP POLICY IF EXISTS "clinic_sched_update"  ON public.clinic_schedules;
DROP POLICY IF EXISTS "clinic_sched_delete"  ON public.clinic_schedules;

CREATE POLICY "clinic_sched_select" ON public.clinic_schedules
  FOR SELECT USING (TRUE);

CREATE POLICY "clinic_sched_insert" ON public.clinic_schedules
  FOR INSERT WITH CHECK (public.admin_role() IN ('super_admin','admin','clinic_admin'));

CREATE POLICY "clinic_sched_update" ON public.clinic_schedules
  FOR UPDATE USING (public.admin_role() IN ('super_admin','admin','clinic_admin'));

CREATE POLICY "clinic_sched_delete" ON public.clinic_schedules
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── CLINIC BOOKINGS ───────────────────────────────────────────
DROP POLICY IF EXISTS "clinic_bkgs_select"  ON public.clinic_bookings;
DROP POLICY IF EXISTS "clinic_bkgs_insert"  ON public.clinic_bookings;
DROP POLICY IF EXISTS "clinic_bkgs_update"  ON public.clinic_bookings;
DROP POLICY IF EXISTS "clinic_bkgs_delete"  ON public.clinic_bookings;

CREATE POLICY "clinic_bkgs_select" ON public.clinic_bookings
  FOR SELECT USING (public.is_active_admin() OR auth.role() = 'anon');

CREATE POLICY "clinic_bkgs_insert" ON public.clinic_bookings
  FOR INSERT WITH CHECK (public.is_active_admin() OR auth.role() = 'anon');

CREATE POLICY "clinic_bkgs_update" ON public.clinic_bookings
  FOR UPDATE USING (public.is_active_admin());

CREATE POLICY "clinic_bkgs_delete" ON public.clinic_bookings
  FOR DELETE USING (public.admin_role() IN ('super_admin','admin'));


-- ── PRESCRIPTIONS ─────────────────────────────────────────────
DROP POLICY IF EXISTS "rx_select"  ON public.prescriptions;
DROP POLICY IF EXISTS "rx_insert"  ON public.prescriptions;
DROP POLICY IF EXISTS "rx_update"  ON public.prescriptions;
DROP POLICY IF EXISTS "rx_delete"  ON public.prescriptions;

CREATE POLICY "rx_select" ON public.prescriptions
  FOR SELECT USING (public.is_active_admin());

CREATE POLICY "rx_insert" ON public.prescriptions
  FOR INSERT WITH CHECK (public.admin_role() IN ('super_admin','admin','opd_admin','clinic_admin'));

CREATE POLICY "rx_update" ON public.prescriptions
  FOR UPDATE USING (public.is_active_admin());

CREATE POLICY "rx_delete" ON public.prescriptions
  FOR DELETE USING (public.admin_role() = 'super_admin');


-- ── PHARMACY DISPENSES ────────────────────────────────────────
DROP POLICY IF EXISTS "pharma_select"  ON public.pharmacy_dispenses;
DROP POLICY IF EXISTS "pharma_insert"  ON public.pharmacy_dispenses;
DROP POLICY IF EXISTS "pharma_update"  ON public.pharmacy_dispenses;

CREATE POLICY "pharma_select" ON public.pharmacy_dispenses
  FOR SELECT USING (public.is_active_admin());

CREATE POLICY "pharma_insert" ON public.pharmacy_dispenses
  FOR INSERT WITH CHECK (
    public.admin_role() IN ('super_admin','admin','pharmacy_admin','pharmacy')
  );

CREATE POLICY "pharma_update" ON public.pharmacy_dispenses
  FOR UPDATE USING (public.admin_role() IN ('super_admin','admin'));


-- ── AUDIT LOGS ────────────────────────────────────────────────
DROP POLICY IF EXISTS "audit_select"  ON public.audit_logs;
DROP POLICY IF EXISTS "audit_insert"  ON public.audit_logs;

CREATE POLICY "audit_select" ON public.audit_logs
  FOR SELECT USING (public.admin_role() IN ('super_admin','admin'));

CREATE POLICY "audit_insert" ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_active_admin());


-- ============================================================
-- CALLABLE RPC FUNCTIONS
-- ============================================================

-- ── 1. generate_patient_id() → TEXT
--   Returns the next patient ID for the current year.
--   Called by registerPatient() in supabase.js BEFORE insert.
--   The BEFORE INSERT trigger also falls back to this logic
--   if unique_patient_id is null.
CREATE OR REPLACE FUNCTION public.generate_patient_id()
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  seq_num  INTEGER;
  year_int INTEGER;
  year_str TEXT;
BEGIN
  year_int := EXTRACT(YEAR FROM NOW() AT TIME ZONE 'Asia/Colombo')::INTEGER;
  year_str := year_int::TEXT;

  INSERT INTO public.patient_id_counters (year, last_number)
  VALUES (year_int, 1)
  ON CONFLICT (year) DO UPDATE
    SET last_number = patient_id_counters.last_number + 1
  RETURNING last_number INTO seq_num;

  RETURN 'AMH' || year_str || LPAD(seq_num::TEXT, 6, '0');
END;
$$;


-- ── 2. book_opd_slot() — atomic OPD booking
--   Called by bookOPDSlot() in supabase.js.
--   Atomically checks capacity, detects duplicates, and inserts.
CREATE OR REPLACE FUNCTION public.book_opd_slot(
  p_patient_id   UUID,
  p_booking_date DATE,
  p_template_id  UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_template  RECORD;
  v_count     INTEGER;
  v_slot_num  INTEGER;
  v_booking   RECORD;
BEGIN
  -- Lock template row to prevent race condition
  SELECT * INTO v_template
  FROM public.opd_slot_templates
  WHERE id = p_template_id AND is_active = TRUE
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'Slot template not found or inactive.');
  END IF;

  -- Count non-cancelled bookings for this slot+date
  SELECT COUNT(*) INTO v_count
  FROM public.opd_bookings
  WHERE template_id  = p_template_id
    AND booking_date = p_booking_date
    AND status NOT IN ('cancelled', 'no_show');

  IF v_count >= v_template.max_slots THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'This slot is fully booked for the selected date.');
  END IF;

  -- Check duplicate booking
  IF EXISTS (
    SELECT 1 FROM public.opd_bookings
    WHERE patient_id   = p_patient_id
      AND template_id  = p_template_id
      AND booking_date = p_booking_date
      AND status NOT IN ('cancelled', 'no_show')
  ) THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'You already have a booking for this slot on this date.');
  END IF;

  v_slot_num := v_count + 1;

  INSERT INTO public.opd_bookings (patient_id, template_id, booking_date, slot_number, status)
  VALUES (p_patient_id, p_template_id, p_booking_date, v_slot_num, 'pending')
  RETURNING * INTO v_booking;

  RETURN jsonb_build_object(
    'success',     TRUE,
    'booking_id',  v_booking.id,
    'slot_number', v_slot_num
  );
END;
$$;


-- ── 3. get_opd_availability() — slots with booking counts for a date
--   Called by getOPDAvailability() in supabase.js.
CREATE OR REPLACE FUNCTION public.get_opd_availability(p_date DATE)
RETURNS TABLE (
  template_id  UUID,
  day_of_week  INTEGER,
  start_time   TIME,
  end_time     TIME,
  max_slots    INTEGER,
  label        TEXT,
  booked_count BIGINT,
  available    INTEGER
)
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  RETURN QUERY
  SELECT
    t.id                                          AS template_id,
    t.day_of_week,
    t.start_time,
    t.end_time,
    t.max_slots,
    t.label,
    COUNT(b.id)                                   AS booked_count,
    GREATEST(0, t.max_slots - COUNT(b.id)::INTEGER) AS available
  FROM public.opd_slot_templates t
  LEFT JOIN public.opd_bookings b
    ON  b.template_id  = t.id
    AND b.booking_date = p_date
    AND b.status NOT IN ('cancelled', 'no_show')
  WHERE t.is_active = TRUE
    AND t.day_of_week = EXTRACT(DOW FROM p_date)::INTEGER
  GROUP BY t.id
  ORDER BY t.start_time;
END;
$$;


-- ── 4. get_admin_by_id() — RLS-bypassing admin lookup
--   Called by getAdminByAuthId() in supabase.js.
--   SECURITY DEFINER lets it read admin_users even before the
--   caller's row-level session is established (first login).
CREATE OR REPLACE FUNCTION public.get_admin_by_id(p_id UUID)
RETURNS SETOF public.admin_users LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  RETURN QUERY
  SELECT * FROM public.admin_users
  WHERE id = p_id AND is_active = TRUE;
END;
$$;


-- ============================================================
-- VIEWS
-- ============================================================

CREATE OR REPLACE VIEW public.v_todays_opd_queue AS
SELECT
  ob.id, ob.booking_date, ob.slot_number, ob.status,
  ob.notes, ob.booked_at, ob.created_at,
  p.unique_patient_id, p.full_name, p.age, p.gender, p.phone_number,
  t.start_time, t.end_time, t.label AS slot_label
FROM public.opd_bookings ob
JOIN public.patients p           ON p.id = ob.patient_id
JOIN public.opd_slot_templates t ON t.id = ob.template_id
WHERE ob.booking_date = CURRENT_DATE
ORDER BY ob.slot_number ASC;


CREATE OR REPLACE VIEW public.v_todays_clinic_queue AS
SELECT
  cb.id, cb.booking_date, cb.token_number, cb.status,
  cb.notes, cb.created_at,
  p.unique_patient_id, p.full_name, p.age, p.gender, p.phone_number,
  cs.clinic_name, cs.doctor_name, cs.start_time, cs.end_time
FROM public.clinic_bookings cb
JOIN public.patients p          ON p.id  = cb.patient_id
JOIN public.clinic_schedules cs ON cs.id = cb.schedule_id
WHERE cb.booking_date = CURRENT_DATE
ORDER BY cs.clinic_name, cb.token_number ASC;


CREATE OR REPLACE VIEW public.v_pending_prescriptions AS
SELECT
  rx.id, rx.diagnosis, rx.medicines, rx.notes,
  rx.doctor_name, rx.doctor_reg_number, rx.valid_until, rx.issued_at,
  rx.booking_type, rx.pharmacy_collected,
  p.unique_patient_id, p.full_name, p.age, p.gender, p.phone_number,
  a.full_name AS issued_by_name
FROM public.prescriptions rx
JOIN public.patients p      ON p.id = rx.patient_id
LEFT JOIN public.admin_users a ON a.id = rx.issued_by
WHERE rx.pharmacy_collected = FALSE
ORDER BY rx.issued_at DESC;


CREATE OR REPLACE VIEW public.v_dashboard_counts AS
SELECT
  (SELECT COUNT(*) FROM public.patients WHERE is_active = TRUE)                         AS total_patients,
  (SELECT COUNT(*) FROM public.opd_bookings WHERE booking_date = CURRENT_DATE)          AS todays_opd_bookings,
  (SELECT COUNT(*) FROM public.clinic_bookings WHERE booking_date = CURRENT_DATE)       AS todays_clinic_bookings,
  (SELECT COUNT(*) FROM public.prescriptions WHERE pharmacy_collected = FALSE)           AS pending_prescriptions,
  (SELECT COUNT(*) FROM public.patients WHERE DATE(created_at) = CURRENT_DATE)          AS new_patients_today;


-- ============================================================
-- SEED DATA
-- ============================================================

-- OPD Slot Templates (Mon–Fri = days 1–5)
INSERT INTO public.opd_slot_templates (day_of_week, start_time, end_time, max_slots, label, is_active)
SELECT d, t.start_time, t.end_time, t.max_slots, t.label, TRUE
FROM generate_series(1, 5) AS d,
(VALUES
  ('08:00'::TIME, '09:00'::TIME, 20, 'Early Morning'),
  ('09:00'::TIME, '10:00'::TIME, 20, 'Morning Slot 1'),
  ('10:00'::TIME, '11:00'::TIME, 20, 'Morning Slot 2'),
  ('11:00'::TIME, '12:00'::TIME, 20, 'Late Morning'),
  ('13:00'::TIME, '14:00'::TIME, 20, 'Afternoon Slot 1'),
  ('14:00'::TIME, '15:00'::TIME, 20, 'Afternoon Slot 2'),
  ('15:00'::TIME, '16:00'::TIME, 15, 'Late Afternoon')
) AS t(start_time, end_time, max_slots, label)
ON CONFLICT (day_of_week, start_time) DO NOTHING;

-- Clinics master list
INSERT INTO public.clinics (clinic_name, description, is_active)
VALUES
  ('OPD General',       'General Out-Patient Department', TRUE),
  ('Cardiology Clinic', 'Heart & Cardiovascular',         TRUE),
  ('Paediatric Clinic', 'Children (0–15 years)',          TRUE),
  ('ENT Clinic',        'Ear, Nose & Throat',             TRUE),
  ('Orthopaedic',       'Bone & Joint Specialist',        TRUE),
  ('Gynaecology',       'Women''s Health',                TRUE),
  ('Dental Clinic',     'Oral & Dental Care',             TRUE),
  ('Eye Clinic',        'Ophthalmology',                  TRUE)
ON CONFLICT (clinic_name) DO NOTHING;

-- Clinic Schedules (one row per clinic per day-of-week)
INSERT INTO public.clinic_schedules (clinic_name, doctor_name, day_of_week, start_time, end_time, max_slots, is_active)
VALUES
  ('Cardiology Clinic', 'Dr. F. Farook',    1, '09:00', '13:00', 20, TRUE),
  ('Cardiology Clinic', 'Dr. F. Farook',    3, '09:00', '13:00', 20, TRUE),
  ('Cardiology Clinic', 'Dr. F. Farook',    5, '09:00', '13:00', 20, TRUE),
  ('Paediatric Clinic', 'Dr. A. Nizar',     2, '08:00', '12:00', 20, TRUE),
  ('Paediatric Clinic', 'Dr. A. Nizar',     4, '08:00', '12:00', 20, TRUE),
  ('ENT Clinic',        'Dr. S. Razeena',   1, '13:00', '17:00', 15, TRUE),
  ('ENT Clinic',        'Dr. S. Razeena',   3, '13:00', '17:00', 15, TRUE),
  ('Orthopaedic',       'Dr. M. Hameed',    2, '09:00', '13:00', 15, TRUE),
  ('Orthopaedic',       'Dr. M. Hameed',    5, '09:00', '13:00', 15, TRUE),
  ('Gynaecology',       'Dr. F. Nishara',   1, '08:00', '12:00', 20, TRUE),
  ('Gynaecology',       'Dr. F. Nishara',   3, '08:00', '12:00', 20, TRUE),
  ('Dental Clinic',     'Dr. A. Imthiyas',  1, '09:00', '13:00', 15, TRUE),
  ('Dental Clinic',     'Dr. A. Imthiyas',  4, '09:00', '13:00', 15, TRUE),
  ('Eye Clinic',        'Dr. S. Nawshadha', 2, '13:00', '16:00', 12, TRUE),
  ('Eye Clinic',        'Dr. S. Nawshadha', 4, '13:00', '16:00', 12, TRUE)
ON CONFLICT DO NOTHING;


-- ============================================================
-- HOW TO CREATE YOUR FIRST SUPER_ADMIN
-- ============================================================
--
--  Step 1: Supabase Dashboard → Authentication → Users → Add User
--          Enter email + temporary password. Copy the UUID shown.
--
--  Step 2: Run this (substitute real UUID, email, name):
--
--    INSERT INTO public.admin_users (id, email, full_name, role, is_active)
--    VALUES (
--      'PASTE-UUID-FROM-SUPABASE-AUTH',
--      'admin@ashrafhhospital.lk',
--      'System Administrator',
--      'super_admin',
--      TRUE
--    );
--
--  Step 3: Log in at AMH Admin → Login page.
-- ============================================================


-- ============================================================
-- SCHEMA SUMMARY (v2)
-- ============================================================
--
--  TABLE                  PURPOSE
--  ─────────────────────  ─────────────────────────────────────
--  admin_users            Staff accounts (7 role levels)
--  patient_id_counters    Year-based counter → resets Jan 1
--  patients               Master patient records (AMH2026XXXXXX)
--  clinics                Clinic name master list
--  opd_slot_templates     OPD time slots per day-of-week
--  blocked_dates          OPD closed dates (holidays)
--  opd_bookings           OPD tokens (template_id FK)
--  clinic_schedules       Clinic recurring schedule per day
--  clinic_bookings        Clinic tokens
--  prescriptions          Prescriptions with pharmacy tracking
--  pharmacy_dispenses     Medicine dispensing events
--  audit_logs             Immutable admin activity log
--
--  RPC FUNCTIONS          PURPOSE
--  ─────────────────────  ─────────────────────────────────────
--  generate_patient_id()  Returns next AMH20XXXXXX ID string
--  book_opd_slot()        Atomic OPD booking (no race condition)
--  get_opd_availability() Slots + counts for a given date
--  get_admin_by_id()      RLS-bypassing admin lookup (login)
-- ============================================================
