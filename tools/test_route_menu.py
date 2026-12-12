"""Offline smoke tests. Run with python tools/test_route_menu.py."""
import gzip
import re
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from test_storage import snapshot


def wait_panel(page):
    # The next button can move between pointerdown and pointerup as the sheet resizes.
    page.locator("#sheet").evaluate("""async sheet => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        await Promise.allSettled(sheet.getAnimations().map(a => a.finished));
    }""")


def check(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.context.route("https://**", lambda r: r.abort())
    page.context.route("**/data/manifest.json", lambda r: r.fulfill(json={
        "date": "2026-01-01", "ways": 0, "bytes": 42, "tiles": {"39_1221": 123}, "tileLat": .04, "tileLon": .06}))
    # Closed rectangle, about 5 km, in the same delta format as published streets.
    tile = {"h": ["residential"], "n": [], "w": [[1, 0, -1, 0, [1, 1, 1, 1, -3],
            [235200, 4885600, 1700, 0, 0, 1130, -1700, 0, 0, -1130]]]}
    page.context.route("**/data/t/39_1221.json.gz", lambda r: r.fulfill(body=gzip.compress(json.dumps(tile).encode())))
    stations = [["Châtelet", 2.352, 48.856, "Métro"], ["Gare de Lyon", 2.373, 48.845, "RER"]]
    page.context.route("**/data/stations.json.gz", lambda r: r.fulfill(body=gzip.compress(json.dumps(stations).encode())))
    page.add_init_script("""navigator.geolocation.getCurrentPosition = cb => window.answer = () =>
      cb({coords:{longitude:2.352,latitude:48.856}})""")
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.set_default_timeout(4000)
    page.locator("#fileIn").set_input_files(snapshot())
    expect(page.locator("#dataStatus")).to_contain_text("test.fwss")
    page.locator('[data-tab="route"]').click()
    start = page.locator("#fromQ")
    page.locator('[data-pick="from"]').click()
    page.locator('[data-tab="commune"]').click()
    wait_panel(page)
    page.mouse.click(page.viewport_size["width"] // 2, 175)
    expect(start).to_have_value("")
    page.locator('[data-tab="route"]').click()
    page.locator('[data-gps="from"]').click()
    page.locator('[data-station="from"]').click()
    wait_panel(page)
    page.locator('[data-for="fromQ"] li').filter(has_text="Châtelet").click()
    page.evaluate("window.answer()")
    expect(start).to_have_value("Gare Châtelet")
    wait_panel(page)
    page.locator('[data-station="to"]').click()
    expect(page.locator('[data-station="to"]')).to_have_attribute("aria-pressed", "true")
    wait_panel(page)
    page.locator('[data-for="toQ"] li').filter(has_text="Gare de Lyon").click()
    expect(page.locator("#toQ")).to_have_value("Gare de Lyon")
    wait_panel(page)
    page.locator('[data-pick="to"]').click()
    page.keyboard.press("Escape")
    expect(page.locator('[data-pick="to"]')).to_have_attribute("aria-pressed", "false")
    page.locator("#modeLoop").click()
    page.locator('[data-pick="from"]').click()
    wait_panel(page)
    page.mouse.click(page.viewport_size["width"] // 2, 198)
    expect(start).to_have_value(re.compile(r"48\.\d+, 2\.\d+"))
    page.locator('[data-gps="from"]').click()
    page.evaluate("window.answer()")
    expect(start).to_have_value("Ma position")
    page.locator("#go").click()
    expect(page.locator("#routeOut")).to_contain_text("aucun tronçon répété")
    expect(page.locator("#routeOut .sel")).to_contain_text("Boucle A")
    page.locator("#loopKm").press("ArrowRight")
    expect(page.locator("#routeOut .card")).to_have_count(0)
    assert not errors, errors


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(Path(__file__).resolve().parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        for width in (360, 390, 1280):
            check(browser.new_page(viewport=dict(width=width, height=800), service_workers="block"))
            print(f"OK ({width}px)")
        browser.close()
        server.shutdown()
