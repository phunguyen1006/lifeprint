"""Native GTK editor for local habit rules."""
from math import tau

from .config import get_zone, now
from .habits import COLORS, ICONS, SOURCES, WEEK, configure_habit, rows


def draw_icon(widget, cr, icon):
    """Preview the same outlines as the Cinnamon checklist, using the GTK foreground."""
    ink = widget.get_style_context().get_color(widget.get_state_flags())
    cr.set_source_rgba(ink.red, ink.green, ink.blue, ink.alpha)
    cr.translate((widget.get_allocated_width()-20)/2, (widget.get_allocated_height()-20)/2)
    cr.scale(20/24, 20/24)
    cr.set_line_width(1.7)
    cr.set_line_join(1)
    cr.set_line_cap(1)

    def line(x, y, *coords):
        cr.move_to(x, y)
        for i in range(0, len(coords), 2):
            cr.line_to(coords[i], coords[i+1])
        cr.stroke()

    if icon == "book":
        for side in (-1, 1):
            x = 12 + side*10
            cr.move_to(12, 6)
            cr.curve_to(12+side*3, 4, x-side*3, 4, x, 5)
            cr.line_to(x, 19)
            cr.curve_to(x-side*4, 18, 12+side*3, 18, 12, 20)
            cr.close_path()
    elif icon == "run":
        cr.arc(16, 4, 1.8, 0, tau)
        line(5, 10, 9, 7, 14, 9, 17, 13, 21, 12)
        line(13, 9, 10, 14, 15, 16, 14, 22)
        line(9, 17, 6, 20, 2, 19)
    elif icon == "water":
        cr.move_to(12, 2)
        cr.curve_to(9, 7, 5, 10, 5, 15)
        cr.curve_to(5, 24, 19, 24, 19, 15)
        cr.curve_to(19, 10, 15, 7, 12, 2)
    elif icon == "mind":
        cr.arc(12, 6, 3, 0, tau)
        line(4, 15, 9, 10, 15, 10, 20, 15)
        line(7, 14, 17, 20, 7, 20, 17, 14)
    elif icon == "pen":
        line(3, 21, 5, 15, 17, 3, 21, 7, 9, 19, 3, 21)
        line(14, 6, 18, 10)
    elif icon == "moon":
        cr.move_to(11, 3)
        cr.curve_to(1, 4, 0, 21, 13, 21)
        cr.curve_to(17, 21, 20, 18, 21, 14)
        cr.curve_to(13, 17, 8, 10, 11, 3)
    elif icon == "code":
        line(7, 6, 2, 12, 7, 18)
        line(17, 6, 22, 12, 17, 18)
        line(14, 4, 10, 20)
    elif icon == "heart":
        cr.move_to(12, 21)
        cr.curve_to(-8, 7, 8, 0, 12, 7)
        cr.curve_to(16, 0, 32, 7, 12, 21)
    elif icon == "clock":
        cr.arc(12, 12, 9, 0, tau)
        line(12, 6, 12, 12, 16, 15)
    else:
        line(12, 2, 15, 9, 22, 10, 17, 15, 18, 22, 12, 18, 6, 22, 7, 15, 2, 10, 9, 9, 12, 2)
    cr.stroke()


