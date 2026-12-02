INSERT INTO users (name, email, role) VALUES
  ('Rohan Contractor', 'contractor@road.in', 'contractor'),
  ('Ananya Engineer', 'eng1@road.in', 'engineer'),
  ('Vikram Engineer', 'eng2@road.in', 'engineer'),
  ('Meera PM', 'pm@road.in', 'pm'),
  ('Admin User', 'admin@road.in', 'admin')
ON CONFLICT (email) DO NOTHING;

INSERT INTO packages (code, name, start_m, end_m) VALUES
  ('PKG-1', 'Package 1 (0+000 to 20+000)', 0, 20000)
ON CONFLICT (code) DO NOTHING;

INSERT INTO layers (name, seq_order) VALUES
  ('Embankment', 1),
  ('Subgrade', 2),
  ('GSB', 3),
  ('WMM', 4),
  ('DBM', 5),
  ('BC', 6)
ON CONFLICT (name) DO NOTHING;

INSERT INTO approved_stretches (package_id, layer_id, rfi_id, from_m, to_m, approved_by, approved_at)
SELECT
  p.id,
  l.id,
  NULL,
  s.from_m,
  s.to_m,
  u.id,
  NOW() - INTERVAL '35 days'
FROM packages p
CROSS JOIN layers l
CROSS JOIN users u
CROSS JOIN (VALUES (10000, 10500), (10700, 11000)) AS s(from_m, to_m)
WHERE p.code = 'PKG-1'
  AND l.name = 'GSB'
  AND u.email = 'eng1@road.in'
  AND NOT EXISTS (
    SELECT 1 FROM approved_stretches a
    WHERE a.package_id = p.id AND a.layer_id = l.id AND a.from_m = s.from_m AND a.to_m = s.to_m
  );

INSERT INTO approved_stretches (package_id, layer_id, rfi_id, from_m, to_m, approved_by, approved_at)
SELECT
  p.id,
  l.id,
  NULL,
  10000,
  11000,
  u.id,
  NOW() - INTERVAL '40 days'
FROM packages p
JOIN layers l ON l.name IN ('Embankment', 'Subgrade')
JOIN users u ON u.email = 'eng1@road.in'
WHERE p.code = 'PKG-1'
  AND NOT EXISTS (
    SELECT 1 FROM approved_stretches a
    WHERE a.package_id = p.id AND a.layer_id = l.id AND a.from_m = 10000 AND a.to_m = 11000
  );

INSERT INTO monthly_plans (package_id, layer_id, month_label, planned_km)
SELECT p.id, l.id, '2026-12', m.planned_km
FROM packages p
JOIN layers l ON TRUE
JOIN (VALUES
  ('Embankment', 5.000),
  ('Subgrade', 4.000),
  ('GSB', 3.000),
  ('WMM', 2.000),
  ('DBM', 1.500),
  ('BC', 1.000)
) AS m(layer_name, planned_km) ON l.name = m.layer_name
WHERE p.code = 'PKG-1'
ON CONFLICT (package_id, layer_id, month_label) DO NOTHING;
