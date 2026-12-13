"""Run with python tools/test_storage.py (Playwright and Chromium required)."""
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


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(Path(__file__).resolve().parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        for width in (390, 1280):
            check(browser.new_page(viewport=dict(width=width, height=850), service_workers="block"))
            print(f"OK ({width}px)")
        browser.close()
        server.shutdown()
