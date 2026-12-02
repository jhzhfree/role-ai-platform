# 企业工作台安装与客户系统接入

## 安装与身份

本分支从 Paperclip v2026.1117.0 派生，业务层迁入本仓库 V1.1.4 的流程、数据模型、Temporal Worker、费用规则和回归用例。Paperclip 管公司、项目、Issue 和岗位运行。企业库是需求、授权、回执和交付状态的写入方。Temporal 负责轮询与恢复。实验性 Cases 可以独立使用，本工作台的外部写入只由企业 Worker 经动作账本发送。

本地联调在 `enterprise/` 执行 `bash scripts/dev.sh`。Node 24、Python 3、Git、Docker Compose v2 为运行依赖。默认 API 和模拟对端分别监听回环地址的 4691、4692 端口，PostgreSQL 和 Temporal 分别使用 55436、57237。首次启动前可通过同名端口环境变量覆盖。Paperclip 本身按仓库根目录开发说明启动。持久部署应使用受管 PostgreSQL、持久 Temporal、TLS、备份和企业身份，随附 Compose 使用 Temporal 开发服务器。

| 配置位置 | 配置 |
|---|---|
| Paperclip 服务进程 | `ENTERPRISE_URL=http://127.0.0.1:4691`、`ENTERPRISE_COMPANY_ID` 和 `ENTERPRISE_PROJECT_ID` 填 Paperclip 的公司和项目 UUID。令 `ENTERPRISE_USER_ROLES` 为以实际用户 ID 为键的 JSON 对象，例如 `{"employee-id":"requester","lead-id":"owner","reviewer-id":"finance"}` |
| 企业服务 `.env` | 运行 `node scripts/init.mjs` 生成本地配置。新现场设置 `AUTH_MODE=paperclip`、同一个 `ENTERPRISE_COMPANY_ID`，并将 `PROJECT_ID` 设为上述项目 UUID；保留本安装独立的 `TENANT_ID` |
| 两个服务 | 从凭据管理系统配置相同的随机 `ENTERPRISE_BRIDGE_KEY`，至少 32 字符。Paperclip 使用认证模式及真实员工会话。角色配置与项目访问权同时生效，应用每次请求重新检查 |
| 客户系统 | 设置 `ENTERPRISE_PEER=integrations`，Worker 从本地通用网关收发。已有规范化网关可配置 `ENTERPRISE_PEER=external` 和 `CONNECTOR_BASE_URL`。默认 `simulator` 使用独立的合成数据 |
| 机器身份 | 读取外部结果用 `PEER_READ_TOKEN`，发送动作用 `PEER_WRITE_TOKEN`。补丁下载用 `ARTIFACT_TOKEN`，执行节点用 `NODE_TOKEN`。对端仅开放必要路径。费用票据使用受权限保护的原件定位 |

每个企业库和 Worker 实例服务一个公司项目。跨项目安装使用独立数据库、Temporal 服务或隔离部署及独立凭据。此版的负责人和财务角色均由管理员配置。员工从本人任务的更多菜单或公司侧栏提交，负责人在侧栏办理。项目负责人在方案中填写条目编号、负责人、验收条件及检查名，条目随 OA 快照进入 Jira。员工能查看本单项目号、发布进度和结项结果，并可在结项后追加实际使用反馈。

## 工作台如何判断 OA 是否受理

案件列表和详情返回同一个 `approval_progress` 字段。进入等待审批阶段后，服务读取当前修订的请示和发送动作。员工看到办理状态，负责人可在详情核对动作和实例号。

| 页面提示 | 系统依据与后续办理 |
|---|---|
| 等待送达 OA | 当前请示已入队，尚待连接器领取 |
| 正在送达 OA | 连接器已领取，在有效派发期限内等候受理回执 |
| 核对 OA 回执 | 受理结果不明，按原动作键查询。单据仍沿原流程办理 |
| 等待 OA 审批 | 已确认受理回执且当前请示关联了 OA 实例，审批人可在 OA 办理 |
| 请示已到期 | 请负责人修订。排队中已过期的请示会撤销派发；曾经尝试发送且结果不明的动作先核对原回执 |

