"""Local map verification, interrupted downloads and service worker smoke test."""
import gzip
import hashlib
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright, expect


def check(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.context.route("https://**", lambda r: r.abort())
    bundle = {"t/39_1221.json.gz": {"w": [[1, 0, -1, 0, [1, 1], [235200, 4885600, 100, 0]]], "h": ["residential"], "n": []},
              "stations.json.gz": [["Gare", 2, 49, "RER"]],
              "communes.json.gz": {"c": [], "date": "2026-01-01"}}
    payload = {k: gzip.compress(json.dumps(v).encode()) for k, v in bundle.items()}
    manifest = {"date": "2026-01-01", "ways": 1, "stations": 1, "bytes": sum(map(len, payload.values())),
                "communes": {"date": "2026-01-01", "n": 0, "bytes": len(payload["communes.json.gz"])},
                "tiles": {"39_1221": len(payload["t/39_1221.json.gz"])}, "tileLat": .04, "tileLon": .06,
                "sha256": {k: hashlib.sha256(v).hexdigest() for k, v in payload.items()}}
    page.context.route("**/data/manifest.json", lambda r: r.fulfill(json=manifest))
    for k in payload:
        page.context.route("**/data/" + k, lambda r: r.fulfill(body=payload[r.request.url.split("/data/")[1]]))
    page.goto(base)
    page.set_default_timeout(6000)
    info = page.locator("#dataInfo")
    download = page.locator("#dlAll")
    download.click()
    expect(info).to_contain_text("vérifiées hors ligne")
    page.evaluate("""async () => {
      const s = await import('./js/store.js');
      const t = await s.idbGet('tile:39_1221');
      t.b[12] ^= 1;
      await s.idbSet('tile:39_1221', t);
      await s.idbDel('stations');
    }""")
    page.context.set_offline(True)
    page.locator("#checkMaps").click()
    expect(info).to_contain_text("invalides : 2")
    page.context.set_offline(False)
    page.context.route("**/data/stations.json.gz", lambda r: r.fulfill(status=503), times=1)
    download.click()
    expect(info).to_contain_text("incomplet")
    download.click()
    expect(info).to_contain_text("vérifiées hors ligne")
    requests = []
    page.on("request", lambda r: requests.append(r.url) if r.url.endswith("39_1221.json.gz") else None)
    assert page.evaluate("""async () => {
      const s = await import('./js/store.js'), d = await import('./js/data.js');
      const key = 'tile:39_1221', t = await s.idbGet(key), original = t.b[12];
      t.b[12] ^= 1;
      await s.idbSet(key, t);
      const box = [48.85, 2.35, 48.86, 2.36];
      const results = await Promise.all([d.getWays(box), d.getWays(box)]);
      return results.every(r => r[0]?.id === 1) && (await s.idbGet(key)).b[12] === original;
    }""")
    assert len(requests) == 1, requests
    assert not errors, errors


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(Path(__file__).resolve().parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        check(browser.new_page(viewport=dict(width=390, height=800), service_workers="block"))
        page = browser.new_page(viewport=dict(width=390, height=800))
        page.context.route("https://**", lambda r: r.abort())
        page.goto(base)
        page.evaluate("""() => new Promise((resolve, reject) => {
          if (navigator.serviceWorker.controller) return resolve(true);
          navigator.serviceWorker.addEventListener("controllerchange", () => resolve(true), { once: true });
          setTimeout(() => reject(Error("Service worker not active")), 10000);
        })""")
        page.context.set_offline(True)
        page.reload()
        expect(page.locator("#dataStatus")).to_contain_text("Aucune trace.")
        print("Maps repaired and offline reload OK")
        browser.close()
        server.shutdown()
