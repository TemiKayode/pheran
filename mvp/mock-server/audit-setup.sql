-- Admin activity log for the admin "Activity" section.
-- Run once in the Supabase SQL editor (Dashboard → SQL Editor → New query).
-- Safe to run again: it changes nothing that already exists.
--
-- One row per admin sign-in, failed sign-in, lockout, sign-out and change
-- (products, orders, exports, site content, uploads, custom-order settings).

CREATE TABLE IF NOT EXISTS public.admin_audit (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  action      text        NOT NULL,
  target      text,
  detail      jsonb,
  ip          text,
  country     text,
  user_agent  text
);

CREATE INDEX IF NOT EXISTS admin_audit_at_idx ON public.admin_audit (at DESC);

-- Only the server (service key) reads and writes this table. RLS on with no
-- policies means the public anon key gets nothing.
ALTER TABLE public.admin_audit ENABLE ROW LEVEL SECURITY;

-- Optional, run later if wanted: keep 2 years.
-- DELETE FROM public.admin_audit WHERE at < now() - interval '2 years';