项目负责人可从「办理概览 → OA 请示派发」查看仍待确认受理的当前请示，按排队、发送、核对回执或到期筛选。列表覆盖本项目仍有效且处于等待审批阶段的案件。系统按当前方案的请示编号找到对应的 `ApprovalRequested` 事件，从该事件的登记时间起按自然时间排序。缺少对应历史的旧单排在末尾，显示「缺少请示提交时间」。排队中的单据还显示请示事件是否已投递至工作流。OA 动作取得确认回执并关联实例号后，单据移出清单。负责人可点原单继续核对。

`GET /v1/approval-dispatch` 需要项目负责人身份。`state` 默认为 `ALL`，可选 `QUEUED`、`SENDING`、`VERIFYING`、`EXPIRED`。项目计数、当前页明细及采样时间来自同一数据库快照。每页 12 笔，点击「刷新」可更新。此入口只读取状态。

开发版 Compose 使用 SQLite WAL 并将 Temporal 定时器处理并发设为 1，供单库开发实例消化积压历史。API 的 `/health` 检查业务库连通性；Compose 的 Temporal 健康检查在默认命名空间查询工作流。工作流在纯人工节点收到信号即唤醒，每 30 分钟兜底检查一次。外部回执、在途动作和失败重试沿用 5 秒检查。

## 员工需求的立项与交付记录

从员工本人或项目负责人的需求详情可查看「立项与交付记录」。最近三条按发生顺序倒排，展开可查看更早的节点。评估意见和补充材料仍在评估记录中。立项后的测试返工、验收退回、再次发布和回滚分别保留各次记录。

已授权的需求详情接口 `GET /v1/cases/{id}` 返回 `milestones`，每条含记录版本、类型、中文标签和平台登记时间。OA 受理依据连接器回执，正式结论依据 OA 回查，发布和回滚依据已核验的部署记录。字段从该租户、该单的业务历史生成，可读取升级前的需求。旧测试记录只显示“已登记独立测试结果”，新记录按平台校验冻结检查项后的结论显示通过或返工。原始审批快照、补丁和回执正文保留在对应权限的证据详情中。

## 自研 OA 和费用草稿

以下路径是平台提供的通用契约。将 `OA_URL` 指向兼容此契约的 OA API 前缀，`OA_TOKEN` 通过 Bearer 头标识调用身份。应用级令牌代表集成服务，最终批准人来自 OA 查询结果。需要员工委托令牌的现场可在 OA 适配层完成身份映射。

| HTTP 操作 | 内容与返回 |
|---|---|
| `POST /approvals` 或 `POST /finance-drafts` | 头部 `Idempotency-Key` 与请求体的 `key` 相同。请求含 `case_id, key, kind, target, digest, payload`。原子保存原键与摘要，返回 `{key,digest,external_id}`。审批的 `payload.digest` 为冻结批准快照摘要，与外层动作摘要用途不同 |
| `GET /approvals/by-key/{key}`、`GET /finance-drafts/by-key/{key}` | 按原键返回同一动作回执。未找到返回 404。结果未知时平台保留原动作并回查 |
| `GET /approvals/{instance}` | 返回 `{instance,digest,status,version,approver}`。这里的 digest 对应批准快照。状态可为 PENDING、APPROVED、REJECTED、REVOKED。终局与撤销结论须有可追溯的审批人和递增版本 |
| OA 通知平台 | 若需降低轮询延迟，调用 `POST /v1/connectors/oa/events`。正文含 `instance,event_id`，头部 `x-timestamp` 是 Unix 秒，`x-signature` 是以 `CALLBACK_KEY` 对“时间戳、一个点、原始正文”计算的 HMAC-SHA256 十六进制值。平台随后回查实例 |

