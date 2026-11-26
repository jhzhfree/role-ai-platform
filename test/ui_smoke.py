"""Run against the local pilot with Playwright for Python and Chromium."""
import os
import shutil
import json
import urllib.request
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
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/v1/cases")) as created:
        page.get_by_role("button", name="保存案件").click()
    case_id = created.value.json()["case_id"]
    page.get_by_role("button", name="确认目标并开始").click()
    expect(page.get_by_role("heading", name="财务预审")).to_be_visible(timeout=20000)
    page.get_by_role("button", name="退出").click()
    login("FINANCE_TOKEN")
    page.get_by_role("button", name=source, exact=False).first.click()
    def visibility(visible):
        body = json.dumps({"case_id":case_id, "kind":"finance.handoff", "visible":visible}).encode()
        req = urllib.request.Request("http://127.0.0.1:"+settings["SIM_PORT"]+"/operator/receipt-visibility",data=body,
            headers={"Authorization":"Bearer "+settings["SIM_ADMIN_TOKEN"],"Content-Type":"application/json"})
        with urllib.request.urlopen(req,timeout=5) as response:
            assert response.status == 200

    visibility(False)
    page.get_by_label("验收意见").fill("已核对票据、原件定位及汇总金额。")
    page.get_by_role("button", name="确认验收").click()
    try:
        expect(page.get_by_role("heading",name="待核回执 · 财务草稿交接")).to_be_visible(timeout=20000)
        expect(page.get_by_role("button",name="认领回执")).to_have_count(0)
        page.get_by_role("button",name="退出").click()
        login("OWNER_TOKEN")
        page.get_by_role("button",name="待核回执",exact=True).click()
        page.get_by_label("筛选待核回执").fill(source)
        page.locator(".queueRow").filter(has_text=source).click()
        page.get_by_label("处置说明").fill("核实财务交接是否已生成")
        page.get_by_role("button",name="认领回执").click()
        page.get_by_role("button",name="按原业务键回查").click()
        expect(page.get_by_role("status").filter(has_text="外部系统暂未返回回执")).to_be_visible(timeout=20000)
    finally:
        visibility(True)
    export = page.get_by_role("button", name="下载最终证据包")
    expect(export).to_be_visible(timeout=20000)
    with page.expect_download() as result:
        export.click()
    evidence = json.loads(Path(result.value.path()).read_text())
    assert evidence["acceptance"]["by"] == "finance-reviewer"
    assert evidence["receipt"]["kind"] == "finance.handoff"
    assert evidence["candidate"]["bundle"]["source"]["id"] == source
    assert not errors, errors
    print("Chromium 完成财务签收、回执认领与回查、晚到证据下载", source)
    browser.close()

