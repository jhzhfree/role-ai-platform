import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { enterpriseWorkbench } from "../routes/enterprise-workbench.js";

it.runIf(process.env.ENTERPRISE_E2E === "1")(
  "binds two board identities to separate employee views and freezes an Issue once",
  async () => {
    const reserve = createServer().listen(0, "127.0.0.1");
    await once(reserve, "listening");
    const addr = reserve.address();
    if (!addr || typeof addr === "string") throw Error("port unavailable");
    await new Promise<void>((resolve) => reserve.close(() => resolve()));
    const url = "http://127.0.0.1:" + addr.port;
    const project = process.env.PROJECT_ID!;
    const company = randomUUID();
    const issue = {
      id: randomUUID(),
      identifier: "APP-123",
      title: "初始源单",
      description: "初始正文",
    };
    const setup = {
      ENTERPRISE_URL: url,
      ENTERPRISE_COMPANY_ID: company,
      ENTERPRISE_PROJECT_ID: project,
      ENTERPRISE_BRIDGE_KEY: randomUUID(),
      ENTERPRISE_USER_ROLES: JSON.stringify({
        alice: "requester",
        bob: "requester",
        lead: "owner",
      }),
    };
    for (const [k, v] of Object.entries(setup)) vi.stubEnv(k, v);
    const service = spawn(
      process.execPath,
      ["--env-file=.env", "dist/server.js"],
      {
        cwd: fileURLToPath(new URL("../../../enterprise/", import.meta.url)),
        env: {
          ...process.env,
          AUTH_MODE: "paperclip",
          PORT: String(addr.port),
        },
        stdio: "ignore",
      },
    );
    try {
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) {
        ready = await fetch(url + "/health").then(
          () => true,
          () => false,
        );
        if (!ready) await new Promise((r) => setTimeout(r, 50));
      }
      expect(ready).toBe(true);
      const app = express()
        .use(express.json())
        .use((req, _res, next) => {
          const user = req.get("x-fixture-user") ?? "alice";
          req.actor = {
            type: "board",
            userId: user,
            source: "session",
            companyIds: [company],
            memberships: [
              {
                companyId: company,
                status: "active",
                membershipRole: "member",
              },
            ],
          };
          next();
        });
      app.use(
        "/api",
        enterpriseWorkbench({
          project: async () => true,
          source: async (req, id) =>
            req.actor.userId === "alice" && id === issue.id ? issue : null,
        }),
      );
      const prefix = "/api/companies/" + company + "/enterprise";
      const body = {
        issue_id: issue.id,
        problem: "审批太慢",
        impact: "交付延迟",
        expected: "缩短等待",
      };
      const key = randomUUID();
      const submit = () =>
        request(app)
          .post(prefix + "/v1/intakes")
          .set("x-enterprise-request", "workbench")
          .set("idempotency-key", key)
          .send(body);
      expect((await request(app).get(prefix + "/")).text).toContain("./app.js");
      expect((await request(app).get(prefix + "/v1/me")).body.id).toBe(
        "paperclip/alice",
      );
      expect(
        (
          await request(app)
            .post(prefix + "/v1/intakes")
            .send(body)
        ).status,
      ).toBe(403);
      const response = await submit();
      expect(response.status).toBe(202);
      const path = prefix + "/v1/cases/" + response.body.case_id;
      const directory = prefix + "/v1/cases?view=workbench&q=PC-" + issue.id;
      const own = await request(app).get(directory);
      expect(own.body.counts).toEqual({ all: 1, action: 0, finished: 0 });
      expect(own.body.items[0].id).toBe(response.body.case_id);
      const other = await request(app).get(directory).set("x-fixture-user", "bob");
      expect(other.body.counts).toEqual({ all: 0, action: 0, finished: 0 });
      expect(other.body.items).toEqual([]);
      const pending = await request(app).get(directory + "&queue=action").set("x-fixture-user", "lead");
      expect(pending.body.items[0].next_action).toBe("评估需求");
      issue.title = "修改后的任务标题";
      expect((await submit()).body.case_id).toBe(response.body.case_id);
      expect(
        (await request(app).get(path).set("x-fixture-user", "bob")).status,
      ).toBe(404);
      expect(
        (await request(app).get(path).set("x-fixture-user", "lead")).body.intake
          .source_issue.title,
      ).toBe("初始源单");
      expect(
        (await request(app).get(prefix + "/operator/fixture")).status,
      ).toBe(404);
      expect(
        (
          await fetch(url + "/v1/me", {
            headers: { authorization: "Bearer " + process.env.OWNER_TOKEN },
          })
        ).status,
      ).toBe(401);
    } finally {
      service.kill("SIGTERM");
      vi.unstubAllEnvs();
    }
  },
  20000,
);
