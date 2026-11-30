"""Pure Cairo + PangoCairo data visualization renderers for Lifeprint Statistics."""

import math

import cairo
import gi

gi.require_version("Pango", "1.0")
gi.require_version("PangoCairo", "1.0")
from gi.repository import Pango, PangoCairo  # noqa: E402

MONTH_SHORT = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
WEEKDAY_SHORT = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def hex_to_rgb(value, fallback=(0.51, 0.73, 0.62)):
    if not isinstance(value, str):
        return fallback
    s = value.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return fallback
    try:
        return tuple(int(s[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    except ValueError:
        return fallback


VALID_THEMES = (
    "dark",
    "light",
    "mono",
    "bw_minimal",
    "bw_noir",
    "cartoon",
    "sketch",
    "angular",
    "brutalist",
    "retro_arcade",
    "riso",
    "clay",
)

LIGHT_THEMES = frozenset({
    "light",
    "bw_minimal",
    "cartoon",
    "sketch",
    "brutalist",
    "riso",
    "clay",
})


def is_light_theme(theme_name="dark"):
    return str(theme_name or "dark") in LIGHT_THEMES


_THEME_CUSTOM = {
    "bw_minimal": ((1.0, 1.0, 1.0), (1.0, 1.0, 1.0), (0.039, 0.039, 0.039), (0.039, 0.039, 0.039), (0.039, 0.039, 0.039)),
    "bw_noir": ((0.039, 0.039, 0.039), (0.039, 0.039, 0.039), (0.980, 0.980, 0.980), (0.980, 0.980, 0.980), (0.980, 0.980, 0.980)),
    "cartoon": ((1.0, 0.988, 0.941), (1.0, 0.965, 0.839), (0.102, 0.086, 0.208), (0.102, 0.086, 0.208), (1.0, 0.353, 0.373)),
    "sketch": ((0.969, 0.945, 0.890), (0.937, 0.902, 0.824), (0.169, 0.149, 0.137), (0.137, 0.125, 0.118), (0.784, 0.353, 0.196)),
    "angular": ((0.039, 0.055, 0.082), (0.067, 0.094, 0.141), (0.149, 0.263, 0.369), (0.886, 0.945, 1.0), (0.133, 0.827, 0.933)),
    "brutalist": ((0.957, 0.945, 0.918), (1.0, 1.0, 1.0), (0.067, 0.067, 0.067), (0.067, 0.067, 0.067), (0.145, 0.388, 0.922)),
    "retro_arcade": ((0.031, 0.039, 0.086), (0.067, 0.082, 0.180), (0.224, 0.267, 0.502), (0.949, 0.961, 1.0), (0.290, 0.871, 0.502)),
    "riso": ((0.980, 0.961, 0.910), (0.953, 0.922, 0.855), (0.114, 0.208, 0.569), (0.114, 0.208, 0.569), (0.910, 0.247, 0.498)),
    "clay": ((0.933, 0.949, 0.976), (0.973, 0.980, 0.992), (0.816, 0.855, 0.925), (0.145, 0.192, 0.298), (0.424, 0.478, 0.949)),
}


def theme_palette(theme_name="dark"):
    name = str(theme_name or "dark")
    light = is_light_theme(name)
    if name in _THEME_CUSTOM:
        bg, card, bdr, ink, accent = _THEME_CUSTOM[name]
        muted = ink if name in ("bw_minimal", "bw_noir") else tuple(ink[i] * 0.6 + bg[i] * 0.4 for i in range(3))
        return {
            "light": light,
            "mono": name in ("mono", "bw_minimal", "bw_noir"),
            "bg": bg,
            "card": card,
            "card_hover": tuple(card[i] * 0.95 + bg[i] * 0.05 for i in range(3)),
            "border": (*bdr, 1.0),
            "track": (*bdr, 0.45),
            "grid": (*bdr, 0.45),
            "ink": ink,
            "muted": muted,
            "ghost": (*muted, 0.45),
            "base_cell": card,
            "accent": accent,
        }
    if light:
        return {
            "light": True,
            "mono": True,
            "bg": (1.0, 1.0, 1.0),
            "card": (1.0, 1.0, 1.0),
            "card_hover": (0.961, 0.961, 0.961),
            "border": (0.898, 0.898, 0.898, 1.0),
            "track": (0.941, 0.941, 0.941, 1.0),
            "grid": (0.941, 0.941, 0.941, 1.0),
            "ink": (0.067, 0.067, 0.067),
            "muted": (0.451, 0.451, 0.451),
            "ghost": (0.639, 0.639, 0.639, 0.45),
            "base_cell": (0.953, 0.953, 0.953),
            "accent": (0.090, 0.090, 0.090),
        }
    return {
        "light": False,
        "mono": True,
        "bg": (0.039, 0.039, 0.039),
        "card": (0.078, 0.078, 0.078),
        "card_hover": (0.110, 0.110, 0.110),
        "border": (0.149, 0.149, 0.149, 1.0),
        "track": (0.110, 0.110, 0.110, 1.0),
        "grid": (0.110, 0.110, 0.110, 1.0),
        "ink": (0.980, 0.980, 0.980),
        "muted": (0.639, 0.639, 0.639),
        "ghost": (0.451, 0.451, 0.451, 0.45),
        "base_cell": (0.090, 0.090, 0.090),
        "accent": (0.961, 0.961, 0.961),
    }


def _effective_rgb(hex_color, palette):
    if palette.get("light"):
        return (0.090, 0.090, 0.090)
    return (0.961, 0.961, 0.961)


def _fmt_compact(n):
    n = float(n)
    if abs(n) >= 1_000_000:
        return f"{n / 1_000_000:.1f}M"
    if abs(n) >= 10_000:
        return f"{n / 1_000:.0f}k"
    if abs(n) >= 1_000:
        return f"{n / 1_000:.1f}k"
    if n == int(n):
        return f"{int(n):,}"
    return f"{n:.1f}"


def _rounded_rect(cr, x, y, w, h, r):
    if w <= 0 or h <= 0:
        return
    r = max(0.0, min(r, w / 2.0, h / 2.0))
    if r < 0.4:
        cr.rectangle(x, y, w, h)
        return
    cr.new_sub_path()
    cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    cr.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
    cr.close_path()


def _rounded_top_bar(cr, x, y, w, h, r):
    if w <= 0 or h <= 0:
        return
    r = min(r, w / 2.0, h)
    if r < 0.5:
        cr.rectangle(x, y, w, h)
        return
    cr.new_sub_path()
    cr.move_to(x, y + h)
    cr.line_to(x, y + r)
    cr.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
    cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    cr.line_to(x + w, y + h)
    cr.close_path()


def _make_layout(cr, text, size=10.5, weight="normal"):
    layout = PangoCairo.create_layout(cr)
    desc = Pango.FontDescription()
    desc.set_family("Noto Sans, Sans")
    desc.set_size(int(round(size * Pango.SCALE)))
    if weight == "bold":
        desc.set_weight(Pango.Weight.BOLD)
    elif weight == "semibold":
        desc.set_weight(Pango.Weight.SEMIBOLD)
    elif weight == "medium":
        desc.set_weight(Pango.Weight.MEDIUM)
    layout.set_font_description(desc)
    layout.set_text(str(text), -1)
    return layout


def _measure_text(cr, text, size=10.5, weight="normal"):
    return _make_layout(cr, text, size=size, weight=weight).get_pixel_size()


def _draw_text(cr, text, x, y, size=10.5, color=(0.9, 0.9, 0.9), weight="normal", align="left", max_width=None, alpha=1.0):
    layout = _make_layout(cr, text, size=size, weight=weight)
    if max_width is not None and max_width > 0:
        layout.set_width(int(round(max_width * Pango.SCALE)))
        layout.set_ellipsize(Pango.EllipsizeMode.END)
        if align == "right":
            layout.set_alignment(Pango.Alignment.RIGHT)
        elif align == "center":
            layout.set_alignment(Pango.Alignment.CENTER)
        else:
            layout.set_alignment(Pango.Alignment.LEFT)
    pw, ph = layout.get_pixel_size()
    draw_x = x
    if max_width is None:
        if align == "right":
            draw_x = x - pw
        elif align == "center":
            draw_x = x - pw / 2.0
    cr.save()
    cr.set_source_rgba(color[0], color[1], color[2], alpha)
    cr.move_to(draw_x, y)
    PangoCairo.show_layout(cr, layout)
    cr.restore()
    return pw, ph


def _draw_empty(cr, w, h, msg, palette):
    _draw_text(cr, msg, w / 2.0, h / 2.0 - 9, size=10.5, color=palette["muted"], align="center")
    return []


def _point_in_rect(pt, rect):
    if not pt:
        return False
    px, py = pt
    rx, ry, rw, rh = rect
    return rx <= px <= rx + rw and ry <= py <= ry + rh


def paint_sync_icon(cr, width, height, angle_deg, color_rgb):
    """Draw a crisp circular refresh icon rotated around center by angle_deg."""
    cx, cy = width / 2.0, height / 2.0
    rad = max(4.5, min(width, height) * 0.34)
    cr.save()
    cr.translate(cx, cy)
    cr.rotate(math.radians(angle_deg))
    cr.set_source_rgb(*color_rgb)
    cr.set_line_width(max(1.5, min(width, height) * 0.11))
    cr.set_line_cap(cairo.LINE_CAP_ROUND)

    # Top-right arc + arrowhead
    cr.new_sub_path()
    cr.arc(0, 0, rad, -math.pi * 0.85, -math.pi * 0.12)
    cr.stroke()
    ax = rad * math.cos(-math.pi * 0.12)
    ay = rad * math.sin(-math.pi * 0.12)
    ah = rad * 0.42
    cr.move_to(ax - ah * 0.9, ay - ah * 0.35)
    cr.line_to(ax + ah * 0.05, ay + ah * 0.05)
    cr.line_to(ax + ah * 0.35, ay - ah * 0.85)
    cr.stroke()

    # Bottom-left arc + arrowhead
    cr.new_sub_path()
    cr.arc(0, 0, rad, math.pi * 0.15, math.pi * 0.88)
    cr.stroke()
    bx = rad * math.cos(math.pi * 0.88)
    by = rad * math.sin(math.pi * 0.88)
    cr.move_to(bx + ah * 0.9, by + ah * 0.35)
    cr.line_to(bx - ah * 0.05, by - ah * 0.05)
    cr.line_to(bx - ah * 0.35, by + ah * 0.85)
    cr.stroke()
    cr.restore()


def _draw_skill_icon(cr, kind, cx, cy, r, rgb):
    """Draw vector icon for Strategy, Knowledge, Reflection, Execution, Creation."""
    cr.save()
    cr.set_source_rgb(*rgb)
    cr.set_line_width(1.6)
    cr.set_line_cap(cairo.LINE_CAP_ROUND)
    cr.set_line_join(cairo.LINE_JOIN_ROUND)
    if kind == "strategy":
        # Stylized brain lobes
        cr.arc(cx - r * 0.28, cy - r * 0.12, r * 0.42, math.pi * 0.45, math.pi * 1.55)
        cr.stroke()
        cr.arc(cx + r * 0.28, cy - r * 0.12, r * 0.42, -math.pi * 0.55, math.pi * 0.55)
        cr.stroke()
        cr.move_to(cx, cy - r * 0.55)
        cr.line_to(cx, cy + r * 0.55)
        cr.move_to(cx - r * 0.35, cy + r * 0.22)
        cr.arc(cx - r * 0.18, cy + r * 0.26, r * 0.24, math.pi * 0.1, math.pi * 1.1)
        cr.move_to(cx + r * 0.35, cy + r * 0.22)
        cr.arc(cx + r * 0.18, cy + r * 0.26, r * 0.24, -math.pi * 0.1, math.pi * 0.9)
        cr.stroke()
    elif kind == "knowledge":
        # Open book
        cr.move_to(cx, cy - r * 0.35)
        cr.curve_to(cx - r * 0.35, cy - r * 0.58, cx - r * 0.75, cy - r * 0.42, cx - r * 0.82, cy - r * 0.28)
        cr.line_to(cx - r * 0.82, cy + r * 0.48)
        cr.curve_to(cx - r * 0.45, cy + r * 0.32, cx - r * 0.15, cy + r * 0.42, cx, cy + r * 0.56)
        cr.curve_to(cx + r * 0.15, cy + r * 0.42, cx + r * 0.45, cy + r * 0.32, cx + r * 0.82, cy + r * 0.48)
        cr.line_to(cx + r * 0.82, cy - r * 0.28)
        cr.curve_to(cx + r * 0.75, cy - r * 0.42, cx + r * 0.35, cy - r * 0.58, cx, cy - r * 0.35)
        cr.move_to(cx, cy - r * 0.35)
        cr.line_to(cx, cy + r * 0.56)
        cr.stroke()
    elif kind == "reflection":
        # Notepad + pen stroke
        _rounded_rect(cr, cx - r * 0.62, cy - r * 0.68, r * 1.12, r * 1.36, 2.2)
        cr.stroke()
        cr.move_to(cx - r * 0.32, cy - r * 0.25)
        cr.line_to(cx + r * 0.20, cy - r * 0.25)
        cr.move_to(cx - r * 0.32, cy + r * 0.08)
        cr.line_to(cx + r * 0.12, cy + r * 0.08)
        cr.move_to(cx + r * 0.25, cy + r * 0.48)
        cr.line_to(cx + r * 0.78, cy - r * 0.05)
        cr.stroke()
    elif kind == "execution":
        # Concentric target bullseye
        cr.arc(cx, cy, r * 0.72, 0, 2 * math.pi)
        cr.stroke()
        cr.new_sub_path()
        cr.arc(cx, cy, r * 0.42, 0, 2 * math.pi)
        cr.stroke()
        cr.new_sub_path()
        cr.arc(cx, cy, r * 0.16, 0, 2 * math.pi)
        cr.fill()
    else:
        # Code brackets </>
        cr.move_to(cx - r * 0.35, cy - r * 0.38)
        cr.line_to(cx - r * 0.75, cy)
        cr.line_to(cx - r * 0.35, cy + r * 0.38)
        cr.move_to(cx + r * 0.35, cy - r * 0.38)
        cr.line_to(cx + r * 0.75, cy)
        cr.line_to(cx + r * 0.35, cy + r * 0.38)
        cr.move_to(cx + r * 0.14, cy - r * 0.48)
        cr.line_to(cx - r * 0.14, cy + r * 0.48)
        cr.stroke()
    cr.restore()


def paint_character_attributes(cr, width, height, character_data, palette, hover_point=None):
    """Paint Character Attributes card with overall Character Level + 5 independent skill branches."""
    hitboxes = []
    pad_x = 18.0
    pad_y = 14.0
    overall = character_data.get("overall") or {}
    skills = character_data.get("skills") or []

    # Header: Title + subtitle on left; Overall Character Level badge on right
    badge_w = min(295.0, max(210.0, width * 0.35))
    badge_h = 44.0
    badge_x = width - pad_x - badge_w
    badge_y = pad_y - 2.0
    title_max_w = max(120.0, badge_x - pad_x - 14.0)
    _draw_text(cr, "Character Attributes", pad_x, pad_y, size=14.5, color=palette["ink"], weight="bold", max_width=title_max_w)
    _draw_text(
        cr,
        "5 independent skill branches · each with its own XP & level (Since 2023)",
        pad_x,
        pad_y + 24,
        size=9.5,
        color=palette["muted"],
        max_width=title_max_w,
    )
    char_rect = (badge_x, badge_y, badge_w, badge_h)
    char_hover = _point_in_rect(hover_point, char_rect)
    cr.save()
    _rounded_rect(cr, *char_rect, 10.0)
    if char_hover:
        cr.set_source_rgb(*palette["card_hover"])
    else:
        cr.set_source_rgba(*palette["track"])
    cr.fill_preserve()
    cr.set_source_rgba(*palette["border"])
    cr.set_line_width(1.0)
    cr.stroke()
    cr.restore()

    c_lvl = overall.get("level", 1)
    c_arch = overall.get("archetype", "New Adventurer")
    c_xp = overall.get("level_xp", 0)
    c_next = max(1, overall.get("next_xp", 300))
    c_prog = max(0.0, min(1.0, overall.get("progress", 0.0)))
    c_accent = palette["accent"]

    _draw_text(
        cr,
        f"Lv. {c_lvl}  ·  {c_arch}",
        badge_x + 12,
        badge_y + 6,
        size=10.5,
        color=palette["ink"],
        weight="bold",
        max_width=badge_w - 24,
    )
    _draw_text(
        cr,
        f"{overall.get('total_xp', 0):,} XP  (+{overall.get('year_xp', 0):,} yr)",
        badge_x + 12,
        badge_y + 25,
        size=8.5,
        color=palette["muted"],
    )
    bar_x = badge_x + badge_w - 102
    bar_y = badge_y + 29
    bar_w = 90.0
    cr.save()
    _rounded_rect(cr, bar_x, bar_y, bar_w, 6.0, 3.0)
    cr.set_source_rgba(*palette["track"])
    cr.fill()
    fill_w = max(6.0, bar_w * c_prog) if overall.get("total_xp", 0) > 0 and c_prog > 0 else 0.0
    if fill_w > 0:
        _rounded_rect(cr, bar_x, bar_y, fill_w, 6.0, 3.0)
        cr.set_source_rgb(*c_accent)
        cr.fill()
    cr.restore()

    hitboxes.append({
        "rect": char_rect,
        "tooltip": (
            f"Character Level {c_lvl} ({overall.get('rank', 'Novice')}) · {c_arch}\n"
            f"Level Progress: {c_xp:,} / {c_next:,} XP ({round(c_prog * 100)}%)\n"
            f"Total XP: {overall.get('total_xp', 0):,} (incl. +{overall.get('synergy_xp', 0):,} multi-habit synergy XP)\n"
            f"Earned in selected year: +{overall.get('year_xp', 0):,} XP"
        ),
    })

    # 5 Skill Branch Rows
    top_y = pad_y + 58.0
    avail_h = max(120.0, height - top_y - 10.0)
    row_h = avail_h / max(1, len(skills))

    for idx, skill in enumerate(skills):
        ry = top_y + idx * row_h
        row_rect = (pad_x - 8, ry + 1, width - (pad_x - 8) * 2, row_h - 4)
        hovered = _point_in_rect(hover_point, row_rect)
        if hovered:
            cr.save()
            _rounded_rect(cr, *row_rect, 9.0)
            cr.set_source_rgb(*palette["card_hover"])
            cr.fill()
            cr.restore()

        s_rgb = _effective_rgb(skill.get("color", "#748FFC"), palette)
        _draw_skill_icon(cr, skill.get("icon", "creation"), pad_x + 9, ry + row_h * 0.30, 9.5, s_rgb)

        name_w, _ = _draw_text(
            cr,
            skill.get("name", ""),
            pad_x + 26,
            ry + row_h * 0.10,
            size=12.0,
            color=palette["ink"],
            weight="bold",
        )
        # Compact Level pill next to skill name using exact Pango-measured widths
        lvl_txt = f"Lv. {skill.get('level', 1)} · {skill.get('rank', 'Novice')}"
        lvl_w, _ = _measure_text(cr, lvl_txt, size=8.8, weight="semibold")
        pill_x = pad_x + 26 + name_w + 10
        pill_y = ry + row_h * 0.11
        pill_w = lvl_w + 14
        cr.save()
        _rounded_rect(cr, pill_x, pill_y, pill_w, 19, 6.0)
        cr.set_source_rgba(s_rgb[0], s_rgb[1], s_rgb[2], 0.16)
        cr.fill()
        cr.restore()
        _draw_text(cr, lvl_txt, pill_x + 7, pill_y + 2, size=8.8, color=s_rgb, weight="semibold")

        right_label = f"{skill.get('level_xp', 0):,} / {skill.get('next_xp', 120):,} XP  ·  {skill.get('sources_label', '')}"
        _draw_text(
            cr,
            right_label,
            width - pad_x,
            ry + row_h * 0.14,
            size=9.5,
            color=palette["muted"],
            align="right",
        )

        # Full-width rounded pill bar matching reference screenshot
        bar_y = ry + row_h * 0.68
        bar_h = min(11.0, max(8.0, row_h * 0.19))
        bar_w = max(40.0, width - pad_x * 2)
        prog = max(0.0, min(1.0, skill.get("progress", 0.0)))
        cr.save()
        _rounded_rect(cr, pad_x, bar_y, bar_w, bar_h, bar_h / 2.0)
        cr.set_source_rgba(*palette["track"])
        cr.fill()
        if skill.get("total_xp", 0) > 0:
            fill_w = max(bar_h, bar_w * prog)
            _rounded_rect(cr, pad_x, bar_y, fill_w, bar_h, bar_h / 2.0)
            cr.set_source_rgb(*s_rgb)
            cr.fill()
        cr.restore()

        hitboxes.append({
            "rect": row_rect,
            "tooltip": (
                f"{skill.get('name')} ({skill.get('sources_label')})\n"
                f"Level {skill.get('level', 1)} · {skill.get('rank', 'Novice')}\n"
                f"Progress: {skill.get('level_xp', 0):,} / {skill.get('next_xp', 120):,} XP ({round(prog * 100)}%)\n"
                f"Total Skill XP: {skill.get('total_xp', 0):,} (+{skill.get('year_xp', 0):,} in selected year)\n"
                f"{skill.get('summary', '')}"
            ),
        })
    return hitboxes


def paint_radar_chart(cr, width, height, radar_items, palette, hover_point=None):
    """Paint 6-axis hexagonal Habit Balance Radar Chart."""
    if not radar_items:
        return _draw_empty(cr, width, height, "No habit balance data", palette)

    hitboxes = []
    n = len(radar_items)
    cx = width / 2.0
    cy = height / 2.0
    rad = max(34.0, min(width, height) * 0.30)

    # Rings at 25, 50, 75, 100%
    for frac in (0.25, 0.5, 0.75, 1.0):
        cr.save()
        for i in range(n):
            ang = -math.pi / 2 + 2 * math.pi * i / n
            px = cx + rad * frac * math.cos(ang)
            py = cy + rad * frac * math.sin(ang)
            if i == 0:
                cr.move_to(px, py)
            else:
                cr.line_to(px, py)
        cr.close_path()
        cr.set_source_rgba(*palette["grid"])
        cr.set_line_width(1.0)
        cr.stroke()
        cr.restore()

    # Spokes
    for i in range(n):
        ang = -math.pi / 2 + 2 * math.pi * i / n
        cr.save()
        cr.move_to(cx, cy)
        cr.line_to(cx + rad * math.cos(ang), cy + rad * math.sin(ang))
        cr.set_source_rgba(*palette["grid"])
        cr.set_line_width(1.0)
        cr.stroke()
        cr.restore()

    # Optional previous-year dashed polygon
    has_prev = any(item.get("prev_consistency_pct") is not None for item in radar_items)
    if has_prev:
        cr.save()
        for i, item in enumerate(radar_items):
            frac = max(0.04, min(1.0, (item.get("prev_consistency_pct") or 0.0) / 100.0))
            ang = -math.pi / 2 + 2 * math.pi * i / n
            px = cx + rad * frac * math.cos(ang)
            py = cy + rad * frac * math.sin(ang)
            if i == 0:
                cr.move_to(px, py)
            else:
                cr.line_to(px, py)
        cr.close_path()
        cr.set_dash([4.0, 4.0])
        cr.set_source_rgba(*palette["ghost"])
        cr.set_line_width(1.5)
        cr.stroke()
        cr.restore()

    # Current-year filled polygon
    accent = palette["accent"]
    pts = []
    for i, item in enumerate(radar_items):
        frac = max(0.05, min(1.0, item.get("consistency_pct", 0.0) / 100.0))
        ang = -math.pi / 2 + 2 * math.pi * i / n
        pts.append((cx + rad * frac * math.cos(ang), cy + rad * frac * math.sin(ang), ang))

    cr.save()
    for i, (px, py, _) in enumerate(pts):
        if i == 0:
            cr.move_to(px, py)
        else:
            cr.line_to(px, py)
    cr.close_path()
    cr.set_source_rgba(accent[0], accent[1], accent[2], 0.22)
    cr.fill_preserve()
    cr.set_source_rgba(accent[0], accent[1], accent[2], 0.92)
    cr.set_line_width(2.0)
    cr.stroke()
    cr.restore()

    # Vertex dots + Axis Labels
    for i, item in enumerate(radar_items):
        px, py, ang = pts[i]
        v_rgb = _effective_rgb(item.get("color", "#7BA7E1"), palette)
        lx = cx + (rad + 24.0) * math.cos(ang)
        ly = cy + (rad + 20.0) * math.sin(ang)
        if abs(math.cos(ang)) < 0.2:
            align = "center"
        elif math.cos(ang) > 0:
            align = "left"
        else:
            align = "right"
        label_y = ly - 15 if math.sin(ang) < -0.5 else ly - 4
        hit_rect = (min(px, lx) - 22, min(py, label_y) - 8, 92, 42)
        hovered = _point_in_rect(hover_point, hit_rect)

        cr.save()
        cr.arc(px, py, 5.5 if hovered else 4.0, 0, 2 * math.pi)
        cr.set_source_rgb(*v_rgb)
        cr.fill()
        cr.restore()

        lbl = item.get("label", "")
        if lbl == "Super Productivity":
            lbl = "Super Prod."
        _draw_text(cr, lbl, lx, label_y, size=9.5, color=palette["ink"], weight="semibold", align=align)
        _draw_text(
            cr,
            f"{item.get('consistency_pct', 0.0):.1f}%",
            lx,
            label_y + 13,
            size=8.5,
            color=palette["muted"],
            align=align,
        )
        prev_txt = (
            f"\nPrevious year: {item['prev_consistency_pct']:.1f}%"
            if item.get("prev_consistency_pct") is not None
            else ""
        )
        hitboxes.append({
            "rect": hit_rect,
            "tooltip": f"{item.get('label')}\nConsistency: {item.get('consistency_pct', 0.0):.1f}% of days{prev_txt}",
        })
    return hitboxes


def paint_monthly_chart(cr, width, height, monthly_data, accent_hex, unit, year, palette, hover_point=None):
    """Paint 12-month bar chart with optional YoY previous-year bars & active-days overlay line."""
    if not monthly_data:
        return _draw_empty(cr, width, height, "No monthly data", palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_l, pad_r, pad_t, pad_b = 46.0, 18.0, 18.0, 30.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(60.0, height - pad_t - pad_b)

    has_prev = year > 2023 and any(m.get("prev_total", 0) > 0 for m in monthly_data)
    max_val = max(
        [m.get("total", 0) for m in monthly_data]
        + ([m.get("prev_total", 0) for m in monthly_data] if has_prev else [])
        + [1]
    )

    # Horizontal gridlines
    for frac in (0.0, 0.25, 0.5, 0.75, 1.0):
        gy = pad_t + plot_h * (1.0 - frac)
        cr.save()
        cr.move_to(pad_l, gy)
        cr.line_to(pad_l + plot_w, gy)
        cr.set_source_rgba(*palette["grid"])
        cr.set_line_width(1.0)
        cr.stroke()
        cr.restore()
        _draw_text(cr, _fmt_compact(max_val * frac), pad_l - 6, gy - 7, size=8.5, color=palette["muted"], align="right")

    slot_w = plot_w / len(monthly_data)
    line_pts = []
    for i, item in enumerate(monthly_data):
        sx = pad_l + i * slot_w
        slot_rect = (sx, pad_t, slot_w, plot_h + pad_b)
        hovered = _point_in_rect(hover_point, slot_rect)
        if hovered:
            cr.save()
            _rounded_rect(cr, sx + 2, pad_t, slot_w - 4, plot_h, 6.0)
            cr.set_source_rgba(*palette["track"])
            cr.fill()
            cr.restore()

        val = item.get("total", 0)
        prev = item.get("prev_total", 0)
        if has_prev:
            bw = min(18.0, slot_w * 0.30)
            gap = 3.0
            px = sx + slot_w / 2.0 - bw - gap / 2.0
            cx = sx + slot_w / 2.0 + gap / 2.0
            ph = plot_h * (prev / max_val)
            ch = plot_h * (val / max_val)
            if ph > 0:
                cr.save()
                _rounded_top_bar(cr, px, pad_t + plot_h - ph, bw, ph, 3.0)
                cr.set_source_rgba(*palette["ghost"])
                cr.fill()
                cr.restore()
            if ch > 0:
                cr.save()
                _rounded_top_bar(cr, cx, pad_t + plot_h - ch, bw, ch, 3.0)
                cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 1.0 if hovered else 0.88)
                cr.fill()
                cr.restore()
        else:
            bw = min(28.0, slot_w * 0.54)
            cx = sx + (slot_w - bw) / 2.0
            ch = plot_h * (val / max_val)
            if ch > 0:
                cr.save()
                _rounded_top_bar(cr, cx, pad_t + plot_h - ch, bw, ch, 4.0)
                cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 1.0 if hovered else 0.86)
                cr.fill()
                cr.restore()

        act_days = item.get("active_days", 0)
        ly = pad_t + plot_h * (1.0 - min(1.0, act_days / 31.0))
        line_pts.append((sx + slot_w / 2.0, ly))
        _draw_text(cr, item.get("label", MONTH_SHORT[i]), sx + slot_w / 2.0, pad_t + plot_h + 7, size=8.8, color=palette["muted"], align="center")

        prev_line = f"\n{year - 1}: {prev:,} {unit}s" if has_prev else ""
        hitboxes.append({
            "rect": slot_rect,
            "tooltip": f"{item.get('label')} {year}\nTotal: {val:,} {unit}s\nActive days: {act_days}{prev_line}",
        })

    # Active-days overlay line
    if any(m.get("active_days", 0) > 0 for m in monthly_data):
        cr.save()
        for i, (lx, ly) in enumerate(line_pts):
            if i == 0:
                cr.move_to(lx, ly)
            else:
                cr.line_to(lx, ly)
        cr.set_source_rgba(palette["ink"][0], palette["ink"][1], palette["ink"][2], 0.55)
        cr.set_line_width(1.6)
        cr.stroke()
        for lx, ly in line_pts:
            cr.arc(lx, ly, 2.8, 0, 2 * math.pi)
            cr.set_source_rgb(*palette["ink"])
            cr.fill()
        cr.restore()

    return hitboxes


def paint_cumulative_chart(cr, width, height, trend_data, accent_hex, unit, year, palette, hover_point=None):
    """Paint day 1..365 cumulative curve with previous year dashed overlay & projection."""
    cum = trend_data.get("cumulative") or []
    if not cum:
        return _draw_empty(cr, width, height, "No cumulative data", palette)

    rgb = _effective_rgb(accent_hex, palette)
    prev_cum = trend_data.get("prev_cumulative") or []
    year_len = max(len(cum), trend_data.get("year_length", 365))
    projected = trend_data.get("projected_total", cum[-1])
    elapsed = len(cum)
    max_val = max([cum[-1], projected] + ([prev_cum[-1]] if prev_cum else []) + [1])

    pad_l, pad_r, pad_t, pad_b = 48.0, 20.0, 20.0, 30.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(60.0, height - pad_t - pad_b)

    for frac in (0.0, 0.25, 0.5, 0.75, 1.0):
        gy = pad_t + plot_h * (1.0 - frac)
        cr.save()
        cr.move_to(pad_l, gy)
        cr.line_to(pad_l + plot_w, gy)
        cr.set_source_rgba(*palette["grid"])
        cr.set_line_width(1.0)
        cr.stroke()
        cr.restore()
        _draw_text(cr, _fmt_compact(max_val * frac), pad_l - 6, gy - 7, size=8.5, color=palette["muted"], align="right")

    def xy_for(day_idx, val):
        x = pad_l + (day_idx / max(1, year_len - 1)) * plot_w
        y = pad_t + plot_h * (1.0 - val / max_val)
        return x, y

    # Month axis markers
    month_starts = (0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334)
    for idx, d0 in enumerate(month_starts):
        mx, _ = xy_for(d0, 0)
        _draw_text(cr, MONTH_SHORT[idx], mx + 2, pad_t + plot_h + 7, size=8.5, color=palette["muted"])

    # Previous year dashed curve
    if prev_cum:
        cr.save()
        for i, val in enumerate(prev_cum):
            px, py = xy_for(min(i, year_len - 1), val)
            if i == 0:
                cr.move_to(px, py)
            else:
                cr.line_to(px, py)
        cr.set_dash([5.0, 4.0])
        cr.set_source_rgba(*palette["ghost"])
        cr.set_line_width(1.6)
        cr.stroke()
        cr.restore()

    # Area + primary stroke
    cr.save()
    first_x, base_y = xy_for(0, 0)
    cr.move_to(first_x, base_y)
    for i, val in enumerate(cum):
        px, py = xy_for(i, val)
        cr.line_to(px, py)
    last_x, last_y = xy_for(elapsed - 1, cum[-1])
    cr.line_to(last_x, base_y)
    cr.close_path()
    cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 0.18)
    cr.fill()
    cr.restore()

    cr.save()
    for i, val in enumerate(cum):
        px, py = xy_for(i, val)
        if i == 0:
            cr.move_to(px, py)
        else:
            cr.line_to(px, py)
    cr.set_source_rgb(*rgb)
    cr.set_line_width(2.2)
    cr.stroke()
    cr.restore()

    # Year-end pace projection
    if elapsed < year_len and cum[-1] > 0:
        proj_x, proj_y = xy_for(year_len - 1, projected)
        cr.save()
        cr.move_to(last_x, last_y)
        cr.line_to(proj_x, proj_y)
        cr.set_dash([4.0, 4.0])
        cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 0.72)
        cr.set_line_width(1.6)
        cr.stroke()
        cr.restore()
        _draw_text(
            cr,
            f"Projected: {projected:,}",
            proj_x - 4,
            max(pad_t, proj_y - 16),
            size=8.8,
            color=rgb,
            weight="semibold",
            align="right",
        )

    # Interactive hover crosshair
    hitboxes = []
    plot_rect = (pad_l, pad_t, plot_w, plot_h)
    if _point_in_rect(hover_point, plot_rect):
        hx = max(pad_l, min(pad_l + plot_w, hover_point[0]))
        day_idx = min(elapsed - 1, max(0, int(round((hx - pad_l) / plot_w * (year_len - 1)))))
        cx, cy = xy_for(day_idx, cum[day_idx])
        cr.save()
        cr.move_to(cx, pad_t)
        cr.line_to(cx, pad_t + plot_h)
        cr.set_source_rgba(*palette["muted"], 0.45)
        cr.set_line_width(1.0)
        cr.stroke()
        cr.arc(cx, cy, 4.5, 0, 2 * math.pi)
        cr.set_source_rgb(*rgb)
        cr.fill()
        cr.restore()
        prev_txt = f"\n{year - 1} same day: {prev_cum[min(day_idx, len(prev_cum) - 1)]:,}" if prev_cum else ""
        hitboxes.append({
            "rect": plot_rect,
            "tooltip": f"Day {day_idx + 1} of {year}\nCumulative: {cum[day_idx]:,} {unit}s{prev_txt}",
        })
    else:
        hitboxes.append({
            "rect": plot_rect,
            "tooltip": f"{year} Total: {cum[-1]:,} {unit}s · Projected: {projected:,} {unit}s",
        })
    return hitboxes


