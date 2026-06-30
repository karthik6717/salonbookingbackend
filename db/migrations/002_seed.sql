-- Seed initial services and an admin user.
-- Edit phone before running, then UPDATE role='admin' on the corresponding user.

INSERT INTO services (name, description, duration_minutes, price_paise, image_url) VALUES
  ('Haircut',       'Standard haircut',                30, 20000, NULL),
  ('Beard Trim',    'Shape and trim beard',            20, 15000, NULL),
  ('Face Cleanup',  'Deep cleansing facial',           45, 60000, NULL),
  ('Hair Styling',  'Wash, blow dry & styling',        45, 50000, NULL),
  ('Shaving',       'Classic clean shave',             20, 15000, NULL),
  ('Hair Color',    'Color and finish',                90, 120000, NULL)
ON CONFLICT DO NOTHING;

-- Example: promote a user to admin after they register
-- UPDATE users SET role = 'admin' WHERE phone = '+919999999999';