财务角色签收后只产生费用草稿交接回执。OA 撤回由 OA 自身执行。已受理写入保留回执并核对；后续动作依据当前授权决定是否可发。

## Jira

设置 `JIRA_URL,JIRA_PROJECT_KEY,JIRA_ISSUE_TYPE,JIRA_TOKEN,JIRA_API_VERSION`。Cloud 使用版本 3、`JIRA_EMAIL` 和 API token 的 Basic 身份，Data Center 使用版本 2 与 Bearer PAT。服务账号需能浏览指定项目、创建和编辑 Issue、更新标签及写评论。现场必填自定义字段、特殊工作流和子任务指派需要结合 Jira 的字段配置映射。

立项创建项目包 Issue，描述包含批准方案与条目。更正修改同一 Issue，签收证据作为评论写入。每次写入在同一个 Jira 请求中加上动作键和摘要标签。响应丢失后分别用 JQL 或 Issue 标签回查，不重复新增项目单。平台保存每次动作的回执及稳定的项目单号。

## GitLab 草稿、测试和发布

设置 `GITLAB_URL,GITLAB_TOKEN,GITLAB_REPOSITORY,GITLAB_CONTROL_PROJECT,GITLAB_CONTROL_TAG,GITLAB_CONTROL_SHA,GITLAB_DRAFT_JOB,GITLAB_TEST_JOB,GITLAB_RELEASE_JOB,GITLAB_PRODUCTION_ENV`。仓库用完整路径，例如 `delivery/orders`。控制项目可用数字 ID 或完整路径。控制标签必须受保护，配置 SHA 是控制标签对应的完整提交。部署认证服务账号只需查发布、job 和制品；控制项目账号须能在指定受保护标签发起 pipeline。通用网关当前以一个服务账号访问这两个项目，可通过外置网关分离凭据。

1. 在控制项目放置本仓库的控制脚本和 CI 定义，将定义设为项目 CI 配置，并在该版本打受保护标签。使用装有 Git 和 Node 24 的可信 Runner。示例 job 名为 `enterprise-draft`、`enterprise-test`。配置保护变量 `ENTERPRISE_TARGET_REPO,TARGET_BRANCH,ENTERPRISE_ARTIFACT_URL`。`TARGET_TOKEN` 分环境设置，草稿岗可推送草稿分支及创建 MR，独立测试岗只读。只向草稿岗提供 `ARTIFACT_TOKEN`。仅授权服务账号/发布管理员能运行控制流水线、修改保护变量和标签。[示例 CI 定义](gitlab/control.gitlab-ci.yml) · [控制脚本](gitlab/control.mjs)
2. 网关用 API v4 创建带原动作的控制流水线，核对标签、SHA 和来源。草稿 job 下载批准的补丁，校验摘要，基于批准提交创建 `enterprise/{key}` 分支及 Draft MR。网关通过 GitLab MR API 核对源分支、基线及头提交，并从独立 job 取得 `enterprise-ci.json`。示例检查 `message.txt` 的存在、单行及变化，输出 `release.tar` 与制品 SHA-256。实际项目应在独立作业提供批准的测试集合及构建制品。漏项、重名、错误提交和失败结果都会阻止签收。
3. GitLab Environments 记录真实生产发布。配置指定发布 job 及生产环境，发布流水线须对实际部署的制品取摘要，并保存 `enterprise-release.json`。示例字段见下方。网关以 GitLab 部署 API 的成功状态、环境、job、提交和完成时间为准。平台办理人输入部署编号后核单。回滚由发布负责人通过原发布系统执行并取得新的部署编号。

```json
{
  "case_id": "<业务单 UUID>",
  "project": "<Paperclip 项目 UUID>",
  "operation": "deploy",
  "commit": "<部署提交>",
  "release_artifact_sha256": "<部署制品 SHA-256>",
  "previous_commit": "<被替换版本>",
  "previous_artifact_sha256": "<被替换制品 SHA-256>"
}
```

