#!/usr/bin/env python3
"""Visual theme picker custom widget for Cinnamon Desklet Settings."""

from pathlib import Path

try:
    import cairo
except ImportError:  # pragma: no cover - pure stdlib CI fallback
    cairo = None

try:
    import gi

    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkPixbuf", "2.0")
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gdk, GdkPixbuf, Gtk, Pango  # noqa: E402
except (ImportError, ValueError):  # pragma: no cover - pure stdlib CI fallback
    Gdk = GdkPixbuf = Gtk = Pango = None

if Gtk is not None:
    try:
        from JsonSettingsWidgets import SettingsWidget  # type: ignore
    except ImportError:  # pragma: no cover - standalone / unit test fallback
        class SettingsWidget(Gtk.Box):
            """Fallback SettingsWidget when running outside Cinnamon xlet-settings."""

            def __init__(self):
                super().__init__(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
else:  # pragma: no cover - pure stdlib CI fallback
    SettingsWidget = object


DESKLET_DIR = Path(__file__).resolve().parent
PREVIEWS_DIR = (DESKLET_DIR / "previews").resolve()

GALLERY_THEMES = (
    ("dark", "Midnight Slate", "Deep slate surface & clear color cues", "Classic"),
    ("light", "Daylight Clean", "Crisp porcelain panel & gentle depth", "Classic"),
    ("seamless_dark", "Seamless Black", "Borderless transparent overlay for dark desktops", "Minimalist"),
    ("seamless_light", "Seamless White", "Borderless transparent overlay for white desktops", "Minimalist"),
    ("mono", "Soft Monochrome", "Neutral silver ramp on obsidian charcoal", "Minimalist"),
    ("bw_minimal", "Pure B&W (Light)", "Strictly two colors with geometric encoding", "Minimalist"),
    ("bw_noir", "Pure B&W (Dark)", "Inverted pure black & chalk white grid", "Minimalist"),
    ("cartoon", "Toon Pop", "Comic ink outlines & hard offset shadows", "Expressive"),
    ("sketch", "Ink Sketch", "Notebook vellum & hand-hatched fountain ink", "Craft"),
    ("angular", "Cyber Chamfer", "Stealth dark HUD & 45° beveled geometry", "Geometric"),
    ("brutalist", "Brutalist Grid", "Raw concrete slabs & zero-radius ink blocks", "Geometric"),
    ("retro_arcade", "Retro Pixel", "8-bit CRT midnight & crisp beveled cartridges", "Expressive"),
    ("riso", "Riso Print", "Risograph paper, federal blue & halftone dots", "Craft"),
    ("clay", "Clay Pastel", "Soft tactile 3D tiles on airy cloud lavender", "Expressive"),
)

CATEGORY_FILTERS = ("All", "Minimalist", "Expressive", "Geometric", "Craft", "Classic")

_GALLERY_CSS = b"""
.lp-gallery-toolbar {
    margin-bottom: 4px;
}
.lp-gallery-filter {
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 11px;
    transition: none;
}
.lp-gallery-card {
    padding: 8px;
    border-radius: 10px;
    border: 2px solid alpha(@theme_fg_color, 0.14);
    background-color: alpha(@theme_bg_color, 0.55);
    transition: none;
}
.lp-gallery-card:hover {
    border-color: alpha(@theme_selected_bg_color, 0.65);
    transition: none;
}
.lp-gallery-card-active {
    border-color: @theme_selected_bg_color;
    background-color: alpha(@theme_selected_bg_color, 0.12);
    transition: none;
}
.lp-gallery-name {
    font-weight: 700;
    font-size: 12px;
}
.lp-gallery-badge {
    font-size: 10px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 6px;
    background-color: alpha(@theme_fg_color, 0.10);
}
.lp-gallery-badge-active {
    background-color: @theme_selected_bg_color;
    color: @theme_selected_fg_color;
}
.lp-gallery-tagline {
    font-size: 10.5px;
    opacity: 0.78;
}
"""

_CSS_INSTALLED = False


def _ensure_css():
    global _CSS_INSTALLED
    if _CSS_INSTALLED:
        return
    screen = Gdk.Screen.get_default()
    if screen is None:
        return
    provider = Gtk.CssProvider()
    provider.load_from_data(_GALLERY_CSS)
    Gtk.StyleContext.add_provider_for_screen(screen, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    _CSS_INSTALLED = True


def resolve_preview_path(theme_id: str) -> Path | None:
    """Return safe validated PNG preview path for theme_id inside PREVIEWS_DIR."""
    if not isinstance(theme_id, str) or not theme_id.replace("_", "").isalnum():
        return None
    candidate = PREVIEWS_DIR / f"{theme_id}.png"
    try:
        resolved = candidate.resolve(strict=True)
    except OSError:
        return None
    if candidate.is_symlink() or not resolved.is_relative_to(PREVIEWS_DIR) or not resolved.is_file():
        return None
    return resolved


if Gtk is not None:
    class _HiDpiPreview(Gtk.DrawingArea):
        """Draw a @2x theme preview PNG crisply inside 220x124 logical pixels."""

        def __init__(self, theme_id: str):
            super().__init__()
            self.set_size_request(220, 124)
            self.set_hexpand(False)
            self.set_vexpand(False)
            self._theme_id = theme_id
            self._pixbuf = None
            self._loaded = False
            self._surface = None
            self._surface_key = None
            self.connect("draw", self._on_draw)

        def _ensure_pixbuf(self):
            if self._loaded:
                return self._pixbuf
            self._loaded = True
            path = resolve_preview_path(self._theme_id)
            if path is not None:
                try:
                    self._pixbuf = GdkPixbuf.Pixbuf.new_from_file(str(path))
                except Exception:
                    self._pixbuf = None
            return self._pixbuf

        def _ensure_surface(self, w: int, h: int, scale_factor: int):
            key = (w, h, scale_factor)
            if self._surface is not None and self._surface_key == key:
                return self._surface
            pixbuf = self._ensure_pixbuf()
            if pixbuf is None or cairo is None:
                return None
            pw = max(1, pixbuf.get_width())
            ph = max(1, pixbuf.get_height())
            scale = min(w / pw, h / ph)
            dx = (w - pw * scale) / 2.0
            dy = (h - ph * scale) / 2.0
            surface = cairo.ImageSurface(cairo.Format.ARGB32, max(1, w * scale_factor), max(1, h * scale_factor))
            surface.set_device_scale(scale_factor, scale_factor)
            ctx = cairo.Context(surface)
            ctx.translate(dx, dy)
            ctx.scale(scale, scale)
            Gdk.cairo_set_source_pixbuf(ctx, pixbuf, 0.0, 0.0)
            ctx.paint()
            self._surface = surface
            self._surface_key = key
            return surface

        def _on_draw(self, widget, cr):
            alloc = widget.get_allocation()
            w = max(1, alloc.width)
            h = max(1, alloc.height)
            scale_factor = max(1, int(widget.get_scale_factor() or 1))
            surface = self._ensure_surface(w, h, scale_factor)
            if surface is not None:
                cr.set_source_surface(surface, 0.0, 0.0)
                cr.paint()
                return False
            pixbuf = self._ensure_pixbuf()
            if pixbuf is None:
                return False
            pw = max(1, pixbuf.get_width())
            ph = max(1, pixbuf.get_height())
            scale = min(w / pw, h / ph)
            dx = (w - pw * scale) / 2.0
            dy = (h - ph * scale) / 2.0
            cr.save()
            cr.translate(dx, dy)
            cr.scale(scale, scale)
            Gdk.cairo_set_source_pixbuf(cr, pixbuf, 0.0, 0.0)
            cr.paint()
            cr.restore()
            return False


    class ThemeGalleryWidget(SettingsWidget):
        """Custom Cinnamon Settings widget displaying illustrated cards for all visual themes."""

        def __init__(self, info, key, settings):
            SettingsWidget.__init__(self)
            _ensure_css()
            self.info = info
            self.key = key
            self.settings = settings
            self._selected = self._read_selected_theme()
            self._rendered_selected = None
            self._active_category = "All"
            self._cards = {}
            self._flow_child_categories = {}
            self._filter_buttons = {}

            self.set_orientation(Gtk.Orientation.VERTICAL)
            self.set_spacing(10)
            self.set_hexpand(True)

            header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            header.set_hexpand(True)
            title = Gtk.Label(label="Illustrated Theme Previews")
            title.set_halign(Gtk.Align.START)
            title.set_xalign(0.0)
            header.pack_start(title, True, True, 0)

            filters = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
            filters.get_style_context().add_class("lp-gallery-toolbar")
            for category in CATEGORY_FILTERS:
                btn = Gtk.ToggleButton(label=category)
                btn.get_style_context().add_class("lp-gallery-filter")
                btn.set_active(category == "All")
                btn.connect("toggled", self._on_filter_toggled, category)
                filters.pack_start(btn, False, False, 0)
                self._filter_buttons[category] = btn
            header.pack_end(filters, False, False, 0)
            self.pack_start(header, False, False, 0)

            self.flow = Gtk.FlowBox()
            self.flow.set_valign(Gtk.Align.START)
            self.flow.set_min_children_per_line(2)
            self.flow.set_max_children_per_line(3)
            self.flow.set_row_spacing(10)
            self.flow.set_column_spacing(10)
            self.flow.set_selection_mode(Gtk.SelectionMode.NONE)
            self.flow.set_homogeneous(True)
            self.flow.set_filter_func(self._filter_card)

            for tid, name, tagline, category in GALLERY_THEMES:
                btn = Gtk.Button()
                btn.set_relief(Gtk.ReliefStyle.NONE)
                btn.set_can_focus(True)
                btn.set_tooltip_text(f"{name} — {tagline}")
                btn.get_style_context().add_class("lp-gallery-card")
                btn.connect("clicked", self._on_card_clicked, tid)

                card_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
                card_box.pack_start(_HiDpiPreview(tid), False, False, 0)

                meta_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
                name_lbl = Gtk.Label(label=name)
                name_lbl.set_halign(Gtk.Align.START)
                name_lbl.set_xalign(0.0)
                name_lbl.get_style_context().add_class("lp-gallery-name")
                meta_row.pack_start(name_lbl, True, True, 0)

                badge_lbl = Gtk.Label(label=category)
                badge_lbl.set_halign(Gtk.Align.END)
                badge_lbl.get_style_context().add_class("lp-gallery-badge")
                meta_row.pack_end(badge_lbl, False, False, 0)
                card_box.pack_start(meta_row, False, False, 0)

                sub_lbl = Gtk.Label(label=tagline)
                sub_lbl.set_halign(Gtk.Align.START)
                sub_lbl.set_xalign(0.0)
                sub_lbl.set_ellipsize(Pango.EllipsizeMode.END)
                sub_lbl.get_style_context().add_class("lp-gallery-tagline")
                card_box.pack_start(sub_lbl, False, False, 0)

                btn.add(card_box)
                self.flow.add(btn)
                flow_child = btn.get_parent()
                self._cards[tid] = {
                    "button": btn,
                    "badge": badge_lbl,
                    "category": category,
                    "flow_child": flow_child,
                }
                if flow_child is not None:
                    self._flow_child_categories[flow_child] = category

            self.pack_start(self.flow, True, True, 0)
            self._sync_selection_ui()
            if hasattr(self.settings, "listen"):
                self.settings.listen("theme", self._on_setting_changed)
            self.show_all()

        def _read_selected_theme(self) -> str:
            try:
                val = self.settings.get_value("theme")
                if isinstance(val, str) and any(tid == val for tid, *_ in GALLERY_THEMES):
                    return val
            except Exception:
                pass
            return "dark"

        def _on_setting_changed(self, _key, value):
            if isinstance(value, str) and value in self._cards and value != self._selected:
                self._selected = value
                self._sync_selection_ui()

        def _on_card_clicked(self, _button, theme_id: str):
            if theme_id == self._selected:
                return
            self._selected = theme_id
            self._sync_selection_ui()
            if hasattr(self.settings, "set_value"):
                self.settings.set_value("theme", theme_id)

        def _on_filter_toggled(self, button, category: str):
            if not button.get_active():
                if self._active_category == category:
                    button.set_active(True)
                return
            if self._active_category == category:
                return
            self._active_category = category
            for cat, other in self._filter_buttons.items():
                if cat != category and other.get_active():
                    other.set_active(False)
            self.flow.invalidate_filter()

        def _filter_card(self, flow_child):
            if self._active_category == "All":
                return True
            cat = self._flow_child_categories.get(flow_child)
            if cat is not None:
                return cat == self._active_category
            return True

        def _set_card_active(self, tid: str, active: bool):
            info = self._cards.get(tid)
            if info is None:
                return
            btn_ctx = info["button"].get_style_context()
            badge_ctx = info["badge"].get_style_context()
            if active:
                btn_ctx.add_class("lp-gallery-card-active")
                badge_ctx.add_class("lp-gallery-badge-active")
                info["badge"].set_text("Active")
            else:
                btn_ctx.remove_class("lp-gallery-card-active")
                badge_ctx.remove_class("lp-gallery-badge-active")
                info["badge"].set_text(info["category"])

        def _sync_selection_ui(self):
            if self._rendered_selected == self._selected:
                return
            if self._rendered_selected is None:
                for tid in self._cards:
                    self._set_card_active(tid, tid == self._selected)
            else:
                self._set_card_active(self._rendered_selected, False)
                self._set_card_active(self._selected, True)
            self._rendered_selected = self._selected
