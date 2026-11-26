CREATE TABLE usage_runs (
 tenant_id uuid NOT NULL, case_id uuid NOT NULL, revision integer NOT NULL, role text NOT NULL,
 id uuid NOT NULL, status text NOT NULL CHECK(status IN ('RESERVED','UNKNOWN','SETTLED')),
 model text NOT NULL, policy jsonb NOT NULL, estimate_minor bigint NOT NULL CHECK(estimate_minor>=0),
 actual_minor bigint CHECK(actual_minor>=0), provider_id text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,case_id,revision,role), UNIQUE(tenant_id,model,provider_id),
 FOREIGN KEY(tenant_id,case_id) REFERENCES cases
);
ALTER TABLE usage_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON usage_runs TO platform_api
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON usage_runs TO platform_api;
GRANT UPDATE(status,actual_minor,provider_id) ON usage_runs TO platform_api;

