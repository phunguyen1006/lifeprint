"""Tests for the visual theme system, illustrated Settings gallery, and preview assets."""

import importlib.util
import json
from pathlib import Path
import shutil
import struct
import subprocess
import unittest

try:
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk  # noqa: E402

    HAS_DISPLAY = bool(Gtk.init_check([])[0])
except Exception:
    Gtk = None
    HAS_DISPLAY = False

ROOT = Path(__file__).resolve().parent.parent
DESKLET = ROOT / "desklet" / "lifeprint@phu"
SCHEMA_PATH = DESKLET / "settings-schema.json"
GALLERY_PATH = DESKLET / "theme_gallery.py"
PREVIEWS_DIR = DESKLET / "previews"


def _load_gallery_module():
    spec = importlib.util.spec_from_file_location("lifeprint_theme_gallery", GALLERY_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class ThemeGalleryTests(unittest.TestCase):
    def test_schema_gallery_and_preview_assets_stay_in_sync(self):
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        options = schema["theme"]["options"]
        option_ids = list(options.values())

        gallery = _load_gallery_module()
        gallery_ids = [entry[0] for entry in gallery.GALLERY_THEMES]

        runner = shutil.which("node") or shutil.which("cjs")
        if runner:
            js_path = DESKLET / "themes.js"
            if Path(runner).name == "node":
                raw = subprocess.check_output(
                    [runner, "-e", f"const t=require({json.dumps(str(js_path))}); console.log(JSON.stringify({{order:t.THEME_ORDER, themes:t.THEMES}}));"],
                    text=True,
                )
            else:
                raw = subprocess.check_output(
                    [runner, "-c", f"imports.searchPath.unshift({json.dumps(str(DESKLET))}); const t=imports.themes; print(JSON.stringify({{order:t.THEME_ORDER, themes:t.THEMES}}));"],
                    text=True,
                )
            js_data = json.loads(raw)
            self.assertEqual(js_data["order"], gallery_ids)
            for tid, name, tagline, category in gallery.GALLERY_THEMES:
                self.assertEqual(js_data["themes"][tid]["name"], name)
                self.assertEqual(js_data["themes"][tid]["tagline"], tagline)
                self.assertEqual(js_data["themes"][tid]["category"], category)

        self.assertEqual(len(gallery_ids), 14)
        self.assertIn("seamless_dark", gallery_ids)
        self.assertIn("seamless_light", gallery_ids)
        self.assertEqual(option_ids, gallery_ids)
        self.assertEqual(schema["theme-gallery"]["type"], "custom")
        self.assertEqual(schema["theme-gallery"]["file"], "theme_gallery.py")
        self.assertEqual(schema["theme-gallery"]["widget"], "ThemeGalleryWidget")
        self.assertIn("theme-gallery", schema["layout"]["themes"]["keys"])
        self.assertIn("theme", schema["layout"]["themes"]["keys"])
        self.assertIn("themes", schema["layout"]["appearance"]["sections"])

        for tid, name, tagline, category in gallery.GALLERY_THEMES:
            self.assertEqual(options[name], tid)
            self.assertTrue(tagline)
            self.assertIn(category, gallery.CATEGORY_FILTERS[1:])
            preview = gallery.resolve_preview_path(tid)
            self.assertIsNotNone(preview, f"Missing preview for {tid}")
            raw = preview.read_bytes()
            self.assertTrue(raw.startswith(b"\x89PNG\r\n\x1a\n"), f"Invalid PNG header for {tid}")
            width, height = struct.unpack(">II", raw[16:24])
            self.assertEqual((width, height), (440, 248), f"Expected @2x dimensions for {tid}")

    def test_resolve_preview_path_rejects_traversal_and_unknown_ids(self):
        gallery = _load_gallery_module()
        self.assertIsNone(gallery.resolve_preview_path("../metadata"))
        self.assertIsNone(gallery.resolve_preview_path("nonexistent_theme"))
        self.assertIsNone(gallery.resolve_preview_path(""))
        self.assertEqual(gallery.resolve_preview_path("bw_minimal"), (PREVIEWS_DIR / "bw_minimal.png").resolve())

    @unittest.skipUnless(HAS_DISPLAY, "GTK display required to construct ThemeGalleryWidget")
    def test_widget_syncs_cards_with_settings_and_filters(self):
        gallery = _load_gallery_module()

        class FakeSettings:
            def __init__(self):
                self.values = {"theme": "bw_minimal"}
                self.listeners = {}

            def get_value(self, key):
                return self.values.get(key)

            def set_value(self, key, value):
                self.values[key] = value
                for cb in self.listeners.get(key, ()):
                    cb(key, value)

            def listen(self, key, callback):
                self.listeners.setdefault(key, []).append(callback)

        settings = FakeSettings()
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        widget = gallery.ThemeGalleryWidget(schema["theme-gallery"], "theme-gallery", settings)
        self.assertEqual(widget._selected, "bw_minimal")
        self.assertTrue(widget._cards["bw_minimal"]["button"].get_style_context().has_class("lp-gallery-card-active"))
        # Preview PNGs load lazily on draw, not synchronously during settings startup
        preview_widget = widget._cards["bw_minimal"]["button"].get_child().get_children()[0]
        self.assertFalse(preview_widget._loaded)
        self.assertIsNone(preview_widget._surface)

        widget._cards["brutalist"]["button"].clicked()
        self.assertEqual(settings.get_value("theme"), "brutalist")
        self.assertTrue(widget._cards["brutalist"]["button"].get_style_context().has_class("lp-gallery-card-active"))
        self.assertFalse(widget._cards["bw_minimal"]["button"].get_style_context().has_class("lp-gallery-card-active"))
        self.assertEqual(widget._cards["brutalist"]["badge"].get_text(), "Active")
        self.assertEqual(widget._cards["bw_minimal"]["badge"].get_text(), "Minimalist")

        # Clicking the already-active theme is a no-op
        calls_before = list(settings.values.items())
        widget._cards["brutalist"]["button"].clicked()
        self.assertEqual(list(settings.values.items()), calls_before)

        # Drawing caches a Cairo surface at target allocation and scale factor
        if gallery.cairo is not None:
            surface = preview_widget._ensure_surface(220, 124, 1)
            self.assertIsNotNone(surface)
            self.assertTrue(preview_widget._loaded)
            self.assertIs(preview_widget._ensure_surface(220, 124, 1), surface)

        widget._filter_buttons["Expressive"].set_active(True)
        self.assertFalse(widget._filter_card(widget._cards["bw_minimal"]["flow_child"]))
        self.assertTrue(widget._filter_card(widget._cards["cartoon"]["flow_child"]))
        widget.destroy()


if __name__ == "__main__":
    unittest.main()
