"""Exercise mobile case links with real role-scoped API calls and a synthetic HTTPS ingress."""
import json
import os
import shutil
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

settings=dict(line.split("=",1) for line in Path(".env").read_text().splitlines() if "=" in line)
base="http://127.0.0.1:"+settings["PORT"]
origin="https://workbench.example.test"
def rows(role):
    req=urllib.request.Request(base+"/v1/cases",headers={"authorization":"Bearer "+settings[role+"_TOKEN"]})
    return json.load(urllib.request.urlopen(req))
requester_ids={r["id"] for r in rows("REQUESTER")}
owner_rows=rows("OWNER")
foreign=next(r for r in owner_rows if r["id"] not in requester_ids)
shots=os.environ.get("PREVIEW_DIR")
def capture(page,name):
    if shots:
        Path(shots).mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(Path(shots)/name))
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    def login(role, search="", mobile=True):
        context=browser.new_context(viewport={"width":390 if mobile else 1440,"height":844 if mobile else 900},
                                    is_mobile=mobile,has_touch=mobile,permissions=["clipboard-read","clipboard-write"])
        page=context.new_page()
        def gateway(route):
            r=route.fetch(url=base+route.request.url.removeprefix(origin),timeout=10000)
            route.fulfill(response=r)
        page.route(origin+"/**",gateway)
        page.goto(origin+"/"+search)
        page.get_by_label("员工令牌").fill(settings[role+"_TOKEN"])
        page.get_by_role("button",name="进入工作台").click()
        return page
    owner=login("OWNER")
    expect(owner.get_by_role("heading",name="办理概览")).to_be_visible()
    expect(owner.locator(".recentCase").first).to_be_visible()
    assert owner.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(owner,"01-手机办理概览.png")
    owner.locator(".metric-action").click()
    expect(owner.locator(".recentCase").first).to_be_visible()
    pagination=owner.locator(".overview").get_by_role("navigation",name="案件分页")
    if pagination.count():
        first_source=owner.locator(".recentCase").first.inner_text()
        pagination.get_by_role("button",name="下一页").click()
        expect(pagination).to_contain_text("第 2 /")
        expect(owner.locator(".recentCase").first).not_to_have_text(first_source)
        pagination.get_by_role("button",name="上一页").click()
        expect(pagination).to_contain_text("第 1 /")
    capture(owner,"04-手机岗位待办.png")
    owner.locator(".metric-all").click()
    owner.get_by_role("button",name="案件列表",exact=True).click()
    owner.get_by_placeholder("目标或源单号").fill(foreign["source_id"])
    owner.locator("aside .item").first.click()
    expect(owner.locator("article")).to_contain_text(foreign["source_id"])
    owner.get_by_role("button",name="手机接入").click()
    dialog=owner.get_by_role("dialog")
    link=dialog.get_by_label("办理链接").input_value()
    assert link==origin+"/?case="+foreign["id"]
    expect(dialog.locator("canvas")).to_be_visible()
    assert dialog.locator("canvas").evaluate("c => c.width > 0 && c.getContext('2d').getImageData(20,20,1,1).data[0] < 100")
    dialog.get_by_role("button",name="复制链接").click()
    expect(dialog.get_by_role("status")).to_have_text("链接已复制")
    assert owner.evaluate("navigator.clipboard.readText()")==link
    capture(owner,"02-手机接入.png")
    dialog.get_by_role("button",name="关闭").click()
    denied=login("REQUESTER","?case="+foreign["id"])
    expect(denied.get_by_role("alert")).to_be_visible()
    expect(denied.locator("article")).not_to_contain_text(foreign["source_id"])
    accepted=login("OWNER","?case="+foreign["id"])
    expect(accepted.locator("article")).to_contain_text(foreign["source_id"])
    intake=login("REQUESTER","?view=intake")
    expect(intake.get_by_label("遇到什么问题")).to_be_visible()
    desktop=login("OWNER",mobile=False)
    expect(desktop.locator(".recentCase").first).to_be_visible()
    capture(desktop,"03-桌面办理概览.png")
    desktop.locator(".metric-action").click()
    assert desktop.locator("aside select").input_value()=="action"
    # The board shell fixture supplies a company URL and session. The form and API are real.
    company,issue=str(uuid4()),str(uuid4())
    prefix="/api/companies/"+company+"/enterprise"
    frame_context=browser.new_context(viewport={"width":390,"height":844},is_mobile=True)
    frame_page=frame_context.new_page()
    def board_route(route):
        url=urlsplit(route.request.url)
        if url.path=="/ACME/enterprise":
            route.fulfill(content_type="text/html",body=f'<meta name="viewport" content="width=device-width"><iframe title="办理" style="width:100%;height:700px;border:0" src="{prefix}/?issue={issue}"></iframe>')
            return
        assert url.path.startswith(prefix+"/")
        upstream=route.fetch(url=base+url.path[len(prefix):]+("?" + url.query if url.query else ""),headers={"authorization":"Bearer "+settings["REQUESTER_TOKEN"]})
        route.fulfill(status=upstream.status,headers={"content-type":upstream.headers["content-type"]},body=upstream.body())
    frame_page.route(origin+"/**",board_route)
    frame_page.goto(origin+"/ACME/enterprise?issue="+issue+"&tracking=example")
    frame=frame_page.frame_locator("iframe")
    expect(frame.locator('input[name="issue_id"]')).to_have_value(issue)
    frame.get_by_role("button",name="手机接入").click()
    expect(frame.get_by_label("办理链接")).to_have_value(origin+"/ACME/enterprise?issue="+issue)
    frame.get_by_role("button",name="关闭").click()
    frame.get_by_role("button",name="新需求",exact=True).click()
    expect(frame.locator('input[name="issue_id"]')).to_have_value("")
    frame.get_by_role("button",name="手机接入").click()
    expect(frame.get_by_label("办理链接")).to_have_value(origin+"/ACME/enterprise?view=intake")
    browser.close()
    print("手机与桌面工作台、扫码目标、复制链接、跨账号鉴权及岗位筛选通过")
