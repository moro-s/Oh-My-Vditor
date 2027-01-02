"""GT01. Purely disposable Windows experiment. No CLI paths, real identity or shared objects."""
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import winreg
from contextlib import contextmanager
from pathlib import Path

from server import serve

if sys.platform != "win32" or not __debug__ or sys.argv[1:] not in ([], ["compare"], ["matrix"], ["sha256"]):
    raise SystemExit("Run on Windows without -O. Optional group: compare, matrix or sha256.")
group = sys.argv[1:]
with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\GitForWindows") as k:
    install = Path(winreg.QueryValueEx(k, "InstallPath")[0])
git = install / ("ucrt64" if (install / "ucrt64").exists() else "mingw64") / "bin/git.exe"
ref = "refs/heads/notes"
sha = lambda b: hashlib.sha256(b).hexdigest()
frozen = json.loads(Path("tests/sync/expected.json").read_bytes())
seed = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", """
import assert from 'node:assert/strict';
import {F,variants,expected,frozen,N,K} from './tests/sync/fixtures.mjs';
const {performance,...data}=frozen();assert.deepEqual(expected(),data);
const encode=obj=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,v.toString("base64")]));
console.log(JSON.stringify({files:encode(F),change:encode({[N]:variants.N甲,[K]:variants.K甲}),N,K}));
"""]))
decode = lambda obj: {p: base64.b64decode(b) for p, b in obj.items()}
F, changes = decode(seed["files"]), decode(seed["change"])
assert {p: dict(bytes=len(b), sha256=sha(b)) for p, b in F.items()} == frozen["files"]
N, K = seed["N"], seed["K"]


def isolated(root):
    return dict(SystemRoot=os.environ["SystemRoot"], PATH=os.pathsep.join(
        str(d) for d in (git.parent, install / "usr/bin")),
        HOME=str(root), USERPROFILE=str(root), TEMP=str(root), TMP=str(root), LC_ALL="C",
        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1",
        GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="https", GIT_NO_REPLACE_OBJECTS="1",
        GIT_AUTHOR_NAME="Fixture", GIT_COMMITTER_NAME="Fixture",
        GIT_AUTHOR_EMAIL="fixture@example.invalid", GIT_COMMITTER_EMAIL="fixture@example.invalid")


@contextmanager
def lab(fmt, out):
    root = Path(tempfile.mkdtemp(prefix="omv-gt01-")).resolve()
    assert not any((p / ".git").exists() for p in [root, *root.parents])
    hooks = root / "guard"
    hooks.mkdir()
    # Private, fixed pre-push guard. Never read a hook from the caller's worktree.
    (hooks / "pre-push").write_bytes(b"""#!/bin/sh
