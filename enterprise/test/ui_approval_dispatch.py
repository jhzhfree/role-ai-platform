"""Run from the controlled OA dispatch integration fixture with OA_DISPATCH_BROWSER=1."""
import os
import shutil
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

base, case_id = sys.argv[1:]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.goto(base)
    page.get_by_label("员工令牌").fill(os.environ["OWNER_TOKEN"])
    page.get_by_role("button", name="进入工作台").click()
    page.get_by_role("button", name="OA 请示派发").click()
    page.get_by_label("派发状态").select_option("VERIFYING")
    expect(page.get_by_text("当前没有符合条件的请示。")).to_be_visible()
    page.get_by_label("派发状态").select_option("QUEUED")
    row = page.locator(".dispatchReport .recentCase").filter(has_text=case_id)
    expect(row).to_contain_text("请示事件待投递至工作流")
    expect(row).to_contain_text("已等待")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if dest := os.getenv("PREVIEW_DIR"):
        Path(dest).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(dest) / "手机端-OA请示派发.png"))
    with page.expect_response(lambda r: r.url == base + "/v1/cases/" + case_id) as opened:
        row.click()
    assert opened.value.json()["case_id"] == case_id
    expect(page.locator("article .ribbon").filter(has_text="方案 v1")).to_contain_text("等待送达 OA")
    browser.close()
