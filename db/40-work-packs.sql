CREATE TABLE work_pack_versions (
 tenant_id uuid NOT NULL, code text NOT NULL, digest text NOT NULL, manifest jsonb NOT NULL, PRIMARY KEY(tenant_id,code)
);
ALTER TABLE work_pack_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_pack_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON work_pack_versions TO platform_api USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON work_pack_versions TO platform_api;

