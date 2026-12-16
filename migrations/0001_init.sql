CREATE TABLE areas (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE stakes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  area_id INTEGER REFERENCES areas (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE wards (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  stake_id INTEGER REFERENCES stakes (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  hashed_password TEXT NOT NULL,
  full_name TEXT,
  role TEXT NOT NULL DEFAULT 'ward_user',
  is_active INTEGER NOT NULL DEFAULT 1,
  area_id INTEGER REFERENCES areas (id) ON DELETE SET NULL,
  stake_id INTEGER REFERENCES stakes (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE user_ward_assignments (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  ward_id INTEGER NOT NULL REFERENCES wards (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, ward_id)
);

-- selection_date is YYYY-MM-DD
CREATE TABLE hymn_selections (
  id INTEGER PRIMARY KEY,
  ward_id INTEGER NOT NULL REFERENCES wards (id) ON DELETE CASCADE,
  selection_date TEXT NOT NULL,
  prima_domenica INTEGER NOT NULL DEFAULT 0,
  domenica_festiva INTEGER NOT NULL DEFAULT 0,
  tipo_festivita TEXT
);
CREATE INDEX ix_selections_ward_date ON hymn_selections (ward_id, selection_date);

CREATE TABLE selected_hymns (
  selection_id INTEGER NOT NULL REFERENCES hymn_selections (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  hymn_number INTEGER NOT NULL,
  PRIMARY KEY (selection_id, position)
);
