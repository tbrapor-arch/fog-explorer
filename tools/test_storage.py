"""Run with python tools/test_storage.py (Playwright and Chromium required)."""
import gzip
import json
import io
import os
import threading
import zipfile
import zlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright, expect


def snapshot():
    buf = io.BytesIO()
    tile = bytearray(32768 + 515)
    tile[0] = tile[32768] = 1
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("Model/*/abcdlee", zlib.compress(tile))
    return dict(name="test.fwss", mimeType="application/zip", buffer=buf.getvalue())


def check(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("https://**", lambda r: r.abort())
    page.add_init_script("""if (!sessionStorage.seeded) {
      localStorage.base = 'other-map';
      localStorage.tol = '2';
      sessionStorage.seeded = 'yes';
    }""")
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.set_default_timeout(5000)
    status = page.locator("#dataStatus")
    expect(status).to_contain_text("Aucune trace.")
    page.evaluate("""async () => {
      const s = await import('./js/store.js');
      if (s.ls.get('tol') !== '2' || localStorage.tol) throw Error('migration');
      await s.saveTraces({meta: {source:'old'}}, {revision: 1});
      try { await s.saveTraces({meta: {source:'new'}}, {invalid: () => {}}); } catch {}
      if ((await s.idbGet('fog')).meta.source !== 'old' ||
          (await s.idbGet('dbxCache')).revision !== 1) throw Error('rollback');
    }""")
    page.locator("#fileIn").set_input_files(snapshot())
    expect(status).to_contain_text("test.fwss")
    # Freshly serialized bytes are transferable, but the worker's cache must
    # remain usable after the first response has been sent to the page.
    assert page.evaluate("""async () => {
      const {rpc} = (await import('./js/initWorker.js')).initWorker();
      const {keys, data} = await (await import('./js/store.js')).idbGet('fog');
      await rpc('setFog', {keys, data}, null, [keys.buffer, data.buffer]);
      if (keys.byteLength || data.byteLength) return false;
      for (let i = 0; i < 2; i++) {
        const network = await rpc('network');
        if (network.comps[0].map.data[0] !== 1) return false;
      }
      return true;
    }""")
    assert page.evaluate("async () => !(await (await import('./js/store.js')).idbGet('dbxCache'))")
    page.reload()
    expect(status).to_contain_text("test.fwss")
    page.evaluate("""async () => {
      const s = await import('./js/store.js');
      await s.idbSet('pcts', {radius: 2, values: {75056: {p: 0.9}}});
      localStorage.otherApp = sessionStorage.otherApp = 'keep';
      sessionStorage.dbx_state = 'test';
    }""")
    page.reload()
    expect(status).to_contain_text("test.fwss")
    page.evaluate("""() => {
      const slider = document.querySelector('#tol');
      slider.value = '3';
      slider.dispatchEvent(new Event('input'));
      slider.dispatchEvent(new Event('change'));
    }""")
    assert page.evaluate("async () => (await import('./js/store.js')).idbGet('pcts')") == dict(radius=3, values={})
    page.evaluate("() => document.querySelector('#wipe').click()")
    with page.expect_navigation():
        page.evaluate("() => document.querySelector('#wipeYes').click()")
    expect(status).to_contain_text("Aucune trace.")
    assert page.evaluate("""async () => {
      const s = await import('./js/store.js');
      return localStorage.base === 'other-map' && localStorage.otherApp === 'keep' && sessionStorage.otherApp === 'keep'
        && !sessionStorage.dbx_state && !s.ls.get('tol') && !(await s.idbGet('fog'));
    }""")
    assert not errors, errors


def filtered_stats(page):
    page.context.route("https://**", lambda r: r.abort())
    polygon = [[[235000, 4885000, 100, 0, 0, 100, -100, 0, 0, -100]]]
    communes = [[code, code, code, 0, polygon] for code in ("75101", "75102", "94076")]
    manifest = dict(date="2026-01-01", ways=0, bytes=0, tiles={}, communes=dict(date="2026-01-01", n=3))
    page.context.route("**/data/manifest.json", lambda r: r.fulfill(json=manifest))
    page.context.route("**/data/communes.json.gz", lambda r: r.fulfill(body=gzip.compress(json.dumps(dict(c=communes)).encode())))
    page.add_init_script("""window.jobs = [];
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(m, ...args) {
        if (m.fn === 'stats') { jobs.push(m.arg.code); return; }
        if (m.cancel) { window.cancelled = m.cancel; return; }
        if (m.fn === 'touched') {
          queueMicrotask(() => this.onmessage({data:{id:m.id, ok:{75101:10,75102:10,94076:10}}}));
          return;
        }
        return send.call(this, m, ...args);
      }""")
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.set_default_timeout(6000)
    page.locator("#fileIn").set_input_files(snapshot())
    expect(page.locator("#dataStatus")).to_contain_text("test.fwss")
    page.evaluate("""async () => {
      const s = await import('./js/store.js');
      s.ls.set('conqDept', '94');
      await s.idbSet('pcts', {radius:2, values:{94076:{p:0.1, t:123, px:10, version:'old'}}});
    }""")
    page.reload()
    expect(page.locator("#dataStatus")).to_contain_text("test.fwss")
    page.locator('[data-tab=idf]').click()
    btn = page.locator("#conquestCalc")
    expect(btn).to_contain_text("Mettre à jour 1 commune")
    btn.evaluate("b => b.click()")
    expect(page.locator("#conquestProg")).to_contain_text("1/1")
    btn.evaluate("b => b.click()")
    expect(btn).to_contain_text("Mettre à jour")
    assert page.evaluate("window.cancelled && jobs") == ["94076"]



def journal_import(page):
    import math
    page.context.route("https://**", lambda r: r.abort())
    polygon = [[[235000, 4885000, 1000, 0, 0, 1000, -1000, 0, 0, -1000]]]
    communes = [["75101", "Paris 1er", "75001", 0, polygon]]
    manifest = dict(date="2026-01-01", ways=1, bytes=20, tileLat=1, tileLon=1, tiles={"2_48": 20},
                    communes=dict(date="2026-01-01", n=1))
    tile = {"h":["residential"], "n":[], "w":[[1,0,-1,0,[1,1],[235200,4885600,30,0]]]}
    page.context.route("**/data/manifest.json", lambda r: r.fulfill(json=manifest))
    page.context.route("**/data/communes.json.gz", lambda r: r.fulfill(body=gzip.compress(json.dumps(dict(c=communes)).encode())))
    page.context.route("**/data/t/2_48.json.gz", lambda r: r.fulfill(body=gzip.compress(json.dumps(tile).encode())))
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.set_default_timeout(8000)
    page.locator("#fileIn").set_input_files(snapshot())
    expect(page.locator("#dataStatus")).to_contain_text("test.fwss")
    x = int((2.352 + 180)/360 * 2**22)
    y = int((1 - math.asinh(math.tan(math.radians(48.856)))/math.pi) * 2**21)
    tile_id = (y // 8192)*512 + x // 8192
    suffix = ''.join('olhwjsktri'[int(i)] for i in str(tile_id))
    data = bytearray(32768 + 515)
    data[2*((y//64%128)*128 + x//64%128)] = 1
    data[32768:32768+512] = bytes([255])*512
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("Model/*/abcd"+suffix+"ee", zlib.compress(data))
    second = dict(name="new.fwss", mimeType="application/zip", buffer=buf.getvalue())
    page.locator("#fileIn").set_input_files(second)
    expect(page.locator("#journalDialog")).to_be_visible()
    expect(page.locator(".jourTown")).to_contain_text("Paris 1er")
    expect(page.locator(".jourGroup > .jourLine")).to_contain_text("→ 100 %")
    page.wait_for_function("async () => (await (await import('./js/store.js')).idbGet('journal'))?.[0]?.retry === false")
    page.locator("#journalClose").click()
    page.reload()
    page.locator('[data-tab="data"]').click()
    page.locator("#journalOpen").click()
    page.locator(".jourItem").first.click()
    expect(page.locator(".jourTown")).to_contain_text("→ 100 %")
    page.locator("#journalClose").click()
    page.locator("#fileIn").set_input_files(second)
    page.wait_for_function("() => !document.querySelector('#fileIn').disabled")
    expect(page.locator("#journalDialog")).not_to_be_visible()
    page.close()


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(Path(__file__).resolve().parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        for width in (390, 1280):
            check(browser.new_page(viewport=dict(width=width, height=850), service_workers="block"))
            print(f"OK ({width}px)")
        filtered_stats(browser.new_page(service_workers="block"))
        journal_import(browser.new_page(viewport=dict(width=390, height=850), service_workers="block"))
        browser.close()
        server.shutdown()

