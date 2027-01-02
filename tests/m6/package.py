"""Check only the archived #17 package, before extracting any executable."""
import hashlib
import json
import struct
import zipfile
from pathlib import Path
import sys

if not __debug__:
    raise SystemExit("Do not disable assertions")
base = json.loads(Path(__file__).with_name("baseline.json").read_bytes())
source = Path(".m0-test/accept-2bb25ab")
out = Path(sys.argv[1])
digest = lambda b: hashlib.sha256(b).hexdigest()
archive = source / "windows.zip"
meta = json.loads((source / "verified.json").read_bytes())
assert meta["run"] == base["run"] and meta["artifact"] == base["artifact"]
assert meta["sha"] == base["commit"] and meta["exe"] == base["exe"]
assert meta["digest"] == "sha256:" + base["zip"]
assert digest(archive.read_bytes()) == base["zip"]
assert meta["bytes"] == archive.stat().st_size
with zipfile.ZipFile(archive) as z:
    assert len(set(z.namelist())) == len(z.namelist())
    assert z.read("SOURCE.txt").decode("utf-8-sig").strip() == "https://github.com/moro-s/Oh-My-Vditor/tree/" + base["commit"]
    exe = z.read("oh-my-vditor.exe")
    assert z.read("SHA256SUMS.txt").decode().lower().strip() == base["exe"] + "  oh-my-vditor.exe"
    assert digest(exe) == base["exe"] and len(exe) == meta["exeSize"]
    offset, = struct.unpack_from("<I", exe, 60)
    assert exe[:2] == b"MZ" and exe[offset:offset+6] == b"PE\x00\x00\x64\x86"
    out.mkdir()
    for name in ("oh-my-vditor.exe", "SOURCE.txt", "SHA256SUMS.txt"):
        (out/name).write_bytes(z.read(name))
    (out/"windows.zip").write_bytes(archive.read_bytes())
    for file in out.iterdir():
        file.chmod(0o444)
old = Path(".m0-test/m1-cloud-d072ae1")
assert "candidate " + base["oldInstaller"]["commit"] in (old/"SOURCE.txt").read_text().splitlines()
assert digest((old/"candidate.exe").read_bytes()) == base["oldInstaller"]["sha256"]
