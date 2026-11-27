BEGIN;
CREATE TABLE IF NOT EXISTS enterprise_schema_versions (
 version text PRIMARY KEY,
 installed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO enterprise_schema_versions(version) VALUES('paperclip-m5') ON CONFLICT DO NOTHING;
COMMIT;
