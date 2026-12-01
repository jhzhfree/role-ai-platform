"""Verify the applicant and project owner handoff in separate Chromium sessions."""
import json
import os
import re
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
    expect(applicant.get_by_role("button", name="需求首次响应")).to_have_count(0)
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
    owner.get_by_role("button", name="认领需求", exact=True).click()
    expect(owner.locator(".intakeClaim")).to_contain_text("我已认领")
    expect(owner_row).to_contain_text("办理人 · project-owner")
    expect(applicant.locator(".intakeClaim")).to_contain_text("project-owner", timeout=10000)
    if preview := os.getenv("PREVIEW_DIR"):
        Path(preview).mkdir(parents=True, exist_ok=True)
        owner.set_viewport_size({"width": 390, "height": 844})
        owner.locator(".intakeClaim").scroll_into_view_if_needed()
        assert owner.evaluate("document.documentElement.scrollWidth <= innerWidth")
        owner.screenshot(path=str(Path(preview) / "负责人手机-认领需求.png"))
        owner.set_viewport_size({"width": 1280, "height": 720})
    owner.get_by_role("button", name="释放认领").click()
    expect(owner.locator(".intakeClaim")).to_contain_text("待项目负责人认领")
    owner.get_by_role("button", name="认领需求", exact=True).click()
    expect(owner.get_by_role("button", name="释放认领")).to_be_visible()
    owner.get_by_role("button", name="转交给同事").click()
    owner.get_by_label("接收负责人").select_option("project-deputy")
    if preview:
        owner.set_viewport_size({"width": 390, "height": 844})
        owner.locator(".intakeTransfer").scroll_into_view_if_needed()
        assert owner.evaluate("document.documentElement.scrollWidth <= innerWidth")
        owner.screenshot(path=str(Path(preview) / "手机端-转交需求.png"))
        owner.set_viewport_size({"width": 1280, "height": 720})
    owner.get_by_role("button", name="确认转交").click()
    expect(owner.locator(".intakeClaim")).to_contain_text("project-deputy")
    expect(owner.get_by_label("评估结论")).to_have_count(0)
    expect(applicant.locator(".intakeClaim")).to_contain_text("project-deputy", timeout=10000)
    owner = login("SECOND_OWNER_TOKEN")
    owner.get_by_placeholder("目标或源单号").fill(problem)
    owner.get_by_role("button", name="我认领的需求").click()
    owner_row = owner.locator("aside .item").filter(has_text=problem)
    owner_row.click()
    expect(owner.locator(".intakeClaim")).to_contain_text("我已认领")
    owner.get_by_label("办理进度", exact=True).select_option("action")
    owner.get_by_label("评估结论").select_option("SUPPLEMENT")
    owner.get_by_label("评估意见").fill("请说明例外处理")
    owner.get_by_role("button",name="登记评估").click()
    expect(owner_row).to_have_count(0)
    owner.get_by_label("办理进度", exact=True).select_option("claimed")
    expect(owner_row).to_contain_text("待发起人补充")
    owner.get_by_label("办理进度", exact=True).select_option("action")
    applicant.get_by_label("办理进度", exact=True).select_option("action")
    expect(applicant.locator("aside .item").filter(has_text=problem)).to_contain_text("补充材料", timeout=10000)
    reviewer = login("OWNER_TOKEN")
    reviewer.set_viewport_size({"width":390, "height":844})
    reviewer.get_by_role("button", name="需求首次响应").click()
    reviewer.get_by_role("button", name=re.compile("^待员工补充")).click()
    waiting = reviewer.locator(".responseRow").filter(has_text=problem)
    # Find this new request even if older waiting cases already fill earlier pages.
    while not waiting.count():
        expect(reviewer.get_by_role("heading", name="等待员工补充的需求")).to_be_visible()
        if waiting.count():
            break
        next_page = reviewer.locator(".responseReport").get_by_role("button", name="下一页")
        expect(next_page).to_be_enabled()
        with reviewer.expect_response(lambda r: "group=awaiting_supplement" in r.url):
            next_page.click()
    expect(waiting).to_contain_text("要求补充 1 轮 · 已提交 0 轮")
    expect(waiting).to_contain_text("本轮已等")
    assert reviewer.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if preview:
        waiting.scroll_into_view_if_needed()
        reviewer.screenshot(path=str(Path(preview) / "手机端-待员工补充.png"))
    applicant.get_by_label("补充说明").fill("允许说明原因后提交")
    applicant.get_by_role("button",name="提交补充").click()
    expect(owner.get_by_text("允许说明原因后提交",exact=True)).to_be_visible(timeout=10000)
    with reviewer.expect_response(lambda r: "group=awaiting_supplement" in r.url):
        reviewer.get_by_role("button", name="刷新").click()
    expect(reviewer.get_by_role("heading", name="等待员工补充的需求")).to_be_visible()
    expect(waiting).to_have_count(0)
    reviewer.close()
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
    owner.get_by_label("办理进度", exact=True).select_option("claimed")
    expect(owner.locator("aside")).to_contain_text("没有符合条件的案件")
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
    owner.get_by_role("button", name="返回办理概览").click()
    owner.get_by_role("button", name="需求首次响应").click()
    expect(owner.get_by_role("heading", name="等待最久的需求")).to_be_visible()
    owner.set_viewport_size({"width":390, "height":844})
    owner.get_by_role("button", name=re.compile("^已首次答复")).click()
    row = owner.locator(".responseRow").filter(has_text=problem)
    expect(row).to_contain_text("要求补充 1 轮 · 已提交 1 轮")
    expect(row).to_contain_text("首次答复于")
    expect(row).to_contain_text("用时")
    assert owner.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if preview:
        owner.screenshot(path=str(Path(preview) / "手机端-需求首次响应.png"))
    row.click()
    expect(owner.locator("article")).to_contain_text(problem)
    print("三身份浏览器转交、办理、立项记录与手机首次答复报表通过", case_id)
    browser.close()