回滚时使用 `operation=rollback` 并带字符串 `rollback_of` 指向原部署编号。恢复的提交和制品必须同时对应原部署的上一版本。观察表登记含时区的起止时间、技术与业务指标、阈值和证据位置。异常要关联事故。达标后记录接手人、遗留事项和给发起人的结论。原签收证据和含发布历史的交付记录可分别下载。早期已签收单可继续下载原证据，缺少受信 CI 制品摘要的旧单无法通过新增发布准入。

控制流水线原回执丢失时，网关按已存 pipeline ID 或在最近 100 次相同 ref 的 API 流水线中按原动作回查。现场应设置足够的制品保留期。若已超出检索范围、写入中断或制品过期，动作留在待核队列，由运维核实，系统不会据此重发。部署操作者和受保护 job 的授权必须由 GitLab 管理。

## 升级、轮换、备份与恢复

从 `enterprise/` 执行以下命令，使用同一个 Compose 项目名与 `.env`。整机演练中先停止该安装的办理进程、Worker 和对端，再停止 Temporal，PostgreSQL 保持运行。运维凭据与备份应由授权管理员保管。

```bash
docker compose stop temporal
bash scripts/operations.sh backup /secure/backups/enterprise-before-upgrade
bash scripts/operations.sh upgrade
docker compose up -d --wait temporal
npm ci --no-audit --no-fund
npm run build
node scripts/services.mjs
```

升级入口支持 V1.1.4 业务库，按事务内原子写入记录 M5 版本并支持重复执行。安装含企业业务库、Temporal 历史、本地对端及网关动作日志。备份目录必须全新，内含 SHA-256 清单。密钥、Paperclip 主库及真实 OA/Jira/GitLab 的备份由各自管理域保管。整站恢复时应在业务静止窗口一并备份 Paperclip 主库和其附件存储，保持原公司、项目和用户 ID。

恢复时在新安装目录准备同版本代码、原租户/项目标识与凭据，使用全新 Compose 项目名、数据卷及空的本地对端目录。
```bash
export COMPOSE_PROJECT_NAME=paperclip-enterprise-recovery
bash scripts/operations.sh restore /secure/backups/enterprise-before-upgrade
bash scripts/operations.sh report
```
恢复到隔离网络并先核对账本，再切换对端、启动 Worker。对账包含签收数、生产结项数、按动作的回执状态、模型预留和实际计量。对同一个备份二次覆盖既有部署会被拒绝。

应用凭据轮换可在维护窗口执行 `node scripts/rotate.mjs NODE_TOKEN`，再将新值通过凭据管理系统同步到执行节点并重新启动双方。轮换桥接密钥也需要同步 Paperclip 服务。数据库用户密码须同时在 Postgres 改密并更新部署配置。自研 OA、Jira、GitLab 的令牌按各自系统的签发/吊销机制轮换。

## 移动办理与消息入口

同一个 Paperclip 公司入口支持桌面和手机浏览器。「办理概览」按当前账号在项目中能查看的全部案件统计，支持按办理目标或源单号搜索，每页 12 单。手机顶部可切换概览与案件列表。在案件详情使用「手机接入」可复制链接、扫码或调用系统分享。

| 首页入口 | 何时进入待办 |
|---|---|
| 负责人 · 待我办理 | 需求待评估或编制立项，待确认目标、提交 OA 或修订，软件变更待验收，以及签收后需登记发布、观察或结项。案件显示当前要做的动作 |
| 员工 · 待我补充 | 本人发起的需求已收到补充要求。提交后由负责人继续评估 |
| 财务 · 待我复核 | 当前项目的费用预审进入人工验收环节 |
| 已结束 | 已取消的单据、已办结的费用单和已完成生产结项的软件变更 |

