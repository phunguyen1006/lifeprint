"""Interactive token entry without a Cinnamon setting or command-line secret."""


def prompt():
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        if not Gtk.init_check()[0]:
            raise RuntimeError("No graphical session.")
    except (ImportError, ValueError, RuntimeError):
        raise ValueError("Open token settings in a graphical session or use --sp-token-stdin.") from None
    dialog = Gtk.Dialog(title="Super Productivity Access Token", modal=True)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    dialog.add_button("Save", Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.OK)
    entry = Gtk.Entry(visibility=False, activates_default=True, max_length=8192)
    entry.set_placeholder_text("Paste the Local REST API token")
    entry.set_margin_top(12)
    entry.set_margin_bottom(12)
    entry.set_margin_start(12)
    entry.set_margin_end(12)
    dialog.get_content_area().add(entry)
    dialog.show_all()
    try:
        return entry.get_text() if dialog.run() == Gtk.ResponseType.OK else None
    finally:
        dialog.destroy()
