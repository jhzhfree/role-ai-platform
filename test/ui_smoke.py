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
    first = page.get_by_role("group", name="第 1 行票据")
    first.get_by_label("票号").fill(source)
    first.get_by_label("金额（CNY）").fill("18.00")
    first.get_by_label("原件定位").fill("附件1第1页")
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
    # Review a mixed-currency request and follow the duplicate back to the signed handoff.
    second = source + "-B"
    page.get_by_role("button",name="新建",exact=True).click()
    page.get_by_label("工作包").select_option("expense_precheck@1.0.0")
    page.get_by_label("源单号").fill(second)
    page.get_by_label("办理目标").fill("多币种票据复核 " + second)
    page.get_by_label("申请人").fill("试点经办人")
    def fill_line(n, invoice, currency, amount, locator):
        if n > 1:
            page.get_by_role("button",name="添加票据行").click()
        row = page.get_by_role("group",name=f"第 {n} 行票据")
        row.get_by_label("票号").fill(invoice)
        row.get_by_label("币种").fill(currency)
        row.get_by_label("金额（",exact=False).fill(amount)
        row.get_by_label("原件定位").fill(locator)
        return row

    fill_line(1, second, "CNY", "12.34", "附件 A|第 1 页")
    fill_line(2, source, "CNY", "0", "附件 A|第 2 页")
    kwd = fill_line(3, "", "KWD", "1.2345", "外币附件")
    expect(kwd.get_by_role("textbox",name="金额（KWD）")).to_have_attribute("aria-invalid","true")
    page.get_by_role("button",name="保存案件").click()
    expect(page.get_by_role("heading",name="新建案件")).to_be_visible()
    kwd.get_by_label("金额（KWD）").fill("1.234")
    fill_line(4, second+"-J", "JPY", "120", "车票")
    fill_line(5, second+"-Z", "ZZZ", "999999999999999", "外部导入行")
    with page.expect_response(lambda r: r.request.method=="POST" and r.url.endswith("/v1/cases")) as saved:
        page.get_by_role("button",name="保存案件").click()
    sent = saved.value.request.post_data_json["plan"]["lines"]
    assert [r["amount_minor"] for r in sent] == ["1234","0","1234","120","999999999999999"]
    assert sent[0]["source_ref"] == "附件 A|第 1 页"
    page.get_by_role("button",name="确认目标并开始").click()
    expect(page.get_by_role("heading",name="财务预审")).to_be_visible(timeout=20000)
    expect(page.get_by_text("5 行票据 · 4 行需复核",exact=False)).to_be_visible()
    page.get_by_label("仅看需复核行").check()
    expect(page.get_by_role("cell",name="附件 A|第 1 页",exact=True)).to_have_count(0)
    expect(page.get_by_text("缺少票号",exact=True)).to_be_visible()
    page.get_by_role("button",name="查看关联费用单").click()
    expect(page.get_by_role("button",name="下载最终证据包")).to_be_visible()
    page.locator("aside .item").filter(has_text=second).click()
    page.get_by_role("button",name="修订方案").click()
    expect(page.get_by_label("金额（KWD）")).to_have_value("1.234")
    expect(page.get_by_label("金额（ZZZ 最小单位）")).to_have_value("999999999999999")
    for n in range(5,1,-1):
        page.get_by_role("button",name=f"删除第 {n} 行").click()
    page.get_by_label("修订原因").fill("撤回例外行，仅提交已核实票据")
    page.get_by_role("button",name="保存方案").click()
    expect(page.get_by_text("1 行票据 · 0 行需复核",exact=False)).to_be_visible(timeout=20000)
    assert not errors, errors
    print("Chromium 完成财务签收、回执认领与回查、晚到证据下载", source)
    browser.close()

