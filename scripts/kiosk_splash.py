#!/usr/bin/env python3
"""Start-up screen of the kiosk display (installed by setup_kiosk.sh).

Covers the whole screen with the logo on a plain background, so that neither
the desktop nor the starting browser is seen. kiosk_session.sh starts it at the
beginning of the session and ends it (SIGTERM) once the portal is shown.

The window bypasses the window manager: it lies above everything, also above
the fullscreen browser, and takes no keyboard focus - the browser behind it can
be put into fullscreen mode as usual. Touches and clicks end on it.

  kiosk_splash.py LOGO [--background "#e6e3e2"] [--width 0.4] [--max-seconds 300]
"""
import argparse
import signal

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk  # noqa: E402 - after require_version


def main():
    parser = argparse.ArgumentParser(description="Fullscreen logo until the kiosk browser is ready.")
    parser.add_argument("logo", help="image file")
    parser.add_argument("--background", default="#e6e3e2", help="background colour (default: the portal's login page)")
    parser.add_argument("--width", type=float, default=0.4, help="logo width as a fraction of the screen (default 0.4)")
    parser.add_argument(
        "--max-seconds", type=int, default=300, help="close by itself after this time, so the screen is never blocked"
    )
    args = parser.parse_args()

    monitor = Gdk.Display.get_default().get_monitor(0).get_geometry()
    window = Gtk.Window(type=Gtk.WindowType.POPUP)
    window.move(monitor.x, monitor.y)
    window.set_size_request(monitor.width, monitor.height)

    style = Gtk.CssProvider()
    style.load_from_data(f"window {{ background-color: {args.background}; }}".encode())
    window.get_style_context().add_provider(style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

    try:
        logo = GdkPixbuf.Pixbuf.new_from_file_at_scale(args.logo, int(monitor.width * args.width), -1, True)
        window.add(Gtk.Image.new_from_pixbuf(logo))
    except GLib.Error:
        pass  # no logo: the plain background still hides the desktop

    # Windows without a frame that appear later - Chromium's "To exit full
    # screen" hint, the on-screen keyboard - would lie on top of the start-up
    # screen. The X server does not report that here, so keep going above them.
    def stay_on_top():
        window.get_window().raise_()
        return True

    # Tell the caller (kiosk_session.sh waits for this line) that the screen is
    # covered - a moment after the first drawing, when it has reached the screen.
    def announce(_widget, _context):
        window.disconnect(drawn)
        GLib.timeout_add(150, lambda: print("shown", flush=True))
        return False

    drawn = window.connect_after("draw", announce)
    window.show_all()
    window.get_window().set_cursor(Gdk.Cursor.new_for_display(window.get_display(), Gdk.CursorType.BLANK_CURSOR))

    GLib.timeout_add(100, stay_on_top)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, Gtk.main_quit)
    GLib.timeout_add_seconds(args.max_seconds, Gtk.main_quit)
    Gtk.main()


if __name__ == "__main__":
    main()
