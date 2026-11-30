-- Service-history import (0.2.2): a CARFAX report / myCARFAX service history PDF (uploaded or emailed) becomes a
-- pending import (AI-read records); the ticked records become services. See src/history-import.js. Additive only.
CREATE TABLE history_imports (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending',        -- pending | importing | imported | discarded
  parse_status TEXT NOT NULL DEFAULT 'parsing',  -- parsing | done | failed
  source TEXT NOT NULL,                          -- app | email
  car_id TEXT REFERENCES cars(id) ON DELETE SET NULL,
  car_how TEXT,                                  -- picked | VIN | year/make/model
  data TEXT,                                     -- JSON: vin, vehicle, report_date, entries, notes, dropped, imported_keys
  text_key TEXT,                                 -- storage key of the report text
  text_store TEXT,                               -- r2 | kv (where text_key lives)
  content_hash TEXT,                             -- the same PDF again returns this import
  model TEXT,
  error TEXT,
  from_addr TEXT,
  subject TEXT,
  created_by TEXT,
  created_by_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  imported_at INTEGER,
  imported_count INTEGER
);
CREATE INDEX history_imports_status ON history_imports(status, created_at);
CREATE INDEX history_imports_hash ON history_imports(content_hash);
-- where a service came from: NULL = typed / + Log / receipt; 'carfax' = a history import (import_id), and the record's
-- fingerprint (date|odometer|shop) so importing the same record again is skipped
ALTER TABLE services ADD COLUMN source TEXT;
ALTER TABLE services ADD COLUMN import_id TEXT REFERENCES history_imports(id) ON DELETE SET NULL;
ALTER TABLE services ADD COLUMN import_key TEXT;
CREATE INDEX services_import_key ON services(car_id, import_key);
ALTER TABLE files ADD COLUMN history_import_id TEXT REFERENCES history_imports(id) ON DELETE SET NULL;
