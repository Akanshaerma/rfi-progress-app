CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) UNIQUE NOT NULL,
  role VARCHAR(30) NOT NULL CHECK (role IN ('contractor', 'engineer', 'pm', 'admin'))
);

CREATE TABLE IF NOT EXISTS packages (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) UNIQUE NOT NULL,
  name VARCHAR(160) NOT NULL,
  start_m INTEGER NOT NULL DEFAULT 0,
  end_m INTEGER NOT NULL DEFAULT 20000
);

CREATE TABLE IF NOT EXISTS layers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) UNIQUE NOT NULL,
  seq_order INTEGER UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS rfis (
  id SERIAL PRIMARY KEY,
  rfi_number VARCHAR(60) UNIQUE NOT NULL,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  layer_id INTEGER NOT NULL REFERENCES layers(id),
  contractor_id INTEGER NOT NULL REFERENCES users(id),
  assigned_engineer_id INTEGER REFERENCES users(id),
  from_m INTEGER NOT NULL,
  to_m INTEGER NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'Draft'
    CHECK (status IN ('Draft', 'Submitted', 'Scheduled', 'Inspected', 'Approved', 'Rejected', 'Partly approved')),
  rejection_reason TEXT,
  description TEXT,
  parent_rfi_id INTEGER REFERENCES rfis(id),
  revision_no INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  submitted_at TIMESTAMP,
  scheduled_at TIMESTAMP,
  inspected_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_chainage_range CHECK (to_m > from_m AND from_m >= 0)
);

ALTER TABLE rfis ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE rfis ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;
CREATE SEQUENCE IF NOT EXISTS rfi_number_seq START WITH 1;

CREATE TABLE IF NOT EXISTS approved_stretches (
  id SERIAL PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  layer_id INTEGER NOT NULL REFERENCES layers(id),
  rfi_id INTEGER REFERENCES rfis(id),
  from_m INTEGER NOT NULL,
  to_m INTEGER NOT NULL,
  approved_by INTEGER REFERENCES users(id),
  approved_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_approved_range CHECK (to_m > from_m AND from_m >= 0)
);

CREATE TABLE IF NOT EXISTS monthly_plans (
  id SERIAL PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  layer_id INTEGER NOT NULL REFERENCES layers(id),
  month_label VARCHAR(20) NOT NULL,
  planned_km NUMERIC(8, 3) NOT NULL DEFAULT 0,
  UNIQUE (package_id, layer_id, month_label)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  entity_type VARCHAR(50) NOT NULL,
  entity_id INTEGER NOT NULL,
  actor_id INTEGER REFERENCES users(id),
  actor_role VARCHAR(30),
  action VARCHAR(80) NOT NULL,
  old_value JSONB,
  new_value JSONB,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