def paint_intensity_bars(cr, width, height, source_rows, palette, hover_point=None):
    """Paint 4-level intensity distribution stacked bars across sources."""
    rows = [r for r in source_rows if r.get("active_days", 0) > 0]
    if not rows:
        return _draw_empty(cr, width, height, "No active days to classify intensity", palette)

    hitboxes = []
    pad_l, pad_r, pad_t = 128.0, 56.0, 10.0
    row_h = min(30.0, max(20.0, (height - pad_t - 6.0) / len(rows)))
    bar_w = max(60.0, width - pad_l - pad_r)
    base = palette["base_cell"]
    weights = (0.34, 0.55, 0.76, 1.0)

    for idx, row in enumerate(rows):
        ry = pad_t + idx * row_h
        lbl = row["label"]
        if lbl == "Super Productivity":
            lbl = "Super Prod."
        _draw_text(cr, lbl, 12.0, ry + 3, size=9.5, color=palette["ink"], weight="medium", max_width=pad_l - 18)

        counts = row.get("level_counts", [0, 0, 0, 0, 0])[1:5]
        total_act = max(1, sum(counts))
        rgb = _effective_rgb(row.get("color", "#7BA7E1"), palette)
        bx = pad_l
        bar_y = ry + 5
        bar_h = min(13.0, row_h * 0.48)
        for lvl_idx, c in enumerate(counts):
            if c <= 0:
                continue
            seg_w = bar_w * (c / total_act)
            k = weights[lvl_idx]
            seg_col = tuple(base[j] * (1.0 - k) + rgb[j] * k for j in range(3))
            seg_rect = (bx, bar_y, seg_w, bar_h)
            hovered = _point_in_rect(hover_point, seg_rect)
            cr.save()
            cr.rectangle(bx, bar_y, max(1.5, seg_w - 1.0), bar_h)
            cr.set_source_rgba(seg_col[0], seg_col[1], seg_col[2], 1.0 if hovered else 0.92)
            cr.fill()
            cr.restore()
            hitboxes.append({
                "rect": seg_rect,
                "tooltip": f"{row['label']} · Level {lvl_idx + 1}\n{c} days ({c / total_act * 100:.1f}% of active days)",
            })
            bx += seg_w
        _draw_text(
            cr,
            f"{row.get('high_intensity_pct', 0.0):.0f}%",
            width - 10,
            ry + 3,
            size=9.0,
            color=palette["muted"],
            align="right",
        )
    return hitboxes


