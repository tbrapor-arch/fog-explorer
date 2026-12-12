"""Simulate a cold runner with only the previous Pages publication available."""
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from map_release import recover, verify

with TemporaryDirectory() as tmp:
    public = Path(tmp) / "public"
    (public / "t").mkdir(parents=True)
    data = {"stations.json.gz": [["A", 2, 49, "RER"]], "t/39_1221.json.gz": {"w": [[1]], "h": [], "n": []},
            "communes.json.gz": {"c": [["A"]]}}
    sizes = {}
    for key, value in data.items():
        sizes[key] = (public / key).write_bytes(gzip.compress(json.dumps(value).encode()))
    manifest = dict(date="2026-01-01", ways=1, stations=1, tiles={"39_1221": sizes["t/39_1221.json.gz"]},
                    communes=dict(n=1, bytes=sizes["communes.json.gz"]), bytes=sum(sizes.values()))
    (public / "manifest.json").write_text(json.dumps(manifest))
    verify(public)
    restored = Path(tmp) / "restored"
    recover(restored, public.as_uri() + "/")
    doc = json.loads((restored / "manifest.json").read_text())
    assert doc["date"] == manifest["date"] and "communes" not in doc
    assert len(doc["sha256"]) == 2
    (restored / "stations.json.gz").write_bytes(b"bad")
    try:
        verify(restored)
    except ValueError:
        print("Damaged backup rejected")
    else:
        raise AssertionError("Corruption missed")