评估到提交立项期间，项目负责人可在需求详情点击「认领需求」。未认领的单据可直接办理，已认领的单据由认领人评估和提交立项。其他负责人仍能在全部记录里查看该单。发起人能看到办理人，并在收到要求后补充材料。等待补充、暂缓和编制方案期间都保留原认领人。负责人首页的「我认领的需求」包含这些等待中的单据。

需要指定下一位办理人时，当前认领人点击「转交给同事」，选择接收负责人并确认。成功后，需求从原办理人的认领队列移到接收人的认领队列。评估、补充或编制方案的现有阶段及材料继续沿用。员工可在需求详情查看当前办理人，办理记录会保留交出人、接收账号和登记时间。若尚未决定交给谁，本人点击「释放认领」即可退回项目共享队列。提交立项、评估拒绝或取消案件时结束本次认领，历史保留经办账号与时间。项目原有取消权限继续生效。办理记录使用稳定账号标识。Paperclip 的接收列表同时展示姓名和账号，并在提交时重新核对公司有效成员身份、项目读取权限和负责人岗位。独立 OIDC 部署读取本项目的岗位映射。本地模拟环境执行初始化脚本后有两个负责人，可使用 `SECOND_OWNER_TOKEN` 登录第二个账号。

负责人通过 `GET /v1/intake-owners` 读取该项目可转交的其他负责人，每条包含 `id` 和 `name`。

`POST /v1/cases/{id}/intake-claim` 接受 `{"operation":"claim"}`、`{"operation":"release"}` 或 `{"operation":"transfer","to":"<接收账号>"}`，办理人取自会话。请求沿用 `If-Match` 和 `Idempotency-Key`。负责人使用 `queue=claimed` 查询自己的认领。目录响应的 `claimed_count` 给出匹配搜索条件的本人认领总数。案件打开后提交操作，服务端再校验角色、版本及授权。`GET /v1/cases?view=workbench` 支持 `queue=all|action|finished|claimed`、从 1 开始的 `page`、字面搜索词 `q`。响应含当前页 `items`、三项 `counts`、`page` 和 `pages`。无搜索结果时返回空的第 1 页。既有调用方可继续通过 `GET /v1/cases` 读取最近 200 单的数组。

正式部署使用手机可访问的 HTTPS Paperclip 公司地址，例如 `https://work.example.com/ACME/enterprise`。接收人使用自己的 Paperclip 账号登录，项目和角色校验由服务端执行。独立部署可使用相同查询参数并按该部署的身份方式登录。本机回环地址用于调试，页面会提示切换企业域名。二维码在浏览器本地生成。

| 入口参数 | 打开的页面 |
|---|---|
| 无参数 | 当前公司办理概览 |
| `?view=intake` | 员工需求表单 |
| `?case=<案件 UUID>` | 登录后读取该案件的最新进展 |
| `?issue=<Paperclip Issue UUID>` | 从本人 Paperclip 任务发起需求；关联源单时重新校验任务权限 |

管理员可在已有飞书、企业微信应用或 OA 工作门户中配置链接。从 `enterprise/` 运行以下命令可生成**飞书自定义机器人卡片、企业微信群机器人 Markdown 或普通 URL**，由已有消息服务负责投递。生成器只在本机写标准输出。参数依次为渠道、公司办理台地址和目标，目标可为 `home`、`intake` 或案件 UUID。

```bash
node scripts/message-card.mjs feishu https://work.example.com/ACME/enterprise intake
node scripts/message-card.mjs wecom https://work.example.com/ACME/enterprise 99fb78d2-fc48-4c2b-b1cc-695e43d63796
node scripts/message-card.mjs url https://work.example.com/ACME/enterprise home
```

新消息渠道可从 `shared/entry.mjs` 调用 `entryUrl`，再按渠道格式封装。链接仅携带目标参数。默认模板不包含业务正文、访问令牌或 Webhook 密钥。公司登录回跳策略和手机 WebView 登录兼容性需在客户域名下联调。