def paint_weekday_chart(cr, width, height, weekday_data, accent_hex, unit, palette, hover_point=None):
    """Paint Mon..Sun rhythm bar chart with consistency % callouts."""
    if not weekday_data or not any(d.get("total", 0) > 0 for d in weekday_data):
        return _draw_empty(cr, width, height, "No weekday activity in this period", palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_l, pad_r, pad_t, pad_b = 42.0, 14.0, 24.0, 28.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(50.0, height - pad_t - pad_b)
    max_val = max(max(d.get("total", 0) for d in weekday_data), 1)
    best_wd = max(range(len(weekday_data)), key=lambda i: weekday_data[i].get("total", 0))

    slot_w = plot_w / 7.0
    for i, item in enumerate(weekday_data):
        sx = pad_l + i * slot_w
        bw = min(34.0, slot_w * 0.56)
        bx = sx + (slot_w - bw) / 2.0
        val = item.get("total", 0)
        bh = plot_h * (val / max_val)
        slot_rect = (sx, pad_t - 12, slot_w, plot_h + pad_b + 12)
        hovered = _point_in_rect(hover_point, slot_rect)

        if bh > 0:
            cr.save()
            _rounded_top_bar(cr, bx, pad_t + plot_h - bh, bw, bh, 4.0)
            alpha = 1.0 if (hovered or i == best_wd) else 0.72
            cr.set_source_rgba(rgb[0], rgb[1], rgb[2], alpha)
            cr.fill()
            cr.restore()

        _draw_text(
            cr,
            f"{item.get('consistency_pct', 0.0):.0f}%",
            sx + slot_w / 2.0,
            max(2.0, pad_t + plot_h - bh - 16),
            size=8.3,
            color=rgb if i == best_wd else palette["muted"],
            weight="semibold" if i == best_wd else "normal",
            align="center",
        )
        _draw_text(cr, item.get("label", WEEKDAY_SHORT[i]), sx + slot_w / 2.0, pad_t + plot_h + 7, size=9.2, color=palette["ink"], align="center")
        hitboxes.append({
            "rect": slot_rect,
            "tooltip": (
                f"{item.get('label')}s\n"
                f"Total: {val:,} {unit}s\n"
                f"Active: {item.get('active_days', 0)}/{item.get('elapsed', 0)} ({item.get('consistency_pct', 0.0):.1f}%)\n"
                f"Avg when active: {item.get('average_active', 0.0):.1f} {unit}s"
            ),
        })
    return hitboxes


def paint_hourly_chart(cr, width, height, hourly_counts, accent_hex, palette, hover_point=None):
    """Paint 24-hour circadian distribution histogram."""
    if not hourly_counts or not any(hourly_counts):
        return _draw_empty(cr, width, height, "No timestamped events in this period", palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_l, pad_r, pad_t, pad_b = 38.0, 12.0, 16.0, 26.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(50.0, height - pad_t - pad_b)
    max_val = max(max(hourly_counts), 1)
    peak_h = max(range(24), key=lambda h: hourly_counts[h])

    slot_w = plot_w / 24.0
    for h, val in enumerate(hourly_counts):
        sx = pad_l + h * slot_w
        bw = max(3.0, slot_w * 0.70)
        bx = sx + (slot_w - bw) / 2.0
        bh = plot_h * (val / max_val)
        rect = (sx, pad_t, slot_w, plot_h + pad_b)
        hovered = _point_in_rect(hover_point, rect)
        if bh > 0:
            cr.save()
            _rounded_top_bar(cr, bx, pad_t + plot_h - bh, bw, bh, 2.5)
            alpha = 1.0 if (hovered or h == peak_h) else 0.72
            cr.set_source_rgba(rgb[0], rgb[1], rgb[2], alpha)
            cr.fill()
            cr.restore()
        if h in (0, 6, 12, 18, 23):
            _draw_text(cr, f"{h:02d}h", sx + slot_w / 2.0, pad_t + plot_h + 6, size=8.5, color=palette["muted"], align="center")
        hitboxes.append({
            "rect": rect,
            "tooltip": f"{h:02d}:00 – {h:02d}:59\n{val:,} recorded actions",
        })
    _draw_text(cr, _fmt_compact(max_val), pad_l - 5, pad_t - 2, size=8.3, color=palette["muted"], align="right")
    return hitboxes


def paint_punchcard(cr, width, height, matrix_7x24, accent_hex, palette, hover_point=None):
    """Paint 7x24 weekday-by-hour activity punchcard."""
    flat_max = max((v for row in (matrix_7x24 or []) for v in row), default=0)
    if flat_max <= 0:
        return _draw_empty(cr, width, height, "No timestamped events for punchcard", palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_l, pad_r, pad_t, pad_b = 38.0, 12.0, 18.0, 14.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(60.0, height - pad_t - pad_b)
    cell_w = plot_w / 24.0
    cell_h = plot_h / 7.0
    max_rad = min(cell_w, cell_h) * 0.43

    for h in range(0, 24, 3):
        _draw_text(cr, f"{h:02d}", pad_l + (h + 0.5) * cell_w, 2.0, size=8.0, color=palette["muted"], align="center")

    for wd in range(7):
        cy = pad_t + (wd + 0.5) * cell_h
        _draw_text(cr, WEEKDAY_SHORT[wd], pad_l - 6, cy - 7, size=8.5, color=palette["muted"], align="right")
        for h in range(24):
            cx = pad_l + (h + 0.5) * cell_w
            val = matrix_7x24[wd][h]
            rect = (pad_l + h * cell_w, pad_t + wd * cell_h, cell_w, cell_h)
            hovered = _point_in_rect(hover_point, rect)
            if val > 0:
                ratio = math.sqrt(val / flat_max)
                r = max(2.2, max_rad * ratio)
                cr.save()
                cr.arc(cx, cy, r + (1.2 if hovered else 0.0), 0, 2 * math.pi)
                cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 0.35 + 0.65 * ratio)
                cr.fill()
                cr.restore()
            else:
                cr.save()
                cr.arc(cx, cy, 1.5, 0, 2 * math.pi)
                cr.set_source_rgba(*palette["track"])
                cr.fill()
                cr.restore()
            hitboxes.append({
                "rect": rect,
                "tooltip": f"{WEEKDAY_SHORT[wd]} · {h:02d}:00–{h:02d}:59\n{val:,} recorded actions",
            })
    return hitboxes


def paint_cooccurrence_matrix(cr, width, height, labels, matrix, palette, hover_point=None):
    """Paint 6x6 cross-habit conditional co-occurrence heatmap P(col | row)."""
    if not labels or not matrix:
        return _draw_empty(cr, width, height, "No co-occurrence data", palette)

    hitboxes = []
    n = len(labels)
    short = [lbl if lbl != "Super Productivity" else "Super P." for lbl in labels]
    pad_l, pad_t, pad_r, pad_b = 78.0, 26.0, 10.0, 10.0
    grid_w = max(80.0, width - pad_l - pad_r)
    grid_h = max(80.0, height - pad_t - pad_b)
    cw = grid_w / n
    ch = grid_h / n
    accent = palette["accent"]
    base = palette["base_cell"]

    for c_idx, name in enumerate(short):
        _draw_text(cr, name, pad_l + (c_idx + 0.5) * cw, 4.0, size=8.5, color=palette["muted"], align="center")

    for r_idx, r_name in enumerate(short):
        ry = pad_t + r_idx * ch
        _draw_text(cr, r_name, pad_l - 6, ry + ch / 2.0 - 7, size=8.8, color=palette["ink"], align="right")
        for c_idx in range(n):
            cx = pad_l + c_idx * cw
            cell = matrix[r_idx][c_idx]
            pct = cell.get("pct", 0.0)
            shared = cell.get("shared", 0)
            rect = (cx + 2, ry + 2, cw - 4, ch - 4)
            hovered = _point_in_rect(hover_point, rect)
            k = (pct / 100.0) * (0.35 if r_idx == c_idx else 0.95)
            col = tuple(base[j] * (1.0 - k) + accent[j] * k for j in range(3))

            cr.save()
            _rounded_rect(cr, *rect, 5.0)
            cr.set_source_rgb(*col)
            cr.fill_preserve()
            if hovered:
                cr.set_source_rgb(*palette["ink"])
                cr.set_line_width(1.4)
                cr.stroke()
            else:
                cr.new_path()
            cr.restore()

            lum = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2]
            txt_col = (0.08, 0.10, 0.14) if lum > 0.52 else (0.94, 0.96, 0.98)
            _draw_text(
                cr,
                f"{pct:.0f}%",
                cx + cw / 2.0,
                ry + ch / 2.0 - 7,
                size=8.8,
                color=txt_col,
                weight="semibold" if r_idx != c_idx and pct >= 50 else "normal",
                align="center",
                alpha=0.65 if r_idx == c_idx else 0.95,
            )
            tip = (
                f"{labels[r_idx]}: {shared} active days"
                if r_idx == c_idx
                else f"When {labels[r_idx]} is active:\n{labels[c_idx]} is also active {pct:.1f}% of days ({shared} shared days)"
            )
            hitboxes.append({"rect": rect, "tooltip": tip})
    return hitboxes


def paint_donut_chart(cr, width, height, segments, center_big, center_sub, palette, hover_point=None):
    """Paint donut chart on left + vertical legend on right."""
    segs = [s for s in (segments or []) if s.get("count", 0) > 0]
    if not segs:
        return _draw_empty(cr, width, height, "No breakdown available", palette)

    hitboxes = []
    total = sum(s["count"] for s in segs)
    ring_area_w = min(width * 0.48, height * 1.1)
    cx = max(56.0, ring_area_w / 2.0 + 8.0)
    cy = height / 2.0
    outer_r = max(32.0, min(ring_area_w, height) * 0.40)
    inner_r = outer_r * 0.60

    default_colors = ("#4CC3A1", "#748FFC", "#E0B85A", "#EE8E9B", "#B24BF3", "#7BA7E1")
    angle = -math.pi / 2.0
    for idx, seg in enumerate(segs):
        frac = seg["count"] / total
        sweep = frac * 2 * math.pi
        rgb = _effective_rgb(seg.get("color") or default_colors[idx % len(default_colors)], palette)
        mid = angle + sweep / 2.0
        leg_x = cx + outer_r + 22.0
        leg_y = max(12.0, cy - len(segs) * 11.5) + idx * 23.0
        leg_rect = (leg_x - 4, leg_y - 2, max(60.0, width - leg_x - 8), 20.0)
        hovered = _point_in_rect(hover_point, leg_rect)

        cr.save()
        cr.new_sub_path()
        cr.arc(cx, cy, outer_r + (3.0 if hovered else 0.0), angle + 0.02, angle + max(0.03, sweep - 0.02))
        cr.arc_negative(cx, cy, inner_r, angle + max(0.03, sweep - 0.02), angle + 0.02)
        cr.close_path()
        cr.set_source_rgb(*rgb)
        cr.fill()
        cr.restore()

        # Legend row
        cr.save()
        cr.arc(leg_x + 5, leg_y + 8, 4.2, 0, 2 * math.pi)
        cr.set_source_rgb(*rgb)
        cr.fill()
        cr.restore()
        _draw_text(cr, seg["name"], leg_x + 15, leg_y + 1, size=9.5, color=palette["ink"], weight="medium", max_width=max(40.0, width - leg_x - 85))
        _draw_text(cr, f"{frac * 100:.0f}%", width - 10, leg_y + 1, size=9.2, color=palette["muted"], align="right")

        hitboxes.append({
            "rect": leg_rect,
            "tooltip": f"{seg['name']}: {seg['count']:,} ({frac * 100:.1f}%)",
        })
        # Also approximate slice hover around slice midpoint
        sx = cx + ((outer_r + inner_r) / 2.0) * math.cos(mid)
        sy = cy + ((outer_r + inner_r) / 2.0) * math.sin(mid)
        hitboxes.append({
            "rect": (sx - 16, sy - 16, 32, 32),
            "tooltip": f"{seg['name']}: {seg['count']:,} ({frac * 100:.1f}%)",
        })
        angle += sweep

    _draw_text(cr, center_big, cx, cy - 13, size=13.0, color=palette["ink"], weight="bold", align="center")
    _draw_text(cr, center_sub, cx, cy + 5, size=8.3, color=palette["muted"], align="center")
    return hitboxes


def paint_horizontal_bars(cr, width, height, items, accent_hex, palette, value_suffix="", empty_msg="No records in this period", hover_point=None):
    """Paint horizontal ranking bars for top books, repos, decks, or word tiers."""
    rows = [it for it in (items or []) if it.get("value", 0) > 0]
    if not rows:
        return _draw_empty(cr, width, height, empty_msg, palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_x = 12.0
    pad_t = 6.0
    row_h = min(34.0, max(24.0, (height - pad_t - 4.0) / len(rows)))
    max_val = max(r["value"] for r in rows)

    for idx, it in enumerate(rows):
        ry = pad_t + idx * row_h
        rect = (pad_x - 4, ry, width - (pad_x - 4) * 2, row_h - 2)
        hovered = _point_in_rect(hover_point, rect)
        if hovered:
            cr.save()
            _rounded_rect(cr, *rect, 6.0)
            cr.set_source_rgb(*palette["card_hover"])
            cr.fill()
            cr.restore()

        val_text = f"{it['value']:,}{value_suffix}"
        _draw_text(cr, it["label"], pad_x + 2, ry + 2, size=9.4, color=palette["ink"], weight="medium", max_width=max(60.0, width - pad_x * 2 - 78))
        _draw_text(cr, val_text, width - pad_x - 2, ry + 2, size=9.2, color=palette["muted"], align="right")

        bar_y = ry + min(19.0, row_h * 0.56)
        bar_h = 6.5
        bar_w = max(40.0, width - pad_x * 2)
        cr.save()
        _rounded_rect(cr, pad_x, bar_y, bar_w, bar_h, bar_h / 2.0)
        cr.set_source_rgba(*palette["track"])
        cr.fill()
        fill_w = max(bar_h, bar_w * (it["value"] / max(1, max_val)))
        _rounded_rect(cr, pad_x, bar_y, fill_w, bar_h, bar_h / 2.0)
        cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 1.0 if hovered else 0.85)
        cr.fill()
        cr.restore()

        extra = f"\n{it['detail']}" if it.get("detail") else ""
        hitboxes.append({"rect": rect, "tooltip": f"{it['label']}\n{val_text}{extra}"})
    return hitboxes


def paint_dual_monthly_chart(cr, width, height, monthly_dual, accent_hex, palette, hover_point=None):
    """Paint Super Productivity dual monthly chart: tracked minutes bars + task count line."""
    if not monthly_dual or not any(m.get("minutes", 0) > 0 or m.get("tasks", 0) > 0 for m in monthly_dual):
        return _draw_empty(cr, width, height, "No Super Productivity entries in this period", palette)

    hitboxes = []
    rgb = _effective_rgb(accent_hex, palette)
    pad_l, pad_r, pad_t, pad_b = 42.0, 14.0, 14.0, 26.0
    plot_w = max(80.0, width - pad_l - pad_r)
    plot_h = max(50.0, height - pad_t - pad_b)
    max_mins = max(max(m.get("minutes", 0) for m in monthly_dual), 1)
    max_tasks = max(max(m.get("tasks", 0) for m in monthly_dual), 1)
    slot_w = plot_w / len(monthly_dual)
    pts = []

    for i, item in enumerate(monthly_dual):
        sx = pad_l + i * slot_w
        bw = min(24.0, slot_w * 0.54)
        bx = sx + (slot_w - bw) / 2.0
        mins = item.get("minutes", 0)
        tasks = item.get("tasks", 0)
        bh = plot_h * (mins / max_mins)
        rect = (sx, pad_t, slot_w, plot_h + pad_b)
        hovered = _point_in_rect(hover_point, rect)
        if bh > 0:
            cr.save()
            _rounded_top_bar(cr, bx, pad_t + plot_h - bh, bw, bh, 3.5)
            cr.set_source_rgba(rgb[0], rgb[1], rgb[2], 1.0 if hovered else 0.78)
            cr.fill()
            cr.restore()
        pts.append((sx + slot_w / 2.0, pad_t + plot_h * (1.0 - tasks / max_tasks)))
        _draw_text(cr, item.get("label", MONTH_SHORT[i]), sx + slot_w / 2.0, pad_t + plot_h + 6, size=8.5, color=palette["muted"], align="center")
        hitboxes.append({
            "rect": rect,
            "tooltip": f"{item.get('label')}\nTracked: {mins:,} min ({mins / 60:.1f} h)\nTasks worked: {tasks:,}",
        })

    cr.save()
    for i, (lx, ly) in enumerate(pts):
        if i == 0:
            cr.move_to(lx, ly)
        else:
            cr.line_to(lx, ly)
    cr.set_source_rgb(*palette["ink"])
    cr.set_line_width(1.6)
    cr.stroke()
    for lx, ly in pts:
        cr.arc(lx, ly, 2.8, 0, 2 * math.pi)
        cr.set_source_rgb(*palette["ink"])
        cr.fill()
    cr.restore()
    _draw_text(cr, f"{max_mins:,}m", pad_l - 5, pad_t - 2, size=8.2, color=palette["muted"], align="right")
    return hitboxes
