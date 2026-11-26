CREATE TABLE cases (
  tenant_id uuid NOT NULL, id uuid NOT NULL, project text NOT NULL, pack text NOT NULL,
  source_system text NOT NULL, source_id text NOT NULL, stage text NOT NULL,
  revision integer NOT NULL DEFAULT 1, version integer NOT NULL DEFAULT 1,
  data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,pack,source_system,source_id)
);
CREATE INDEX cases_project ON cases(tenant_id,project,updated_at DESC);
CREATE TABLE history (
  tenant_id uuid NOT NULL, case_id uuid NOT NULL, version integer NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(), kind text NOT NULL, actor text NOT NULL,
  detail jsonb NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz, claim_until timestamptz,
  PRIMARY KEY(tenant_id,case_id,version), UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
CREATE INDEX history_pending ON history(tenant_id,occurred_at) WHERE delivered_at IS NULL;
CREATE TABLE requests (
  tenant_id uuid NOT NULL, actor text NOT NULL, route text NOT NULL, key text NOT NULL,
  digest text NOT NULL, case_id uuid, result jsonb NOT NULL,
  PRIMARY KEY(tenant_id,actor,route,key), FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
CREATE TABLE approvals (
  tenant_id uuid NOT NULL, case_id uuid NOT NULL, revision integer NOT NULL, id uuid NOT NULL,
  snapshot jsonb NOT NULL, digest text NOT NULL, instance text, status text NOT NULL DEFAULT 'SUBMITTED',
  observation jsonb, PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,instance),
  UNIQUE(tenant_id,case_id,revision), FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
CREATE TABLE actions (
  tenant_id uuid NOT NULL, case_id uuid NOT NULL, revision integer NOT NULL, id uuid NOT NULL,
  kind text NOT NULL, slot text NOT NULL, target text NOT NULL, payload jsonb NOT NULL,
  digest text NOT NULL, status text NOT NULL CHECK(status IN ('PREPARED','DISPATCHING','UNKNOWN','CONFIRMED','REVOKED')),
  deadline timestamptz, receipt jsonb, receipt_id text,
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,case_id,slot,revision),
  UNIQUE(tenant_id,kind,receipt_id), FOREIGN KEY(tenant_id,case_id) REFERENCES cases,
  CHECK((status='CONFIRMED') = (receipt IS NOT NULL))
);
CREATE UNIQUE INDEX one_external_effect ON actions(tenant_id,case_id,slot)
  WHERE status IN ('DISPATCHING','UNKNOWN','CONFIRMED');
CREATE TABLE artifacts (
  tenant_id uuid NOT NULL, case_id uuid NOT NULL, id uuid NOT NULL, digest text NOT NULL,
  revision integer NOT NULL, body bytea NOT NULL,
  PRIMARY KEY(tenant_id,case_id,id), FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
CREATE TABLE invoice_claims (
  tenant_id uuid NOT NULL, project text NOT NULL, invoice text NOT NULL, case_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,project,invoice), FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
CREATE TABLE inbox (
  tenant_id uuid NOT NULL, connection text NOT NULL, event_id text NOT NULL, digest text NOT NULL,
  instance text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz,
  PRIMARY KEY(tenant_id,connection,event_id)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cases','history','requests','approvals','actions','artifacts','invoice_claims','inbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO platform_api USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO platform_api',t);
  END LOOP;
END $$;
GRANT UPDATE(stage,revision,version,data,updated_at) ON cases TO platform_api;
GRANT UPDATE(delivered_at,claim_until) ON history TO platform_api;
GRANT UPDATE(status,instance,observation) ON approvals TO platform_api;
GRANT UPDATE(status,deadline,receipt,receipt_id) ON actions TO platform_api;
GRANT UPDATE(processed_at) ON inbox TO platform_api;

