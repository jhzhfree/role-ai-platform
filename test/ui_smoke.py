"""Run against the local pilot with Playwright for Python and Chromium."""
import os
import shutil
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import sync_playwright, expect

settings = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines() if "=" in line)
source = "UI-" + str(uuid4())[:8]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("http://127.0.0.1:" + settings["PORT"])

    def login(key):
        page.get_by_label("员工令牌").fill(settings[key])
        page.get_by_role("button", name="进入工作台").click()

    login("OWNER_TOKEN")
    page.get_by_role("button", name="新建", exact=True).click()
    page.get_by_label("工作包").select_option("expense_precheck@1.0.0")
    page.get_by_label("源单号").fill(source)
    page.get_by_label("办理目标").fill("浏览器费用预审 " + source)
    page.get_by_label("申请人").fill("试点经办人")
    page.get_by_label("票据（", exact=False).fill(source + "|1800|CNY|附件1第1页")
    page.get_by_role("button", name="保存案件").click()
    page.get_by_role("button", name="确认目标并开始").click()
    expect(page.get_by_role("heading", name="财务预审")).to_be_visible(timeout=20000)
    page.get_by_role("button", name="退出").click()
    login("FINANCE_TOKEN")
    page.get_by_role("button", name=source, exact=False).first.click()
    page.get_by_label("验收意见").fill("已核对票据、原件定位及汇总金额。")
    page.get_by_role("button", name="确认验收").click()
    export = page.get_by_role("button", name="下载最终证据包")
    expect(export).to_be_visible(timeout=20000)
    with page.expect_download() as result:
        export.click()
    import json
    evidence = json.loads(Path(result.value.path()).read_text())
    assert evidence["acceptance"]["by"] == "finance-reviewer"
    assert evidence["receipt"]["kind"] == "finance.handoff"
    assert evidence["candidate"]["bundle"]["source"]["id"] == source
    assert not errors, errors
    print("Chromium 完成财务角色交接、候选验收与证据下载", source)
    browser.close()

