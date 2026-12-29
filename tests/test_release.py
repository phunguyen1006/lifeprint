import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.script = self.root / "scripts/package-release.sh"
        self.output = self.root / "releases"
        self.output.mkdir()
        required = ("README.md", "LICENSE", "scripts/install.sh", "scripts/lifeprintctl", "lifeprint/__main__.py",
                    "desklet/lifeprint@phu/settings-schema.json", "desklet/lifeprint@phu/desklet.js",
                    "desklet/lifeprint@phu/themes.js", "desklet/lifeprint@phu/theme_gallery.py",
                    "desklet/lifeprint@phu/previews/bw_minimal.png")
        for name in required:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        self.metadata = self.root / "desklet/lifeprint@phu/metadata.json"
        self.metadata.write_text(json.dumps({"version": "1.0.0"}))
        self.script.write_bytes((Path(__file__).resolve().parents[1] / "scripts/package-release.sh").read_bytes())
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-qm", "Fixture")
        self.git("tag", "v1.0.0")

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.root, "-c", "user.email=test@example.invalid",
                                        "-c", "user.name=Test", "-c", "commit.gpgSign=false", *args])

    def package(self, tag, check=True):
        return subprocess.run([sys.executable, self.script, "--tag", tag], check=check, capture_output=True)

    def test_archives_match_tag_despite_staged_untracked_and_later_committed_files(self):
        (self.root / "README.md").write_text("Changed after the tag")
        (self.root / "lifelens").mkdir()
        (self.root / "lifelens/project.py").write_text("different project")
        (self.root / "desklet/lifeprint@phu/local.json").write_text("{}")
        (self.output / "unrelated.txt").write_text("keep")
        self.git("add", "README.md", "lifelens")
        self.git("commit", "-qm", "Later unrelated project")
        self.git("add", "desklet/lifeprint@phu/local.json")
        (self.root / "desklet/lifeprint@phu/notes.js").touch()
        self.package("v1.0.0")
        tar_path = self.output / "lifeprint-v1.0.0.tar.gz"
        zip_path = self.output / "lifeprint@phu-desklet-v1.0.0.zip"
        with tarfile.open(tar_path) as tar, zipfile.ZipFile(zip_path) as zf:
            self.assertEqual(tar.extractfile("lifeprint-1.0.0/README.md").read(), b"README.md")
            self.assertEqual(zf.read("lifeprint@phu/README.md"), b"README.md")
            for name in (*tar.getnames(), *zf.namelist()):
                self.assertFalse(any(part in name for part in ("lifelens", "local.json", "notes.js", "releases/")))
            expected = {f"lifeprint-1.0.0/{p}" for p in self.git("ls-tree", "-r", "--name-only", "v1.0.0")
                        .decode().splitlines() if not p.startswith("releases/")}
            self.assertEqual(set(tar.getnames()), expected)
        sums = self.output / "SHA256SUMS.txt"
        before = sums.read_bytes()
        for archive in (tar_path, zip_path):
            self.assertIn(hashlib.sha256(archive.read_bytes()).hexdigest().encode(), before)
        self.package("v1.0.0")
        self.assertEqual(sums.read_bytes(), before)
        self.assertEqual((self.output / "unrelated.txt").read_text(), "keep")
        self.git("tag", "v2.0.0")
        self.assertNotEqual(self.package("v2.0.0", check=False).returncode, 0)
        self.assertEqual(sums.read_bytes(), before)

    def test_selected_revision_must_supply_bridge_assets_even_if_present_in_checkout(self):
        from scripts.bridge_files import required_files
        repo = Path(__file__).resolve().parents[1]
        helper = "scripts/bridge_files.py"
        manifest = "lifeprint/bridge/manifest.json"
        for name in {helper, *required_files((repo / manifest).read_bytes())}:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((repo / name).read_bytes())
        self.git("add", ".")
        self.git("rm", "--cached", "lifeprint/bridge/capture.js")
        self.git("commit", "-qm", "Missing declared content script")
        result = subprocess.run([sys.executable, self.script], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"lifeprint/bridge/capture.js", result.stderr)
        self.assertFalse(list(self.output.iterdir()))
        self.git("add", "lifeprint/bridge/capture.js")
        self.git("commit", "-qm", "Complete extension")
        subprocess.run([sys.executable, self.script], capture_output=True, check=True)

    def test_committed_paths_outside_product_are_omitted_and_shipped_links_rejected(self):
        other = self.root / "lifelens/source.py"
        other.parent.mkdir()
        other.write_text("different project")
        self.git("add", "lifelens")
        self.git("commit", "-qm", "Other project")
        subprocess.run([sys.executable, self.script], check=True, capture_output=True)
        with tarfile.open(self.output / "lifeprint-v1.0.0.tar.gz") as tar:
            self.assertFalse(any("lifelens" in name for name in tar.getnames()))
        (self.root / "lifeprint/example.py").symlink_to(other)
        self.git("add", "lifeprint/example.py")
        self.git("commit", "-qm", "Unsupported link")
        self.assertNotEqual(subprocess.run([sys.executable, self.script], capture_output=True).returncode, 0)
