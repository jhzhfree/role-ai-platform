"""Exercise an approval, a candidate replacement during review, and the signed evidence."""
import json
import os
from pathlib import Path
import shutil
import subprocess
from playwright.sync_api import sync_playwright, expect

settings = dict(row.split("=", 1) for row in Path(".env").read_text().splitlines() if "=" in row)
base = "http://127.0.0.1:" + settings["PORT"]


def pilot(code, *args):
    imports = """
    import {approve, change, ok, patch, read, requestDecision, sampleChange, until} from './scripts/pilot.mjs';
    import {submitPatch} from './scripts/device.mjs';
    """
    return json.loads(subprocess.check_output(
        ["node", "--env-file=.env", "--input-type=module", "-e", imports + code, *args], text=True))


first = pilot("""
const c=await ok('/v1/cases',{body:await sampleChange()});
await change(c.case_id,'start',{});await requestDecision(c.case_id);await approve(c.case_id);
await until(c.case_id,v=>v.task&&!v.task.completed);await submitPatch(patch,c.case_id);
console.log(JSON.stringify(await until(c.case_id,v=>v.candidate)));
""")
detail = base + "/v1/cases/" + first["case_id"]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base)
    page.get_by_label("员工令牌").fill(settings["OWNER_TOKEN"])
    page.get_by_role("button", name="进入工作台").click()
    page.locator("aside .item").filter(has_text=first["source_id"]).click()
    panel = page.locator(".changeEvidence")
    expect(panel.get_by_role("heading", name="交付核对", exact=True)).to_be_visible()
    scope = first["approvals"][0]["snapshot"]["plan"]["scope"]
    expect(panel.get_by_role("row", name="交付范围",exact=False).get_by_role("cell",name=scope,exact=True)).to_have_count(2)
    expect(panel.get_by_role("row", name="交付提交", exact=False)).to_contain_text(first["ci"]["commit"])
    for check in first["plan"]["checks"]:
        expect(panel.get_by_text(check + " · 通过", exact=True)).to_be_visible()
    note = page.get_by_label("验收意见")
    note.fill("仅适用于首版")
    # Emulate a tab that missed intermediate states while a second reviewer returned the case.
    page.route(detail, lambda r: r.fulfill(json=first))
    with page.expect_response(lambda r: r.url == detail):
        page.wait_for_timeout(3300)
    expect(note).to_have_value("仅适用于首版")
    second = pilot("""
    const id=process.argv[1], c=await read(id);
    await change(id,'acceptances',{outcome:'RETURNED',comment:'二次复核',evidence_bundle_digest:c.candidate.digest});
    await until(id,v=>v.task&&!v.task.completed);await submitPatch(patch.replace('approved change','replacement'),id);
    console.log(JSON.stringify(await until(id,v=>v.candidate)));
    """, first["case_id"])
    assert second["candidate"]["digest"] != first["candidate"]["digest"]
    page.unroute(detail)
    expect(panel.get_by_role("row", name="交付提交", exact=False)).to_contain_text(second["ci"]["commit"],timeout=15000)
    expect(note).to_have_value("")
    expect(page.get_by_role("button", name="确认验收")).to_be_disabled()
    note.fill("已核对修订提交和全部冻结检查项")
    page.get_by_role("button", name="确认验收").click()
    expect(panel.get_by_role("heading", name="签收时的交付证据")).to_be_visible(timeout=20000)
    with page.expect_download() as dl:
        page.get_by_role("button",name="下载最终证据包").click(timeout=20000)
    final = json.loads(Path(dl.value.path()).read_text())
    assert final["candidate"]["digest"] == second["candidate"]["digest"]
    assert final["acceptance"]["comment"] == "已核对修订提交和全部冻结检查项"
    assert not errors, errors
    print("浏览器完成两版候选交付核对与签收", first["source_id"])
    browser.close()
