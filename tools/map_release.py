"""Validate the public map bundle, or recover the last published streets on a cold runner."""
import gzip
import hashlib
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen

PUBLIC = "https://tbrapor-arch.github.io/fog-explorer/data/"


def files(manifest):
    for key, size in manifest["tiles"].items():
        if not re.fullmatch(r"[0-9]+_[0-9]+", key):
            raise ValueError(f"Bad tile key {key}")
        yield f"t/{key}.json.gz", size
    yield "stations.json.gz", None
    if "communes" in manifest:
        yield "communes.json.gz", manifest["communes"]["bytes"]


def verify(root):
    path = root / "manifest.json"
    m = json.loads(path.read_bytes())
    if not m["tiles"] or not m["ways"] or not m["stations"]:
        raise ValueError("Empty region")
    hashes = {}
    total = 0
    for name, size in files(m):
        raw = (root / name).read_bytes()
        total += len(raw)
        digest = hashlib.sha256(raw).hexdigest()
        if size is not None and size != len(raw) or m.get("sha256", {}).get(name, digest) != digest:
            raise ValueError(f"Invalid bytes for {name}")
        doc = json.loads(gzip.decompress(raw))
        if name.startswith("t/") and not doc["w"]:
            raise ValueError(f"Empty tile {name}")
        if name == "stations.json.gz" and len(doc) != m["stations"]:
            raise ValueError("Station count changed")
        if name == "communes.json.gz" and len(doc["c"]) != m["communes"]["n"]:
            raise ValueError("Commune count changed")
        hashes[name] = digest
    if total != m["bytes"]:
        raise ValueError("Inconsistent region size")
    m["sha256"] = hashes
    path.write_text(json.dumps(m, separators=(",", ":")))
    print(f"Verified {len(hashes)} files for {m['date']}")


def recover(root, base=PUBLIC):
    """Only take street data. The build independently adds commune limits."""
    with urlopen(base + "manifest.json", timeout=30) as response:
        m = json.load(response)
    m["bytes"] -= m.pop("communes", {}).get("bytes", 0)
    (root / "t").mkdir(parents=True, exist_ok=True)

    def download(item):
        name, _ = item
        with urlopen(base + name, timeout=30) as response:
            (root / name).write_bytes(response.read())

    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(download, files(m)))
    (root / "manifest.json").write_text(json.dumps(m))
    verify(root)


if __name__ == "__main__":
    {"recover": recover, "verify": verify}[sys.argv[1]](Path(sys.argv[2]))
