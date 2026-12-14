"""Explicit one-time install of the small US English Vosk model."""
import hashlib
import tempfile
import urllib.request
import zipfile
from pathlib import Path

NAME = "vosk-model-small-en-us-0.15"
DIGEST = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"
root = Path(__file__).resolve().parent / "models"

if __name__ == "__main__":
    root.mkdir(exist_ok=True)
    if (root / NAME).exists():
        raise SystemExit("Model directory exists. No files were changed.")
    with tempfile.TemporaryDirectory(dir=root) as work:
        archive = Path(work) / "model.zip"
        urllib.request.urlretrieve("https://alphacephei.com/vosk/models/" + NAME + ".zip", archive)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != DIGEST:
            raise SystemExit("Unexpected archive digest. Model was not installed.")
        with zipfile.ZipFile(archive) as z:
            z.extractall(work)
        (Path(work) / NAME).rename(root / NAME)
    print("Installed", root / NAME)