read local_src new dest old || exit 1
test "$dest" = refs/heads/notes && test "$new" = "$OMV_NEW" && test "$old" = "$OMV_OLD" || exit 1
if read extra; then exit 1; fi
exit 0
""")
    env = isolated(root)
    R, R2, A, B, C = [root / n for n in ("R.git", "R2.git", "甲 空格", "B", "C")]
    for folder in (R, R2, A, B, C):
        folder.mkdir()
    sentinel = R2 / "outside.txt"
    sentinel.write_bytes(b"untouched")
    report = dict(run=root.name, format=fmt, gitBytes=git.stat().st_size,
                  gitSha256=sha(git.read_bytes()), snapshots=[], races=[])
    empty = root / "empty"
    empty.mkdir()

    known_configs = {}

    def run(where, *args, extra=None, fail=False, hook=False, stdin=None):
        assert where.resolve() in (root, A, B, C, R, R2)
        if where in known_configs and not approved(where, known_configs[where]):
            raise PermissionError("private repository configuration changed")
        p = subprocess.run([git, "-c", "core.autocrlf=false", "-c", "core.hooksPath=" +
                            (hooks if hook else empty).as_posix(), *args], input=stdin,
                           env={**env, **(extra or {})}, cwd=where, capture_output=True, timeout=40)
        if (p.returncode != 0) != fail:
            # Do not dump transport headers, paths or credentials.
            raise AssertionError((args[0], p.returncode, sha(p.stderr)))
        return p.stdout

    def text(where, *args, **options):
        return run(where, *args, **options).decode().strip()

    report["version"] = text(root, "--version")
    for path in (R, R2, A, B, C):
        run(path, "init", "--object-format="+fmt, "-b", "notes",
            *(["--bare"] if path in (R, R2) else []))
    known_configs.update({p: (p / ".git/config").read_bytes() for p in (A, B, C)})
    run(R, "config", "http.receivepack", "true")
    zero = "0" * (40 if fmt == "sha1" else 64)
    oid = lambda repo: text(repo, "rev-parse", "--verify", ref)
    for name, data in F.items():
        p = A / name
        p.parent.mkdir(exist_ok=True)
        p.write_bytes(data)
    run(A, "add", "--", *F)
    run(A, "commit", "-m", "initial")
    h0 = oid(A)
    assert len(h0) == len(zero)
    report["H0"] = h0
    with serve(root, install, git, env) as (srv, cert, secret, auth):
        # The fixture's synthetic header exists only in the child environment.
        transport = dict(GIT_CONFIG_COUNT="4", GIT_CONFIG_KEY_0="http.sslBackend",
                         GIT_CONFIG_VALUE_0="openssl", GIT_CONFIG_KEY_1="http.sslCAInfo",
                         GIT_CONFIG_VALUE_1=str(cert), GIT_CONFIG_KEY_2="http.extraHeader",
                         GIT_CONFIG_VALUE_2="Authorization: "+auth,
                         GIT_CONFIG_KEY_3="http.followRedirects", GIT_CONFIG_VALUE_3="false")

        def push(repo, old, fail=False):
            new = oid(repo)
            run(repo, "push", "--porcelain", srv.url, new+":"+ref,
                extra=dict(transport, OMV_NEW=new, OMV_OLD=old), fail=fail, hook=True)

        def fetch(repo):
            run(repo, "fetch", "--no-tags", srv.url, ref, extra=transport)
            run(repo, "merge", "--ff-only", "FETCH_HEAD")

        def snapshot(label, files, head):
            summary = {}
            for repo in (A, B, R):
                assert oid(repo) == head
                raw = run(repo, "ls-tree", "-rz", head)
                entries = {}
                for row in raw.rstrip(b"\0").split(b"\0"):
                    meta, name = row.split(b"\t", 1)
                    mode, kind, obj = meta.decode().split()
                    key = name.decode()
                    blob = run(repo, "cat-file", "blob", obj)
                    assert (mode, kind, len(obj), blob) == ("100644", "blob", len(zero), files[key])
                    if repo != R:
                        assert (repo / key).read_bytes() == blob
                    entries[key] = [mode, obj, len(blob), sha(blob)]
                assert entries.keys() == files.keys()
                if repo != R:
                    assert not run(repo, "status", "--porcelain")
                    assert not (repo / ".git/objects/info/alternates").exists()
                    assert text(repo, "write-tree") == text(R, "rev-parse", "HEAD^{tree}")
                summary[repo.name] = entries
            assert summary[A.name] == summary[B.name] == summary[R.name]
            report["snapshots"].append([label, head, summary[A.name]])

        push(A, zero)
        for repo in (B, C):
            fetch(repo)
            assert oid(repo) == h0
        snapshot("common", F, h0)
        (A / K).write_bytes(changes[K])
        run(A, "commit", "-m", "K", "--", K)
        h1 = oid(A)
        push(A, h0)
        fetch(B)
        current = {**F, K: changes[K]}
        snapshot("increment", current, h1)
        assert text(R, "rev-parse", "HEAD^") == h0
        assert text(C, "rev-parse", "HEAD") == h0
        report["H1"] = h1
        print("PASS GT01.2", fmt, h1, flush=True)
        yield SimpleNamespace(root=root, fmt=fmt, empty=empty, env=env, A=A, B=B, C=C, R=R, R2=R2,
                              report=report, h0=h0, h1=h1, zero=zero, run=run, text=text, oid=oid,
                              snapshot=snapshot, fetch=fetch, push=push, current=current, srv=srv,
                              cert=cert, secret=secret, transport=transport)
        assert sentinel.read_bytes() == b"untouched" and not run(R2, "show-ref", fail=True)
        assert srv.bad == 0
        assert all(c.split()[2] == ref for c in srv.commands)
        report.update(receive=srv.commands, forbidden=srv.forbidden, denied=srv.denied)
    dest = root / "result.json"
    dest.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    out.append(report)
    print("evidence", root.name, sha(dest.read_bytes()), flush=True)


def embedded(s):
    """Compare the embedded candidate in this process only, never use system config."""
    import pygit2 as g
    from pygit2.enums import ConfigLevel
    for level in (ConfigLevel.SYSTEM, ConfigLevel.GLOBAL, ConfigLevel.XDG, ConfigLevel.PROGRAMDATA):
        g.settings.search_path[level] = str(s.empty)
    record = s.report["embedded"] = dict(pygit2=g.__version__, libgit2=g.LIBGIT2_VERSION,
        dllBytes=(Path(g.__file__).parent / "git2.dll").stat().st_size)
    try:
        repo = g.Repository(str(s.B))
        commit = repo.head.peel(g.Commit)
        assert str(commit.id) == s.h1
        assert [str(x) for x in commit.parent_ids] == [s.h0]
        for path, data in s.current.items():
            assert repo[commit.tree[path].id].data == data
        tree = repo.TreeBuilder()
        tree.insert("中文 空格.md", repo.create_blob(F[N]), g.GIT_FILEMODE_BLOB)
        assert repo[repo[tree.write()]["中文 空格.md"].id].data == F[N]
        record["objects"] = "ok"
    except (g.GitError, ValueError) as err:
        if s.fmt != "sha256":
            raise
        record["objects"] = "unsupported:" + type(err).__name__
        return

    class Auth(g.RemoteCallbacks):
        def credentials(self, *args):
            record["credentialCallback"] = True
            return g.UserPass("demo", s.secret)

    remote = repo.remotes.create_anonymous(s.srv.url)
    try:
        g.settings.set_ssl_cert_locations(str(s.cert), None)
        refs = remote.list_heads(callbacks=Auth())
        assert any(row.name == ref and str(row.oid) == s.h1 for row in refs)
        record["https"] = "ok"
    except (g.GitError, NotImplementedError) as err:
        kind = next((k for k in ("certificate", "SSL", "TLS", "authentication", "redirect", "proxy")
                     if k.lower() in str(err).lower()), "other")
        record["https"] = type(err).__name__ + ":" + kind
    # Probe callback cancellation on a disposable local peer, independent of TLS support.
    class Stop(Exception):
        pass

    class Guard(g.RemoteCallbacks):
        def push_negotiation(self, updates):
            assert len(updates) == 1 and updates[0].dst_refname == ref
            record["negotiation"] = True
            raise Stop()

    remote = repo.remotes.create_anonymous(s.R2.as_uri())
    try:
        remote.push([ref+":"+ref], callbacks=Guard())
    except Stop:
        record["cancel"] = "callback"
    except (g.GitError, NotImplementedError) as err:
        record["cancel"] = type(err).__name__
    assert s.run(s.R2, "show-ref", fail=True) == b""
    print("GT01.1 embedded", record, flush=True)


def cancellation(s):
    # Cancel the actual, directly owned HTTPS helper while the server holds its reply.
    app = git.parent.parent / "libexec/git-core/git-remote-https.exe"
    s.srv.mode = "hold"
    child = subprocess.Popen([app, "fixture", s.srv.url], cwd=s.A,
                             env={**s.env, **s.transport}, stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        child.stdin.write(b"capabilities\nlist\n")
        child.stdin.flush()
        assert s.srv.started.wait(6) and child.poll() is None
        start = time.monotonic()
        child.terminate()
        child.wait(timeout=5)
        s.report["helperCancelMs"] = round(1000*(time.monotonic()-start))
    finally:
        s.srv.release.set()
        s.srv.mode = "write"
        if child.poll() is None:
            child.terminate()
        child.communicate(timeout=5)
    assert s.oid(s.R) == s.h1
    # No ambient credentials, no prompt. Re-read with the fixture's ephemeral identity.
    before = s.srv.denied
    s.run(s.A, "ls-remote", s.srv.url, ref,
          extra=dict(s.transport, GIT_CONFIG_VALUE_2=""), fail=True)
    assert s.srv.denied > before
    assert s.text(s.A, "ls-remote", s.srv.url, ref, extra=s.transport).split()[0] == s.h1
    print("PASS GT01.1 HTTPS 401, authenticated read, Git helper cancellation ms",
          s.report["helperCancelMs"], flush=True)


def isolation(s):
    # Only this private config and guard are used. Reject mutated repository metadata
    # before spawning Git. An inherited environment must not affect child processes.
    config = s.C / ".git/config"
    original = config.read_bytes()
    command = "echo ran > marker"
    hook = s.C / ".git/hooks/pre-push"
    hook.parent.mkdir(exist_ok=True)
    hook.write_bytes(b"#!/bin/sh\necho ran > marker\n")
    args = ["ls-remote", s.srv.url, ref]
    prev = os.environ.copy()
    try:
        os.environ.update(GIT_DIR=str(s.R2), GIT_WORK_TREE=str(s.R2),
                          GIT_EXTERNAL_DIFF=command, GIT_CONFIG_COUNT="1",
                          GIT_CONFIG_KEY_0="core.hooksPath", GIT_CONFIG_VALUE_0=str(hook.parent))
        assert isolated(s.root) == s.env
        for bad in ['[core]\n hooksPath = .git/hooks', '[filter "lab"]\n clean = '+command,
                    '[diff]\n external = '+command,
                    '[url "https://127.0.0.1:1/"]\n insteadOf = https://127.0.0.1:']:
            config.write_bytes(original+b"\n"+bad.encode())
            try:
                s.run(s.C, *args, extra=s.transport)
                raise AssertionError("changed config accepted")
            except PermissionError:
                pass
        config.write_bytes(original)
        assert approved(s.C, original)
        assert s.text(s.C, *args, extra=s.transport).split()[0] == s.h1
        assert s.run(s.C, "cat-file", "blob", "HEAD:"+N) == F[N]
        s.push(s.C, s.h0, fail=True)
        assert not any((x / "marker").exists() for x in [s.C, s.root, s.R2, s.C / ".git"])
        assert s.oid(s.R) == s.h1
    finally:
        os.environ.clear()
        os.environ.update(prev)
        config.write_bytes(original)
    print("PASS GT01.4 configuration and inherited environment", flush=True)


def approved(repo, frozen_config):
    # Fixture admits solely its own byte-for-byte known initialization.
    return (repo / ".git/config").read_bytes() == frozen_config


def races(s):
    run, R, A, C, srv = s.run, s.R, s.A, s.C, s.srv
    s.fetch(C)
    (C / N).write_bytes(changes[N])
    run(C, "commit", "-m", "C", "--", N)
    third = s.oid(C)
    # Import the independent commit into the server's object database only.
    pack = run(C, "pack-objects", "--stdout", "--revs", stdin=(third+"\n").encode())
    run(R, "index-pack", "--stdin", stdin=pack)
    (A / N).write_bytes(F[N]+b"\nlocal\n")
    run(A, "commit", "-m", "A", "--", N)
    candidate = s.oid(A)
    assert candidate != third

    def inject(kind):
        # Test controller only. R is a disposable bare repository, never a user remote.
        if kind in ("remove", "recreate", "same"):
            run(R, "update-ref", "-d", ref, s.h1)
            if kind != "remove":
                run(R, "update-ref", ref, s.h1 if kind == "same" else third, s.zero)
        else:
            run(R, "update-ref", ref, third if kind == "advance" else s.h0, s.h1)

    for phase in ("before", "during"):
        for kind, expected in [("advance", third), ("rewind", s.h0),
                               ("remove", s.zero), ("recreate", third)]:
            count = len(srv.commands)
            if phase == "before":
                inject(kind)
            else:
                srv.interleave = lambda: inject(kind)
            s.push(A, s.h1, fail=True)
            assert srv.interleave is None
            if phase == "during":
                assert srv.commands[count:] == [f"{s.h1} {candidate} {ref}"]
            else:
                assert len(srv.commands) == count
            if kind == "remove":
                run(R, "show-ref", "--verify", "--quiet", ref, fail=True)
            else:
                assert s.oid(R) == expected
            s.report["races"].append([phase, kind, expected])
            run(R, "update-ref", ref, s.h1, expected)
    inject("same")
    assert s.text(A, "ls-remote", srv.url, ref, extra=s.transport).split()[0] == s.h1
    s.report["sameHeadRecreation"] = "indistinguishable; no writes on uncontrolled endpoints"
    print("PASS GT01.5", len(s.report["races"]), "stale attempts; same-head ABA indistinguishable", flush=True)

    srv.mode = "readonly"
    s.push(A, s.h1, fail=True)
    assert srv.forbidden and s.oid(R) == s.h1
    srv.mode = "write"
    deny = R / "hooks/pre-receive"
    deny.parent.mkdir(exist_ok=True)
    deny.write_bytes(b"#!/bin/sh\nexit 1\n")
    try:
        count = len(srv.commands)
        s.push(A, s.h1, fail=True)
        assert s.oid(R) == s.h1 and len(srv.commands) == count+1
    finally:
        deny.unlink()
    srv.mode = "interrupt"
    s.push(A, s.h1, fail=True)
    assert 0 < srv.partial[0] < srv.partial[1] and s.oid(R) == s.h1
    srv.mode = "lost"
    s.push(A, s.h1, fail=True)
    assert srv.lost
    srv.mode = "write"
    count = len(srv.commands)
    assert s.text(A, "ls-remote", srv.url, ref, extra=s.transport).split()[0] == candidate
    assert s.oid(R) == candidate and s.text(R, "rev-parse", "HEAD^") == s.h1
    s.fetch(s.B)
    final = {**s.current, N: (A / N).read_bytes()}
    s.snapshot("recovered", final, candidate)
    for repo in (A, s.B):
        for _ in range(2):
            assert s.text(repo, "ls-remote", srv.url, ref, extra=s.transport).split()[0] == s.oid(repo)
            assert not run(repo, "status", "--porcelain")
    assert count == len(srv.commands)
    run(R, "fsck", "--full", "--no-dangling")
    s.report.update(partial=srv.partial, lost=srv.lost, empty=4)
    print("PASS GT01.6 read-only, rejected, interrupted, lost response and 4 empty comparisons", flush=True)


results = []
for fmt in ("sha256", "sha1"):
    if group and (fmt == "sha256") != (group == ["sha256"]):
        continue
    with lab(fmt, results) as case:
        if group != ["matrix"]:
            embedded(case)
        if fmt == "sha1":
            if group != ["matrix"]:
                cancellation(case)
                isolation(case)
            if group != ["compare"]:
                races(case)
    if "embedded" in results[-1]:
        print("comparison", fmt, results[-1]["embedded"], flush=True)
