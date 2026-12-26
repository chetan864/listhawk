-- Run once on a ListHawk database made before 26 December 2026. It only adds tables.
CREATE TABLE IF NOT EXISTS rentals (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,           -- empty once that person deletes their account
  renter_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  deposit REAL NOT NULL,
  ends TEXT NOT NULL,               -- the day it comes back, as 2027-01-31
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL,             -- handover, out, return, problem, done, settled, cancelled
  last_by TEXT NOT NULL,            -- owner or renter: who did the last step
  amount REAL NOT NULL DEFAULT 0,   -- what the owner keeps or is paid: the latest suggestion, then what they agreed
  reason TEXT NOT NULL DEFAULT '',
  paid INTEGER NOT NULL DEFAULT 0,  -- 1 once the person who gets money says it came
  rev TEXT NOT NULL,                -- changes with every step, so two taps at once can't both count
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rentals_thread ON rentals (thread_id, created);
CREATE INDEX IF NOT EXISTS rentals_owner ON rentals (owner_id);
CREATE INDEX IF NOT EXISTS rentals_renter ON rentals (renter_id);
CREATE TABLE IF NOT EXISTS rental_steps (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  by TEXT NOT NULL,                 -- owner or renter
  kind TEXT NOT NULL,
  note TEXT NOT NULL,
  amount REAL,
  reason TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0 -- 1 while a report is checked: only its writer still sees it
);
CREATE INDEX IF NOT EXISTS rental_steps_rental ON rental_steps (rental_id, n);
CREATE TABLE IF NOT EXISTS rental_photos (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  size INTEGER NOT NULL,
  data TEXT NOT NULL,               -- base64 JPEG, shown only to the two people
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rental_photos_rental ON rental_photos (rental_id, pos);
CREATE INDEX IF NOT EXISTS rental_photos_user ON rental_photos (user_id, created);
