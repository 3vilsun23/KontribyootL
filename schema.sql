-- Kontributomy D1 schema. Safe to run more than once.

CREATE TABLE IF NOT EXISTS opportunities (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  brief      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS claims (
  id                  TEXT PRIMARY KEY,                -- the unique contribution ID, e.g. hc-7k3q9x2mab
  opportunity_id      INTEGER NOT NULL REFERENCES opportunities(id),
  github_id           INTEGER NOT NULL,                -- immutable GitHub user id (logins can change)
  github_login        TEXT NOT NULL,
  avatar_url          TEXT NOT NULL,
  hall_consent        INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL CHECK (status IN ('reserved','submitted','accepted','rejected','expired')),
  created_at          INTEGER NOT NULL,
  expires_at          INTEGER NOT NULL,
  pr_number           INTEGER,
  pr_url              TEXT,
  title               TEXT,
  description         TEXT,
  submitted_at        INTEGER,
  accepted_at         INTEGER,
  contribution_number INTEGER
);

-- THE ATOMIC RESERVATION: the database itself refuses a second active claim.
CREATE UNIQUE INDEX IF NOT EXISTS one_active_claim_per_opportunity
  ON claims(opportunity_id) WHERE status IN ('reserved','submitted');
-- One active reservation per person, so nobody can hoard opportunities.
CREATE UNIQUE INDEX IF NOT EXISTS one_active_claim_per_user
  ON claims(github_id) WHERE status IN ('reserved','submitted');
CREATE UNIQUE INDEX IF NOT EXISTS unique_contribution_number
  ON claims(contribution_number) WHERE contribution_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS claims_by_pr ON claims(pr_number);

-- The Great Hall of Fame: append-only.
CREATE TABLE IF NOT EXISTS hall (
  number          INTEGER PRIMARY KEY,                 -- contribution number
  github_id       INTEGER NOT NULL,
  login           TEXT NOT NULL,
  avatar_url      TEXT NOT NULL,
  contribution_id TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  pr_url          TEXT NOT NULL,
  accepted_at     INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS hall_never_deleted BEFORE DELETE ON hall
BEGIN SELECT RAISE(ABORT, 'Hall of Fame entries are permanent'); END;

CREATE TRIGGER IF NOT EXISTS hall_never_edited BEFORE UPDATE ON hall
BEGIN SELECT RAISE(ABORT, 'Hall of Fame entries are permanent'); END;

CREATE TRIGGER IF NOT EXISTS accepted_claims_are_history_delete BEFORE DELETE ON claims
WHEN OLD.status = 'accepted'
BEGIN SELECT RAISE(ABORT, 'accepted contributions are permanent'); END;

CREATE TRIGGER IF NOT EXISTS accepted_claims_are_history_update BEFORE UPDATE ON claims
WHEN OLD.status = 'accepted'
BEGIN SELECT RAISE(ABORT, 'accepted contributions are permanent'); END;