def edit(db, cfg, hid, initial="", *, timer=False, goal=1):
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk

    today = now().astimezone(get_zone(cfg["timezone"])).date().isoformat()
    h = next((r for r in rows(db, today) if r["id"] == hid), None) if hid else {}
    if h is None:
        raise ValueError("This habit is no longer available.")
    p = h.get("prefs", {})
    if p.get("rules"):
        from .habits import options
        p = options(db, hid)
        h["streak_min_value"] = p.get("goal", db.execute("SELECT streak_min_value FROM sp_habits WHERE id=?", (hid,)).fetchone()[0])
    dialog = Gtk.Dialog(title="Edit habit" if hid else "New habit", resizable=False)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    dialog.add_button("Save habit", Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.OK)
    grid = Gtk.Grid(column_spacing=16, row_spacing=12, margin=20)
    dialog.get_content_area().add(grid)

    def field(row, text, widget):
        label = Gtk.Label(label=text, xalign=0)
        label.set_mnemonic_widget(widget)
        grid.attach(label, 0, row, 1, 1)
        widget.get_accessible().set_name(text)
        grid.attach(widget, 1, row, 1, 1)
        return widget

    def combo(row, label, choices, key):
        widget = field(row, label, Gtk.ComboBoxText())
        for code, text in choices.items():
            widget.append(code, text)
        widget.set_active_id(key)
        return widget

    name = field(0, "Name", Gtk.Entry(text=h.get("title", initial), max_length=200, activates_default=True))
    name.set_placeholder_text("What would you like to do?")
    keywords = (("read", "book"), ("run", "walk"), ("water",), ("meditat",), ("writ",), ("sleep",), ("cod",))
    default = next((i for i, words in enumerate(keywords) if any(w in name.get_text().lower() for w in words)), None)
    fallback = "clock" if h.get("type") == "StopWatch" else "star"
    icon = ICONS[default] if default is not None else fallback
    color = COLORS[default or 0]
    icons = field(1, "Icon", Gtk.Box(spacing=2))
    colors = field(2, "Color", Gtk.Box(spacing=4))
    choice = {}
    for box, key, entries, default in ((icons, "icon", ICONS, icon), (colors, "color", COLORS, color)):
        group = []
        for item in entries:
            b = Gtk.RadioButton.new_from_widget(group[0] if group else None)
            group.append(b)
            b.set_mode(False)
            b.set_tooltip_text(item.title())
            b.get_accessible().set_name(item)
            if key == "icon":
                area = Gtk.DrawingArea(width_request=20, height_request=20)
                area.connect("draw", draw_icon, item)
                b.add(area)
            else:
                label = Gtk.Label()
                label.set_markup(f'<span foreground="{item}" size="x-large">●</span>')
                b.add(label)
            box.pack_start(b, True, True, 0)
            b.set_active(item == p.get(key, default))
        choice[key] = group
    duration = h.get("type") == "StopWatch" or (h.get("type") == "RepeatedCountdownReminder" and h["streak_min_value"] >= 60000)
    choices = {k or "manual": v[0] for k,v in SOURCES.items()}
    if not hid or duration:
        choices["timer"] = "Timer"
    initial_timer = duration or (not hid and timer)
    source = combo(3, "Tracking", choices, "timer" if initial_timer else p.get("auto") or "manual")
    source.set_sensitive(not duration)
    target = field(4, "Daily goal", Gtk.Box(spacing=8))
    amount = Gtk.SpinButton.new_with_range(1, 1000000, 1)
    amount.set_value(h.get("streak_min_value", goal) / (60000 if initial_timer else 1))
    unit = Gtk.Entry(text=p.get("unit", ""), max_length=18, placeholder_text="Unit (optional)")
    target.pack_start(amount, False, False, 0)
    target.pack_start(unit, True, True, 0)

    manual_unit = "" if p.get("auto") else p.get("unit", "")

    def tracking(widget):
        src = widget.get_active_id()
        unit.set_sensitive(src == "manual")
        unit.set_text("min" if src == "timer" else manual_unit if src == "manual" else SOURCES[src][1])
        amount.set_range(1, 1440 if src == "timer" else 1000000)

    source.connect("changed", tracking)
    tracking(source)
    if p.get("rules"):
        source.set_sensitive(False)
        target.set_sensitive(False)
        field(10, "Smart Habits", Gtk.Label(label="Manage automatic goals in Rules."))
    weekdays = field(5, "Schedule", Gtk.Box(spacing=3))
    buttons = []
    for i, text in enumerate(("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")):
        b = Gtk.ToggleButton(label=text, active=i in p.get("weekdays", WEEK))
        weekdays.pack_start(b, True, True, 0)
        buttons.append(b)
    weekly = combo(6, "Weekly goal", {"0": "Every selected day", **{
        str(i): f"{i} day{'s' if i>1 else ''} per week" for i in range(1,8)}}, str(p.get("weekly", 0)))
    calendar = field(7, "Calendar", Gtk.Box(spacing=6))
    plan = p.get("block", {})
    show = Gtk.CheckButton(label="Show at", active=bool(plan))
    at = Gtk.Entry(text=plan.get("at", "08:00"), width_chars=5, max_length=5)
    at.get_accessible().set_name("Start time, HH:MM")
    length = Gtk.SpinButton.new_with_range(1, 1440, 5)
    length.set_value(plan.get("minutes", 30))
    length.get_accessible().set_name("Duration in minutes")
    for child in (show, at, Gtk.Label(label="for"), length, Gtk.Label(label="min")):
        calendar.pack_start(child, False, False, 0)
    for widget in (at, length):
        widget.set_sensitive(show.get_active())
        show.connect("toggled", lambda b, w=widget: w.set_sensitive(b.get_active()))
    note = Gtk.Label(label="Automatic tracking starts today. Earlier check-ins stay saved.\nChanges are local to Lifeprint.", xalign=0)
    grid.attach(note, 0, 8, 2, 1)
    dialog.show_all()
    name.grab_focus()
    try:
        while dialog.run() == Gtk.ResponseType.OK:
            def selected(key, items):
                return next(v for b,v in zip(choice[key], items) if b.get_active())
            try:
                src = source.get_active_id()
                return configure_habit(db, hid, title=name.get_text(), goal=amount.get_value_as_int(),
                    icon=selected("icon", ICONS), color=selected("color", COLORS),
                    weekdays=[i for i,b in enumerate(buttons) if b.get_active()], weekly=int(weekly.get_active_id()),
                    source=src if src in SOURCES else "", unit=unit.get_text(), timer=src=="timer",
                    block={"at": at.get_text(), "minutes": length.get_value_as_int()} if show.get_active() else {},
                    today=now().astimezone(get_zone(cfg["timezone"])).date().isoformat())
            except ValueError as exc:
                note.set_text(str(exc))
    finally:
        dialog.destroy()
