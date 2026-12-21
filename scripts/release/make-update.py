"""Creates a signed update feed folder (Phase 7, D-77): update-manifest.json, update-manifest.json.sig, the installer.
Serve the folder with any static web server (a dev test uses 127.0.0.1). Signing uses bs-release-tool (CNG ECDSA P-256);
the private key must live OUTSIDE the repository.

  py -I make-update.py --installer <setup.exe> --version 0.1.1-dev --key <private key file> --out <dir>
        [--key-id dev-1] [--min-from 0.1.0-dev] [--valid-days 7] [--note "text" ...] [--channel dev]
        [--issued-at ISO] [--expires-at ISO]   (test only: forged dates)
"""
import argparse, datetime, hashlib, json, os, shutil, subprocess, sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ap = argparse.ArgumentParser()
ap.add_argument("--installer", required=True)
ap.add_argument("--version", required=True)
ap.add_argument("--key", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--key-id", default="dev-1")
ap.add_argument("--min-from", default="0.1.0-dev")
ap.add_argument("--valid-days", type=int, default=7)
ap.add_argument("--note", action="append", default=[])
ap.add_argument("--channel", default="")
ap.add_argument("--issued-at", default="")
ap.add_argument("--expires-at", default="")
ap.add_argument("--keyset", type=int, default=1)
ap.add_argument("--tool", default=None, help="default: <BS_EXE_DIR>/bs-release-tool.exe")
a = ap.parse_args()
sys.path.insert(0, os.path.join(REPO, "scripts"))
import devenv
a.tool = a.tool or devenv.require("BS_EXE_DIR") + "/bs-release-tool.exe"
prod = json.load(open(os.path.join(REPO, "apps/desktop/product.json"), encoding="utf-8"))
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
os.makedirs(a.out, exist_ok=True)
name = os.path.basename(a.installer)
shutil.copyfile(a.installer, os.path.join(a.out, name))
h = hashlib.sha256(open(a.installer, "rb").read()).hexdigest()
m = {"schema": 1, "productId": prod["id"], "channel": a.channel or prod["updateChannel"], "platform": "win-x64", "keysetVersion": a.keyset,
     "version": a.version, "issuedAt": a.issued_at or iso(now), "expiresAt": a.expires_at or iso(now + datetime.timedelta(days=a.valid_days)),
     "minUpdatableFrom": a.min_from, "notes": [{"text": t} for t in (a.note or ["Local test update (development signing key)."])],
     "file": {"name": name, "size": os.path.getsize(a.installer), "sha256": h}}
mp = os.path.join(a.out, "update-manifest.json")
open(mp, "w", encoding="utf-8", newline="\n").write(json.dumps(m, indent=1))
r = subprocess.run([a.tool, "sign", a.key, a.key_id, mp, mp + ".sig"])
sys.exit(r.returncode)
