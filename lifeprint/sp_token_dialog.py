"""Interactive token entry without a Cinnamon setting or command-line secret."""


def prompt(*, lichess=False):
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        if not Gtk.init_check()[0]:
            raise RuntimeError("No graphical session.")
    except (ImportError, ValueError, RuntimeError):
        raise ValueError("Open token settings in a graphical session.") from None
    dialog = Gtk.Dialog(title="Lichess API token" if lichess else "Super Productivity Access Token", modal=True)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    if lichess:
        dialog.add_button("Remove token", Gtk.ResponseType.REJECT)
    dialog.add_button("Save", Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.OK)
    entry = Gtk.Entry(visibility=False, activates_default=True, max_length=8192)
    if lichess:
        dialog.get_content_area().add(Gtk.Label(label="Optional for public games. Stored in your login keyring.",
                                                margin_top=12, margin_start=12, margin_end=12))
    entry.set_placeholder_text("Paste a Lichess personal access token" if lichess else "Paste the Local REST API token")
    entry.set_margin_top(12)
    entry.set_margin_bottom(12)
    entry.set_margin_start(12)
    entry.set_margin_end(12)
    dialog.get_content_area().add(entry)
    dialog.show_all()
    try:
        response = dialog.run()
        if lichess and response == Gtk.ResponseType.REJECT:
            return False
        return entry.get_text() if response == Gtk.ResponseType.OK else None
    finally:
        dialog.destroy()
