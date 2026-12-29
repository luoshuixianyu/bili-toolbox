"""Assemble only the runtime files from a clean Windows build."""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
EXT = ROOT / "extension/.output/chrome-mv3"
OUTPUT = ROOT / "release-output"
# Reviewed public hub/config.json from v1.0.0. Review changes before updating.
CONFIG_SHA256 = "a23f6308422ba1c815a37f71d6d7693a35ec96685b85e16773dc2d5dc470b853"
SECRET = re.compile(
    rb"(?:sk-[A-Za-z0-9_.-]{20,}|gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,}"
    rb"|-----BEGIN [A-Z ]*PRIVATE KEY-----|[\"'](?:msKey|api[_-]?key|key|token)[\"']\s*:\s*[\"'][^\"'\r\n]{16,}[\"'])",
    re.I,
)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def verify_versions():
    version = read_json(ROOT / "extension/package.json")["version"]
    if not re.fullmatch(r"(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}", version, re.ASCII):
        raise ValueError("Expected a numeric x.y.z version")
    tag = os.environ.get("RELEASE_TAG")
    if tag and tag != "v" + version:
        raise ValueError("Release tag does not match package version")
    lock = read_json(ROOT / "extension/package-lock.json")
    versions = [
        lock["version"], lock["packages"][""]["version"],
        read_json(ROOT / "hub/package.json")["version"],
        read_json(EXT / "manifest.json")["version"],
    ]
    server = (ROOT / "hub/gateway/server.js").read_text(encoding="utf-8")
    if any(v != version for v in versions) or f"version: '{version}'" not in server:
        raise ValueError("Extension, lockfile, gateway and hub versions must agree")
    exe = subprocess.check_output([
        "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
        "(Get-Item -LiteralPath 'hub/BiliHubTray.exe').VersionInfo.FileVersion"
    ], cwd=ROOT, text=True).strip()
    if exe != version + ".0":
        raise ValueError("Tray file version mismatch")
    return version


def checked(path):
    if path.is_symlink() or ROOT not in path.resolve().parents:
        raise ValueError("Unexpected file link")
    data = path.read_bytes()
    if SECRET.search(data) or SECRET.search(data.replace(b"\x00", b"")):
        raise ValueError(f"Possible credential in {path.name}")
    return data


def files():
    for name in ("README.md", "LICENSE", "hub/BiliHubTray.exe", "hub/config.json",
                 "hub/package.json", "hub/samples/demo.json"):
        yield name, ROOT / name
    for folder in ("hub/gateway", "hub/src"):
        for path in (ROOT / folder).rglob("*"):
            if path.suffix in {".js", ".html"} and "cache" not in path.parts:
                yield path.relative_to(ROOT).as_posix(), path
    for path in EXT.rglob("*"):
        if path.is_file():
            name = path.relative_to(EXT).as_posix()
            if not re.fullmatch(r"(?:manifest\.json|(?:[\w-]+/)*[\w-]+\.(?:html|js|css|png|svg|ico))", name):
                raise ValueError(f"Unexpected extension file: {name}")
            yield "dist/chrome-mv3/" + name, path


def main():
    version = verify_versions()
    config = checked(ROOT / "hub/config.json").replace(b"\r\n", b"\n")
    if hashlib.sha256(config).hexdigest() != CONFIG_SHA256:
        raise ValueError("Unexpected gateway config. Review public defaults first.")
    OUTPUT.mkdir(exist_ok=False)
    package = OUTPUT / f"bili-toolbox-{version}-windows.zip"
    with ZipFile(package, "w", ZIP_DEFLATED) as archive:
        for name, path in files():
            archive.writestr(name, checked(path))
    with ZipFile(package) as archive:
        required = {"hub/gateway/server.js", "hub/src/ai/settings.html",
                    "hub/src/overlay/index.html", "dist/chrome-mv3/sidepanel.html",
                    "dist/chrome-mv3/background.js", "dist/chrome-mv3/manifest.json"}
        if archive.testzip() or not required.issubset(archive.namelist()):
            raise ValueError("Missing or corrupt runtime files")
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    (OUTPUT / (package.name + ".sha256")).write_bytes(f"{digest}  {package.name}\n".encode())
    notes = ROOT / "releases" / f"v{version}.md"
    if notes.exists():
        (OUTPUT / "release.md").write_bytes(checked(notes))
    print(f"Verified {package.name} ({digest})")


if __name__ == "__main__":
    main()
