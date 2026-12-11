#!/usr/bin/env python3
"""On-screen keyboard of the kiosk display (installed by setup_kiosk.sh).

Starts Onboard. With the settings of setup_kiosk.sh
(/etc/dconf/db/local.d/50-progeo-kiosk) it shows itself when a text field gets
the focus while no keyboard is plugged in, and hides again afterwards.

Onboard is started from here instead of /usr/bin/onboard because of a bug in
Onboard 1.4.1 on Python >= 3.13: keysym_from_unicode() of its C module fails
there ("SystemError: argument 1 (impossible<bad format char>)"), so every key
that is defined by a character instead of a key code - ".", "@" and most of
the symbol layers - types nothing. The keysym is computed here instead.
"""
import sys

from Onboard.Exceptions import chain_handler
from Onboard.OnboardGtk import OnboardGtk

from Onboard import Keyboard  # isort: skip - after OnboardGtk, as in /usr/bin/onboard


def keysym_from_unicode(char):
    """The X11 keysym of a character: Latin-1 is 1:1, the rest 0x01000000 + code point."""
    code = ord(char)
    if 0x20 <= code <= 0x7E or 0xA0 <= code <= 0xFF:
        return code
    return 0x01000000 | code


def press_unicode(self, char):
    if self._vk:
        self.press_keysym(keysym_from_unicode(char))


def release_unicode(self, char):
    if self._vk:
        self.release_keysym(keysym_from_unicode(char))


Keyboard.KeySynthVirtkey.press_unicode = press_unicode
Keyboard.KeySynthVirtkey.release_unicode = release_unicode

sys.excepthook = chain_handler
OnboardGtk()
