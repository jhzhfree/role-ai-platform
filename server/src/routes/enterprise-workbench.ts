import { createHmac } from "node:crypto";
import { Router, type Request } from "express";
import { assertCompanyAccess } from "./authz.js";

interface SourceIssue {
  id: string;
  identifier: string | null;
  title: string;
  description: string | null;
}
interface Access {
  eligibleOwners(
    projectId: string,
    companyId: string,
    candidates: string[],
  ): Promise<{ id: string; name: string }[]>;
  project(req: Request, id: string, companyId: string): Promise<boolean>;
  source(
    req: Request,
    id: string,
    projectId: string,
    companyId: string,
  ): Promise<SourceIssue | null>;
}

// One installation targets one explicitly named company/project and dedicated case database.
export function enterpriseWorkbench(access: Access) {
  const router = Router();
  router.use("/companies/:companyId/enterprise", async (req, res) => {
    const { companyId } = req.params;
    const project = process.env.ENTERPRISE_PROJECT_ID;
    const secret = process.env.ENTERPRISE_BRIDGE_KEY;
    const endpoint = process.env.ENTERPRISE_URL;
    if (
      !endpoint ||
      !project ||
      !secret ||
      secret.length < 32 ||
      companyId !== process.env.ENTERPRISE_COMPANY_ID
    )
      return res.status(404).json({ error: "企业工作台尚未为本公司配置" });
    assertCompanyAccess(req, companyId);
    if (
      req.actor.type !== "board" ||
      !req.actor.userId ||
      !(await access.project(req, project, companyId))
    )
      return res.status(403).json({ error: "需要项目成员身份" });
    const roles = JSON.parse(process.env.ENTERPRISE_USER_ROLES ?? "{}");
    const user = req.actor.userId;
    const role = Object.hasOwn(roles, user) ? roles[user] : null;
    if (!["requester", "owner", "finance"].includes(role))
      return res.status(403).json({ error: "尚未分配企业岗位" });
    const path = req.path;
    const isTransfer =
      req.method === "POST" &&
      /^\/v1\/cases\/[a-f0-9-]{36}\/intake-claim$/.test(path) &&
      req.body?.operation === "transfer";
    const isDirectory = req.method === "GET" && path === "/v1/intake-owners";
    let transfer;
    if (isDirectory || isTransfer) {
      if (role !== "owner") return res.sendStatus(403);
      if (isTransfer && req.get("x-enterprise-request") !== "workbench")
        return res.sendStatus(403);
      const candidates = Object.keys(roles).filter(
        (id) =>
          id !== user &&
          roles[id] === "owner" &&
          (!isTransfer || "paperclip/" + id === req.body.to),
      );
      const owners = (
        await access.eligibleOwners(project, companyId, candidates)
      ).map(({ id, name }) => ({ id: "paperclip/" + id, name }));
      if (isDirectory) return res.set("cache-control", "no-store").json(owners);
      if (owners.some((owner) => owner.id === req.body.to))
        transfer = { case_id: path.split("/")[3], to: req.body.to };
    }
    const asset = ["/", "/app.js", "/app.css"].includes(path);
    const api =
      /^\/v1\/(?:me|intakes|intake-responses|rework-report|approval-dispatch|receipt-exceptions|cases(?:\/[a-f0-9-]{36}(?:\/(?:start|analyses|plans|decisions|acceptances|cancellations|receipt-reviews|revocations|assessments|intake-claim|supplements|feedback|initiation|delivery|delivery-evidence|evidence|artifacts\/[a-f0-9-]{36}))?)?)$/.test(
        path,
      );
    if (!(asset || api) || !["GET", "POST"].includes(req.method))
      return res.sendStatus(404);
    if (
      req.method === "POST" &&
      (asset || req.get("x-enterprise-request") !== "workbench")
    )
      return res.sendStatus(403);
    const url = new URL(endpoint);
    if (!(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname))
    ))
      throw new Error("Enterprise endpoint requires HTTPS outside loopback");
    url.pathname = path;
    url.search = new URL(req.originalUrl, "http://localhost").search;
    const claims = Buffer.from(
      JSON.stringify({
        sub: user,
        role,
        project,
        company: companyId,
        transfer,
        exp: Math.floor(Date.now() / 1000) + 30,
      }),
    ).toString("base64url");
    const sig = createHmac("sha256", secret).update(claims).digest("base64url");
    const headers: Record<string, string> = {
      authorization: "Bearer pc." + claims + "." + sig,
    };
    for (const name of ["if-match", "idempotency-key"])
      if (req.get(name)) headers[name] = req.get(name)!;
    let body;
    if (req.method === "POST") {
      let data = req.body;
      if (path === "/v1/intakes") {
        const { issue_id, problem, impact, expected } = req.body ?? {};
        data = { problem, impact, expected };
        if (issue_id) {
          if (typeof issue_id !== "string" || !/^[0-9a-f-]{36}$/.test(issue_id))
            return res.sendStatus(400);
          const issue = await access.source(req, issue_id, project, companyId);
          if (!issue) return res.sendStatus(404);
          data.source_issue = issue;
        }
      }
      headers["content-type"] = "application/json";
      body = JSON.stringify(data);
    }
    const upstream = await fetch(url, {
      method: req.method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    for (const name of ["content-type", "content-disposition", "etag"]) {
      const v = upstream.headers.get(name);
      if (v) res.set(name, v);
    }
    res.set("cache-control", "no-store");
    if (asset)
      res.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
      );
    return res
      .status(upstream.status)
      .send(Buffer.from(await upstream.arrayBuffer()));
  });
  return router;
}