二维码依赖为 MIT 许可的 `qrcode-generator@2.0.4`，发布源码提交为 `83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8`。npm 归档及校验值记录在 `package-lock.json`。[上游源码](https://github.com/kazuhikoarase/qrcode-generator/tree/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8)

## 项目负责人查看需求首次响应

从「办理概览」打开「需求首次响应」，可查看当前项目待首次答复数、已首次答复数和首次答复耗时中位数。待答复列表优先显示等待最久的需求及当前办理人。切换到已答复可查看提交时间、首次答复时间和用时。点击任一行可打开原单。点击「刷新」更新等待时长和统计结果。

计时从员工提交时的 `CaseCreated` 开始，到第一条 `IntakeAssessed` 为止。要求补充、暂缓、拒绝和建议立项均算答复。认领和转交沿用原提交时间，后续再次评估沿用第一次的答复时间。答复前已取消的需求从等待列表移出，答复后关闭的需求保留在已答复样本中。耗时采用自然时间，中位数只使用已答复样本，没有样本时显示「—」。

`GET /v1/intake-responses` 需要当前项目的负责人身份。`group` 默认为 `pending`，可切换为 `answered` 或 `awaiting_supplement`。`page` 从 1 开始，每页 12 单，超过末页时返回末页。返回的 `as_of`、汇总值和当页明细取自同一次查询。

「待员工补充」列出当前项目中仍处于补充阶段的有效需求，属于已首次答复需求的一部分。列表按最近一次要求补充的时间从早到晚排序，负责人可以直接打开原单核对评估意见。当前轮的等待时间从这次评估登记起算，使用自然时间。员工提交材料后，刷新即可看到需求移出等待列表，仍可在「已首次答复」查看累计轮次。

每条结论为 `SUPPLEMENT` 的 `IntakeAssessed` 记一次要求补充，每条 `IntakeSupplemented` 记一次员工提交。暂缓、认领、转交和再次查看都不增加轮次。已取消需求退出等待列表，已登记的轮次仍随答复记录保留。

## 核对软件变更的返工记录

项目负责人打开软件变更详情即可查看「返工记录」，最新一轮排在最前。独立测试退回显示 CI 回执中的失败检查与提交。人工验收退回显示经办人、意见、关联需求条目以及被退回的候选摘要。新记录保存退回时的方案版本和开发轮次，后续生成新候选或完成签收后仍可查阅。旧记录按实际留存字段展示。

在「真人验收」填写意见，退回时选择实现不符合要求、验收条件不清、交付证据不足或其他原因。可关联当前冻结方案中的一条需求条目，默认按整笔交付记录。若需改变获批范围或验收条件，使用「修订方案」重新请示。

现有 `POST /v1/cases/{id}/acceptances` 在软件变更退回时接受可选字段 `rework_reason` 和 `criterion_id`，并沿用原候选摘要、幂等键和版本校验。原因代码为 `IMPLEMENTATION`、`UNCLEAR_CRITERION`、`EVIDENCE` 或 `OTHER`。原调用方可以继续仅提交退回意见。

## 项目返工统计

项目负责人在「办理概览 → 项目返工统计」查看本项目软件变更的累计退回次数、涉及案件数和明确关联的获批条目数。选择原因可打开对应的退回明细，再点源单号回到案件的返工记录。已签收和已关闭的变更也计入历史统计。

每条人工验收退回或有明确返工结论的独立 CI 记录计一次。人工退回沿用当时登记的原因，未分类的旧记录列入「未登记原因」。CI 单列「独立测试退回」。条目使用案件、退回时的方案版本和条目编号去重，整单退回和仅登记 CI 检查名的事件只计退回和案件数。总计在全部事件中去重，同一案件或条目可能出现在多个原因下。

`GET /v1/rework-report` 使用当前租户、项目与负责人身份。可传 `reason`（默认 `ALL`，或具体人工原因代码、`CI`、`UNCLASSIFIED`）和从 1 起的 `page`。汇总与明细读取同一份数据库快照，明细按退回时间倒序，每页 12 条。
