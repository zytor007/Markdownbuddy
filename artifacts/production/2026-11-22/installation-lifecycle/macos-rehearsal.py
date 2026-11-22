"""Run on macOS with Accessibility and window capture available to the terminal."""
import functools
import hashlib
import http.server
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[3]
ASSET = "MarkdownBuddy_0.1.0_aarch64-apple-darwin.tar.gz"
PACKAGE = "MarkdownBuddy_0.1.0_arm64-macos-local.tar.gz"
MARKER = "Reopened after installation"
BODY = "MarkdownBuddy 安装与回滚验收"
PUBLISHED = "https://github.com/zytor007/Markdownbuddy/releases/download/v0.1.0/"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, check=True, **kwargs)


def main(output):
    output.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="mb-lifecycle-") as temp:
        work = pathlib.Path(temp).resolve()
        profile = work / "test home"
        destination = work / "Test Applications"
        doc = profile / "Documents" / "生命周期.md"
        session = profile / "Library/Application Support/com.markdownbuddy.app/session.json"
        doc.parent.mkdir(parents=True)
        doc.write_bytes(("# " + MARKER + "\r\n\r\n" + BODY + "\r\n").encode("utf-8-sig"))
        initial_doc = sha(doc)
        bundle = destination / "MarkdownBuddy.app"
        executable = bundle / "Contents/MacOS/markdownbuddy-desktop"
        run("clang", "-fobjc-arc", "-framework", "AppKit", "-framework", "ApplicationServices",
            HERE / "macos-readback.m", "-o", work / "readback")

        mirror = work / "releases"
        mirror.mkdir()
        for label, manifest in [("61f8e39", "install/61f8e39-packages.json"),
                                ("e5c9e1f", "document-loading/packages.json")]:
            package = json.loads((HERE.parent / manifest).read_text())["packages"][PACKAGE]
            source = REPO / package["workspace_path"]
            assert sha(source) == package["sha256"], source
            folder = mirror / label
            folder.mkdir()
            (folder / ASSET).symlink_to(source)
            (folder / "SHA256SUMS").write_text(f'{package["sha256"]}  {ASSET}\n')

        fixture_bin = work / "bin"
        fixture_bin.mkdir()
        curl = fixture_bin / "curl"
        curl.write_text("#!/usr/bin/env python3\nimport os, sys\n"
                        f"prefix = {PUBLISHED!r}\n"
                        "args = sys.argv[1:]\n"
                        "assert args[-1].startswith(prefix)\n"
                        "args[-1] = os.environ['MB_TEST_MIRROR'] + args[-1][len(prefix):]\n"
                        "os.execv('/usr/bin/curl', ['curl', *args])\n")
        curl.chmod(0o755)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(
            http.server.SimpleHTTPRequestHandler, directory=str(mirror)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = {**os.environ, "HOME": str(profile), "CFFIXED_USER_HOME": str(profile),
               "MB_VERSION": "0.1.0", "MB_INSTALL_DIR": str(destination), "MB_SKIP_VERIFY": "0",
               "MB_PURGE": "0", "MB_REPO": "zytor007/Markdownbuddy",
               "PATH": f"{fixture_bin}:{os.environ['PATH']}"}
        report = {"platform": run("sw_vers", "-productVersion").stdout.strip(),
                  "arch": os.uname().machine, "version": "0.1.0", "markdown_sha256": initial_doc,
                  "installer_sha256": sha(REPO / "packaging/install.sh"),
                  "uninstaller_sha256": sha(REPO / "packaging/uninstall.sh"), "steps": []}
        personal_session = pathlib.Path.home() / "Library/Application Support/com.markdownbuddy.app/session.json"
        personal_before = sha(personal_session) if personal_session.is_file() else None

        def install(label, action, expected=0):
            before = sha(session) if session.exists() else None
            cfg = {**env, "MB_TEST_MIRROR": f"http://127.0.0.1:{server.server_port}/{label}/"}
            result = subprocess.run(["sh", REPO / "packaging/install.sh"], env=cfg,
                                    capture_output=True, text=True)
            (output / f"{action}.log").write_text(result.stderr.replace(str(work), "$FIXTURE"))
            assert result.returncode == expected, result.stderr
            assert "Checksum verified" in result.stderr
            assert sha(doc) == initial_doc and (sha(session) if session.exists() else None) == before
            assert not list(destination.glob(".markdownbuddy.*"))
            run("sh", REPO / "packaging/check-adhoc-signature.sh", bundle)
            report["steps"].append({"action": action, "build": label, "exit": result.returncode,
                                    "archive_sha256": sha(mirror / label / ASSET),
                                    "installed_executable_sha256": sha(executable),
                                    "session_before_and_after_sha256": before})
            return sha(executable)

        def launch(action):
            proc = subprocess.Popen([executable, doc], env=env, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL)
            try:
                last_ax_status = None
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline and proc.poll() is None:
                    result = subprocess.run([work / "readback", str(proc.pid), executable, BODY],
                                            capture_output=True, text=True)
                    last_ax_status = result.returncode
                    if last_ax_status == 0 and session.exists() and str(doc) in session.read_text():
                        break
                    time.sleep(0.15)
                else:
                    raise RuntimeError(f"{action}: process={proc.poll()}, AX={last_ax_status}, "
                                       f"session={session.exists()}, expected_doc={doc}, "
                                       f"session_body={session.read_text() if session.exists() else None}")
                run("screencapture", "-ox", "-l", result.stdout.strip(), output / f"{action}.png")
                assert sha(doc) == initial_doc
                report["steps"].append({"action": action, "visible_text": BODY, "pid": proc.pid,
                                        "screenshot": f"{action}.png", "markdown_sha256": sha(doc),
                                        "test_session_contains_document": True})
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=8)

        try:
            old = install("61f8e39", "install-old")
            launch("open-old")
            run("chflags", "uchg", bundle)
            try:
                assert install("e5c9e1f", "refused-update", 1) == old
            finally:
                run("chflags", "nouchg", bundle)
            launch("open-after-refusal")
            new = install("e5c9e1f", "install-new")
            assert new != old
            launch("open-new")
            assert install("61f8e39", "rollback") == old
            launch("open-rollback")
            before = sha(session)
            result = run("sh", REPO / "packaging/uninstall.sh", env=env)
            (output / "uninstall.log").write_text(result.stderr.replace(str(work), "$FIXTURE"))
            assert not bundle.exists() and sha(session) == before and sha(doc) == initial_doc
            report["steps"].append({"action": "uninstall", "bundle_removed": True,
                                    "session_before_and_after_sha256": before, "markdown_sha256": sha(doc)})
            assert (sha(personal_session) if personal_session.is_file() else None) == personal_before
            report["existing_profile_session_preserved"] = True
            (output / "macos.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]).resolve())
