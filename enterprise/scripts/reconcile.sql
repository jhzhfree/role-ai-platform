SELECT tenant_id, project, pack, count(*) AS cases,
 count(*) FILTER (WHERE stage='ACCEPTED') AS signed,
 count(*) FILTER (WHERE data->'delivery'->>'status'='CLOSED') AS production_closed
 FROM cases GROUP BY tenant_id,project,pack ORDER BY 1,2,3;
SELECT c.tenant_id,c.project,a.kind,a.status,count(*) AS actions
 FROM actions a JOIN cases c ON (a.tenant_id,a.case_id)=(c.tenant_id,c.id)
 GROUP BY c.tenant_id,c.project,a.kind,a.status ORDER BY 1,2,3,4;
SELECT c.tenant_id,c.project,u.model,u.status,count(*) AS calls,
 sum(u.estimate_minor) AS estimated_minor,sum(u.actual_minor) AS actual_minor
 FROM usage_runs u JOIN cases c ON (u.tenant_id,u.case_id)=(c.tenant_id,c.id)
 GROUP BY c.tenant_id,c.project,u.model,u.status ORDER BY 1,2,3,4;
SELECT c.id AS signed_case,c.pack,c.data->>'finalDigest' AS signed_digest,
 coalesce(sum(u.actual_minor) FILTER (WHERE u.status='SETTLED'),0) AS settled_model_cost_minor,
 coalesce(sum(u.estimate_minor) FILTER (WHERE u.status IN ('RESERVED','UNKNOWN')),0) AS outstanding_model_cost_minor
 FROM cases c LEFT JOIN usage_runs u ON (u.tenant_id,u.case_id)=(c.tenant_id,c.id)
 WHERE c.stage='ACCEPTED' GROUP BY c.tenant_id,c.id,c.pack ORDER BY c.tenant_id,c.id;
