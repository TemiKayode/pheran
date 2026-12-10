-- Page views for the admin Traffic section.
-- Run once in the Supabase SQL editor (Dashboard → SQL Editor → New query).
-- Safe to run again: it changes nothing that already exists.
--
-- No IP addresses or cookies are stored. "visitor" is a hash of IP + browser
-- that changes every day, so a person is counted once a day but can't be
-- followed across days.

CREATE TABLE IF NOT EXISTS public.page_views (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts          timestamptz NOT NULL DEFAULT now(),
  day         date        NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  path        text        NOT NULL,
  product_id  text,
  country     text,
  region      text,
  city        text,
  source      text,
  device      text,
  visitor     text        NOT NULL
);

CREATE INDEX IF NOT EXISTS page_views_day_idx ON public.page_views (day);

-- Only the server (service key) reads and writes this table. RLS on with no
-- policies means the public anon key gets nothing.
ALTER TABLE public.page_views ENABLE ROW LEVEL SECURITY;

-- Optional, run later if the table grows large: keep 13 months.
-- DELETE FROM public.page_views WHERE day < (now() - interval '13 months')::date;
