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
        deputy: "owner",
        outside: "owner",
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
      const members = new Set(["alice", "bob", "lead", "deputy"]);
      app.use(
        "/api",
        enterpriseWorkbench({
          project: async (req) => members.has(req.actor.userId ?? ""),
          eligibleOwners: async (_project, _company, candidates) =>
            candidates
              .filter((id) => members.has(id))
              .map((id) => ({ id, name: "成员 " + id })),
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
      const other = await request(app)
        .get(directory)
        .set("x-fixture-user", "bob");
      expect(other.body.counts).toEqual({ all: 0, action: 0, finished: 0 });
      expect(other.body.items).toEqual([]);
      const pending = await request(app)
        .get(directory + "&queue=action")
        .set("x-fixture-user", "lead");
      expect(pending.body.items[0].next_action).toBe("评估需求");
      const write = (
        user: string,
        op: string,
        version: number,
        payload: object,
        key: string = randomUUID(),
      ) =>
        request(app)
          .post(path + "/" + op)
          .set("x-fixture-user", user)
          .set("x-enterprise-request", "workbench")
          .set("idempotency-key", key)
          .set("if-match", '"' + version + '"')
          .send(payload);
      const version = response.body.version;
      const candidates = ["lead", "deputy"];
      const keys = candidates.map(() => randomUUID());
      const race = await Promise.all(
        candidates.map((actor, i) =>
          write(
            actor,
            "intake-claim",
            version,
            { operation: "claim" },
            keys[i],
          ),
        ),
      );
      expect(race.map((r) => r.status).sort()).toEqual([202, 412]);
      const i = race.findIndex((r) => r.status === 202);
      const winner = candidates[i],
        peer = candidates[1 - i];
      let v = race[i].body.version;
      expect(
        (
          await write(
            winner,
            "intake-claim",
            version,
            { operation: "claim" },
            keys[i],
          )
        ).body,
      ).toEqual(race[i].body);
      const claim = (user: string, operation: string) =>
        write(user, "intake-claim", v, { operation });
      const list = (user: string, queue: string) =>
        request(app)
          .get(directory + "&queue=" + queue)
          .set("x-fixture-user", user);
      expect((await list(winner, "claimed")).body.claimed_count).toBe(1);
      expect((await list(peer, "action")).body.items).toHaveLength(0);
      expect((await list(peer, "all")).body.items[0].intake_owner).toBe(
        "paperclip/" + winner,
      );
      expect((await claim(peer, "claim")).status).toBe(409);
      expect((await claim(peer, "release")).status).toBe(409);
      expect((await claim("alice", "claim")).status).toBe(403);
      const assess = (user: string, outcome: string) =>
        write(user, "assessments", v, { outcome, note: "评估意见" });
      expect((await assess(peer, "RECOMMEND")).status).toBe(409);
      const supplement = await assess(winner, "SUPPLEMENT");
      expect(supplement.status).toBe(202);
      const dispatchPath = prefix + "/v1/approval-dispatch?state=QUEUED";
      expect((await request(app).get(dispatchPath)).status).toBe(403);
      const dispatch = await request(app)
        .get(dispatchPath)
        .set("x-fixture-user", winner);
      expect(dispatch.status).toBe(200);
      expect(dispatch.body.counts.ALL).toEqual(expect.any(Number));
      const reworkPath = prefix + "/v1/rework-report?reason=UNCLEAR_CRITERION";
      expect((await request(app).get(reworkPath)).status).toBe(403);
      const rework = await request(app)
        .get(reworkPath)
        .set("x-fixture-user", winner);
      expect(rework.status).toBe(200);
      expect(rework.body.counts).toContainEqual(
        expect.objectContaining({ reason: "ALL" }),
      );
      const responses = prefix + "/v1/intake-responses?group=answered";
      expect((await request(app).get(responses)).status).toBe(403);
      const report = await request(app)
        .get(responses)
        .set("x-fixture-user", winner);
      expect(report.status).toBe(200);
      expect(report.body.items).toContainEqual(
        expect.objectContaining({
          id: response.body.case_id,
          supplement_rounds: 1,
          supplements_received: 0,
          supplement_wait_seconds: expect.any(Number),
        }),
      );
      v = supplement.body.version;
      expect((await list(winner, "claimed")).body.items).toHaveLength(1);
      expect((await list(winner, "action")).body.items).toHaveLength(0);
      expect((await list("alice", "action")).body.items).toHaveLength(1);
      const material = await write("alice", "supplements", v, {
        note: "已补材料",
      });
      expect(material.status).toBe(202);
      v = material.body.version;
      const release = await claim(winner, "release");
      expect(release.status).toBe(202);
      v = release.body.version;
      expect((await list(peer, "action")).body.items).toHaveLength(1);
      const takeover = await claim(peer, "claim");
      expect(takeover.status).toBe(202);
      v = takeover.body.version;
      const planning = await assess(peer, "RECOMMEND");
      expect(planning.status).toBe(202);
      expect(
        (await write(winner, "initiation", planning.body.version, {})).body
          .code,
      ).toBe("INTAKE_ALREADY_CLAIMED");
      const detail = (await request(app).get(path)).body;
      expect(detail.intake_owner).toBe("paperclip/" + peer);
      expect(
        detail.updates
          .filter((u: { kind: string }) =>
            ["IntakeClaimed", "IntakeReleased"].includes(u.kind),
          )
          .map((u: { actor: string }) => u.actor),
      ).toEqual([
        "paperclip/" + winner,
        "paperclip/" + winner,
        "paperclip/" + peer,
      ]);
      const ownerList = (user: string) =>
        request(app)
          .get(prefix + "/v1/intake-owners")
          .set("x-fixture-user", user);
      expect((await ownerList(peer)).body).toEqual([
        { id: "paperclip/" + winner, name: "成员 " + winner },
      ]);
      expect((await ownerList("bob")).status).toBe(403);
      const transfer = (sender: string, to: string, key = randomUUID()) =>
        write(
          sender,
          "intake-claim",
          planning.body.version,
          { operation: "transfer", to: "paperclip/" + to },
          key,
        );
      for (const target of [peer, "bob", "outside"])
        expect((await transfer(peer, target)).body.code).toBe(
          "TRANSFER_TARGET_UNAVAILABLE",
        );
      members.delete(winner);
      expect((await transfer(peer, winner)).body.code).toBe(
        "TRANSFER_TARGET_UNAVAILABLE",
      );
      expect((await ownerList(peer)).body).toEqual([]);
      members.add(winner);
      expect((await transfer(winner, peer)).body.code).toBe(
        "INTAKE_CLAIM_REQUIRED",
      );
      const transferKey = randomUUID();
      const moved = await transfer(peer, winner, transferKey);
      expect(moved.status).toBe(202);
      expect((await transfer(peer, winner, transferKey)).body).toEqual(
        moved.body,
      );
      const after = (await request(app).get(path)).body;
      expect(after.intake_owner).toBe("paperclip/" + winner);
      expect(after.stage).toBe("INTAKE_PLANNING");
      expect(
        after.updates.filter(
          (u: { kind: string }) => u.kind === "IntakeTransferred",
        ),
      ).toMatchObject([
        { actor: "paperclip/" + peer, detail: { to: "paperclip/" + winner } },
      ]);
      expect((await list(peer, "claimed")).body.claimed_count).toBe(0);
      expect((await list(winner, "claimed")).body.claimed_count).toBe(1);
      expect(
        (await write(peer, "initiation", after.version, {})).body.code,
      ).toBe("INTAKE_ALREADY_CLAIMED");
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
