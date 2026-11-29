# 企业业务工作台

这是按 V1.1 详细设计实现的内网试点应用。工作台提供需求变更和费用预审两个工作包。案件状态、方案、批准快照、工件及回执保存在 PostgreSQL，Temporal 负责等待和恢复。每笔已办结案件都可以从工作台下载最终证据 JSON。

企业业务层沿用本仓库试点提交 `710426f88`。Paperclip 提供员工入口、公司项目权限及 Issue，业务库保存正式进展。客户选用自研 OA、Jira 和 GitLab。部署与核单接口、发布回滚、恢复和权限配置见[实施手册](IMPLEMENTATION.md)。

桌面和手机均可通过「办理概览」查看最近更新、按岗位筛选记录；在案件详情点击「手机接入」可生成直达链接与二维码。飞书、企业微信和自研 OA 的接入参数与消息生成示例见[移动接入说明](IMPLEMENTATION.md#移动办理与消息入口)。

## 启动本地试点

需要 Linux 或 macOS、Node.js 24、npm、Python 3、Git 和 Docker Compose v2。首次运行会拉取两张固定摘要镜像并安装锁定依赖。在已经启动的工作区可以直接打开工作台。

```bash
cd enterprise
bash scripts/dev.sh
```

默认工作台地址为 `http://127.0.0.1:4691`。启动脚本保持在前台。另开终端，在同一目录执行下面命令查看**员工登录令牌**，粘贴到工作台即可。财务复核登录使用 `FINANCE_TOKEN`。浏览器在内存中保存本次令牌，刷新需要重新登录。

```bash
node --env-file=.env -p 'process.env.REQUESTER_TOKEN'
node --env-file=.env -p 'process.env.OWNER_TOKEN'
node --env-file=.env -p 'process.env.FINANCE_TOKEN'
```

首次启动自动生成独立随机凭据及租户 ID，保存在权限为 0600 的 `.env`。业务库和 Temporal 历史使用两个持久卷。模拟 OA、项目/财务回执库及测试 Git 仓库位于 `.local/provider/`。保留这三个存储与原 `.env` 即可在重启后继续本地案件。Ctrl+C 停止应用进程，`docker compose stop` 暂停基础服务。在受管工作区单独运行 Docker 命令时，若默认套接字不可用，可设置 `DOCKER_HOST=unix:///run/codex-docker/docker.sock`。

## 办理第一笔案件

在已启动的应用旁另开终端执行下面的样例。它创建合成变更、向本地 OA 提交并返回审批、通过节点领取租约及上传补丁，随后核验实际 Git 提交和冻结检查项，再用样例负责人身份签收并取得回填单。命令打印案件 ID 和最终证据摘要，可在工作台按源单号或目标查看。

```bash
node --env-file=.env scripts/demo.mjs
```

手工办理变更时先运行 `node --env-file=.env scripts/demo.mjs fixture` 获取本地仓库、基线和可用检查项。在工作台新建案件、确认目标，可选择生成双岗草稿，经负责人核对后冻结并请示。以下两条命令分别操作本地模拟 OA 和执行节点。执行节点的补丁应基于样例仓库的 `message.txt`，初始内容为一行 `initial`。成功登记后，工作台会自动刷新至待验收。

```bash
node --env-file=.env scripts/demo.mjs approve <case_id>
node --env-file=.env scripts/device.mjs <patch-file>
```

## 员工需求评估与立项（V1.1.4）

员工用 `REQUESTER_TOKEN` 登录，在「我的需求」中提交问题、影响和期望结果。系统生成需求编号。项目负责人使用 `OWNER_TOKEN` 打开同一单，登记评估意见和结论。要求补充时员工在原单作答，暂缓后负责人可以重新评估，拒绝后保留理由并结束办理。

建议立项后点击「编制立项方案」，补齐范围、报价依据、交付日、仓库基线和检查项，再提交 OA。冻结快照包含原始需求、补充与评估历史；OA 批准且项目包回执确认后，发起人在原编号下能看见项目包。已有项目负责人和财务入口继续可用。启用 OIDC 时可将员工主体映射为 `requester`。本地旧环境运行 `node scripts/init.mjs` 后重启服务即可补齐试点令牌。

接口包括 `POST /v1/intakes` 和 `POST /v1/cases/{id}/{assessments|supplements|initiation}`。提交复用幂等键，单据命令同时携带当前 ETag。员工主体只能读取本人需求的业务进展，负责人在所属项目内办理评估。后续功能优先级、现场依赖和验收样例见[产品扩展分析](PRODUCT-ROADMAP.md)。

## 需求变更验收（V1.1.3）

在「待真人验收」的变更单打开「交付核对」。工作台并列展示 OA 快照中的范围、报价、交付日、接收方，以及项目包创建或更正动作实际发送的对应条款。下方可核对草稿 PR、基线提交、最终提交、CI 运行和每项冻结检查。项目条款来自已确认动作的发送记录；代码是否满足业务需求仍由项目负责人结合补丁判断。

验收意见绑定当前候选证据摘要。同一候选后台刷新时可继续填写；换单、退回返工或收到新候选时重新填写。点击「确认验收」后，服务端在案件事务内复核批准、项目回执、补丁及独立 CI。冻结检查项缺失、同名结果重复或提交不一致时显示原因，负责人可退回返工。办结单可查看签收时的证据并下载最终证据包。此版本沿用原导出格式和数据库结构。

## 费用预审（V1.1.2）

在「新建案件」选择「费用报销预审」，逐行填写票号、币种、金额和原件位置。人民币 18 元录入 `18.00`，日元 120 円录入 `120`。金额随币种校验精度，系统按币种分别合计。对浏览器未识别的三字母币种，金额框明确标为「最小单位」，按整数录入。没有票号的行可留空，由预审标记。每单支持 1 至 80 行。

确认目标后，工作台显示每行的预审结果和原件定位。「仅看需复核行」可集中查看缺票、重复候选、外币、零金额和单行超过 5,000 元的人民币费用。新版发现跨案件重复票号时，可在结果中打开同项目的关联费用单。旧记录继续按已保存的规则结果展示。例外经 OA 审批后交财务验收；修订方案时保留原行，修改后重新预审。


## 回执异常处置（V1.1.1）

项目负责人在工作台选择 **待核回执**，可按源单号、办理目标、动作业务键或外部目标查找未决写入。队列纳入已标记为未知以及超过发令截止仍在发送中的动作，按截止时间从早到晚分页。选中记录后可查看外部目标、原方案版本与处置备注。

填写说明并选择 **认领回执**。核单人点击 **按原业务键回查** 后，由连接器查询原动作。权威系统暂时查不到时，案件继续待核；回执匹配后按原动作结算，并自动离开队列。交班时可填写说明、释放认领，由下一位负责人接手。财务复核人可在有权访问的费用单中查看进展。认领、释放、回查申请与结果均可从案件办理记录追溯。

队列接口为 `GET /v1/receipt-exceptions?q=关键词&offset=0`。核单命令为 `POST /v1/cases/{id}/receipt-reviews`，沿用案件 ETag、入口幂等键与项目授权。请求携带 `action_id` 和 `operation`（`claim`、`lookup` 或 `release`），认领与释放需额外提交 `note`。旧版未决动作也能从队列查到，本次升级无需迁移数据库。

## 代码入口

| 模块 | 实现 |
|---|---|
| 控制 API 与认证 | [HTTP 路由](src/server.ts)、[事务与认证主体](src/common.ts)、[OIDC 验证](src/oidc.ts) |
| 案件与领域命令 | [创建、修订、验收、租约与幂等](src/commands.ts)、[工作包输入、报价、快照与证据](src/packs.ts) |
| 工作包 | [版本验证与登记](src/catalog.ts)、[需求变更](work-packs/software_change.json)、[费用预审](work-packs/expense_precheck.json) |
| 编排与集成 | [Workflow](src/workflows.ts)、[Worker 与发件箱](src/worker.ts)、[发令、回查与状态推进](src/engine.ts)、[联调对端](src/simulator.ts) |
| 专业岗位 | [双岗草稿、模型适配与预算](src/analysis.ts)、[Python 票据预审](worker/expense.py)、[拉取式节点客户端](scripts/device.mjs) |
| 数据与前端 | [数据库迁移](db/)、[React 工作台](web/app.tsx)、[本地部署](compose.yaml) |

本实现复用了同工作区验证原型的案件优先取锁、租户事务、摘要域分离和 Temporal 信号后回读模式。上游组件通过发行包或容器镜像引用。实际 npm 版本、解析来源和完整性记录在 [package-lock.json](package-lock.json)，镜像摘要记录在 [compose.yaml](compose.yaml)。设计引用的源码提交和许可证可在工作区 `references/source-lock.json` 核对。

## 接口与核对规则

- 员工写命令携带 `Authorization: Bearer …`、`Idempotency-Key`。已有案件命令另带 `If-Match: "<version>"`。同键同载荷返回先前结果，同键异载荷返回 409，旧版本返回 412。查询受项目角色与 PostgreSQL 行级租户策略共同约束。
- `GET /v1/work-packs` 返回版本清单、依赖及摘要。`POST /v1/cases` 绑定工作包版本、源系统、源工单与项目。详情、工件和已发布证据分别从 `/v1/cases/{id}`、`/artifacts/{artifact_id}` 和 `/evidence` 读取，后两项追加在案件详情路径之后。
- 案件命令包括 `start`、`analyses`、`plans`、`decisions`、`acceptances`、`revocations` 和 `cancellations`。冻结内容包括项目、计划、目标、报价、来源、检查集、有效期及已选用的岗位草稿。OA 请求与权威回查按实例和摘要绑定。旧版批准保留证据，下一版须重新请示。
- `POST /v1/connectors/oa/events` 用 `X-Timestamp` 和 `X-Signature` 验证 HMAC-SHA256。签名输入为秒级时间戳、点号与原始请求字节。通知持久化后返回 202。正式结论来自对端回查。
- 动作业务键及冻结载荷在准备时确定。首次发令或回查分别可经 `/v1/actions/{id}/execute` 与 `/reconciliations` 办理。项目创建跨方案复用同一槽，已建项目后续采用更正。发送中断或超时回查原业务键，在对端能证明结果前保持待核。撤权与取消继续保留已在途动作的核对路径。
- `/v1/leases/claim`、`/v1/leases/{id}/heartbeat`、`/v1/leases/{id}/complete` 使用设备身份。90 秒租约绑定节点、代次、任务令牌与方案版本。服务端复算补丁摘要，私有工件仅经鉴权 API 读取。独立检查按最终提交检出文件，并验证冻结检查集。变更由项目负责人验收，费用由财务复核，最终结论绑定候选证据摘要。
- 审计与业务变更在同一事务追加。`history` 同时承担发件箱。Temporal 活动回读控制 API，程序退出后从业务库和历史恢复。无信号时的开发环境补查间隔为 5 秒。

## 接入客户系统

| 能力 | 本地实现与替换点 |
|---|---|
| 身份与边界 | 默认回环 HTTP 加本地人员/服务/设备令牌。员工 OIDC 入口支持已签发 access token。配置 `AUTH_MODE=oidc`、`OIDC_ISSUER`、`OIDC_AUDIENCE`、HTTPS `OIDC_JWKS_URL` 和 `OIDC_SUBJECT_ROLES`（JSON，sub 映射 requester、owner 或 finance）。客户登录跳转、TLS、节点证书和实际目录映射随部署接入。 |
| OA、项目、财务、Git/CI | 本地使用独立进程和 SQLite 回执库，Git 草稿产生真实提交，固定检查在模拟 CI 内运行。在 `CONNECTOR_BASE_URL` 指定内网适配器基址，通过 `POST /effects` 发出冻结动作，通过 `GET /effects/{key}`、`GET /oa/{instance}` 和 `GET /ci/{draft_id}` 回查。对端读写、平台编排和工件读取各使用独立凭据。对接前须核对客户的幂等窗口、撤回、签名、回填与 Git/CI 保护规则。 |
| 模型与计量 | 默认双岗使用 `local-rules@1` 生成有来源的复核草稿，零模型费用。需要客户模型时配置批准的 `MODEL_BASE_URL`（含 OpenAI 兼容 API 的 `/v1`）、`MODEL_ID`、`MODEL_PROJECT`、`MODEL_PRICE_VERSION`、`MODEL_INPUT_PRICE_MINOR_PER_MILLION`、`MODEL_OUTPUT_PRICE_MINOR_PER_MILLION`，按需提供 `MODEL_API_KEY`。三个限额由 `MODEL_TENANT_LIMIT_MINOR`、`MODEL_CASE_LIMIT_MINOR`、`MODEL_ROLE_LIMIT_MINOR` 设置。按 UTC 月、人民币分计量，未知调用继续占用预留，输出经引用与结构校验后作为草稿。 |
| 资料与存储 | 试点的小补丁保存在受 RLS 保护的 PostgreSQL `bytea`。票据输入为结构化行和原件定位。生产对象存储、原始扫描件 OCR 与保留策略、权限目录同步、集中监控及整站跨系统灾备仍需现场实施。业务库、Temporal 和本地对端的恢复步骤已在独立环境验证。 |

## 复验

默认本地规则模式下，运行以下命令。HTTP 集成测试及浏览器测试会创建合成案件，浏览器测试另需 Python Playwright 与 Chromium。测试使用独立源单号，故障用例会让本地模拟项目系统丢弃下一次创建响应，宜在专用联调实例执行。

```bash
npm run build
npm test
python3 test/ui_intake.py
python3 test/ui_change_acceptance.py
python3 test/ui_smoke.py
```

验收覆盖范围、恢复样例和当前交付边界见 [验证记录](VERIFICATION.md)。
