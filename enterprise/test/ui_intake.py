"""Verify the applicant and project owner handoff in separate Chromium sessions."""
import json
import os
import shutil
import subprocess
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

settings = dict(s.split("=", 1) for s in Path(".env").read_text().splitlines() if "=" in s)
base = "http://127.0.0.1:" + settings["PORT"]
problem = "重复报销提醒 " + uuid4().hex[:8]


def pilot(expression):
    return subprocess.check_output([
        "node", "--env-file=.env", "--input-type=module", "-e",
        "import {sampleChange,approve,until} from './scripts/pilot.mjs';" + expression,
    ], text=True)


sample = json.loads(pilot("console.log(JSON.stringify((await sampleChange()).plan))"))
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    def login(token):
        page = browser.new_page()
        page.goto(base)
        page.get_by_label("员工令牌").fill(settings[token])
        page.get_by_role("button", name="进入工作台").click()
        return page

    applicant = login("REQUESTER_TOKEN")
    applicant.get_by_role("button", name="发起需求").click()
    applicant.get_by_label("遇到什么问题").fill(problem)
    applicant.get_by_label("影响哪些人或业务").fill("财务复核")
    applicant.get_by_label("期望达到什么结果").fill("提醒重复报销")
    with applicant.expect_response(lambda r: r.url.endswith("/v1/intakes") and r.request.method == "POST") as response:
        applicant.get_by_role("button", name="提交需求").click()
    case_id = response.value.json()["case_id"]
    owner = login("OWNER_TOKEN")
    owner.get_by_placeholder("目标或源单号").fill(problem)
    owner.get_by_role("button", name="待我办理").click()
    owner_row = owner.locator("aside .item").filter(has_text=problem)
    expect(owner_row).to_contain_text("评估需求")
    owner_row.click()
    owner.get_by_label("评估结论").select_option("SUPPLEMENT")
    owner.get_by_label("评估意见").fill("请说明例外处理")
    owner.get_by_role("button",name="登记评估").click()
    expect(owner_row).to_have_count(0)
    applicant.get_by_label("办理进度", exact=True).select_option("action")
    expect(applicant.locator("aside .item").filter(has_text=problem)).to_contain_text("补充材料", timeout=10000)
    applicant.get_by_label("补充说明").fill("允许说明原因后提交")
    applicant.get_by_role("button",name="提交补充").click()
    expect(owner.get_by_text("允许说明原因后提交",exact=True)).to_be_visible(timeout=10000)
    owner.get_by_label("评估结论").select_option("RECOMMEND")
    owner.get_by_label("评估意见").fill("可在当前项目实施")
    owner.get_by_role("button",name="登记评估").click()
    expect(owner_row).to_contain_text("编制立项方案")
    owner.get_by_role("button",name="编制立项方案",exact=True).click()
    expect(owner.get_by_label("办理目标")).to_have_value("提醒重复报销")
    for label, key in [("交付范围","scope"),("接收方","recipient"),("交付日期","delivery_date"),
                       ("仓库","repository"),("基线提交 SHA","base_commit")]:
        owner.get_by_label(label).fill(sample[key])
    owner.get_by_role("button",name="冻结并提交立项审批（7 天）").click()
    expect(applicant.locator("article .ribbon")).to_have_text("等待 OA 审批",timeout=15000)
    expect(owner_row).to_have_count(0)
    pilot("const id="+json.dumps(case_id)+";await approve(id);await until(id,c=>c.projectReceipt);")
    expect(applicant.locator("article dt").get_by_text("项目包",exact=True)).to_be_visible(timeout=15000)
    expect(applicant.locator("article")).to_contain_text("允许说明原因后提交")
    assert not applicant.get_by_role("button",name="编制立项方案",exact=True).count()
    for page in [applicant, owner]:
        timeline = page.get_by_role("region", name="立项与交付记录")
        expect(timeline.get_by_text("项目包已建立", exact=True)).to_be_visible()
        expect(timeline.get_by_text("已提交 OA 请示", exact=True)).to_be_hidden()
        timeline.locator("summary").click()
        expect(timeline.get_by_text("已提交 OA 请示", exact=True)).to_be_visible()
    print("双身份浏览器办理与立项记录通过", case_id)
    browser.close()
