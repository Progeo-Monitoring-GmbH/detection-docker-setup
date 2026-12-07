#!/usr/bin/env python3
"""Touch gesture for the kiosk display (installed by setup_kiosk.sh).

Runs a command when one finger rests in each of the four screen corners for
two seconds; setup_kiosk.sh uses it to toggle the browser's fullscreen mode.

The multitouch events are read straight from the kernel (evdev), so the gesture
works whatever the display rotation is and needs no extra packages. The user
needs read access to /dev/input/event* (group "input").

  kiosk_gesture.py [--hold 2.0] [--corner 0.2] [--device /dev/input/eventN] -- COMMAND [ARG...]
"""
import argparse
import fcntl
import glob
import os
import select
import struct
import subprocess
import sys
import time

EV_SYN, EV_ABS = 0x00, 0x03
SYN_DROPPED = 3
ABS_MT_SLOT = 0x2F
ABS_MT_POSITION_X = 0x35
ABS_MT_POSITION_Y = 0x36
ABS_MT_TRACKING_ID = 0x39
INPUT_PROP_DIRECT = 1

INPUT_EVENT = struct.Struct("llHHi")  # struct input_event
ABS_INFO = struct.Struct("6i")  # struct input_absinfo: value, min, max, fuzz, flat, resolution
ALL_CORNERS = {0, 1, 2, 3}
RETRY_SECONDS = 5


def _ioc_read(number, size):
    """_IOC(_IOC_READ, 'E', number, size) of <linux/input.h>."""
    return (2 << 30) | (size << 16) | (ord("E") << 8) | number


def _has_bit(bits, bit):
    return bool(bits[bit // 8] >> (bit % 8) & 1)


def _abs_info(fd, code):
    return ABS_INFO.unpack(fcntl.ioctl(fd, _ioc_read(0x40 + code, ABS_INFO.size), bytes(ABS_INFO.size)))


class Touchscreen:
    """An opened multitouch screen and the current state of its touch slots."""

    def __init__(self, fd):
        self.fd = fd
        _, self.x_min, self.x_max, *_ = _abs_info(fd, ABS_MT_POSITION_X)
        _, self.y_min, self.y_max, *_ = _abs_info(fd, ABS_MT_POSITION_Y)
        self.slot_count = _abs_info(fd, ABS_MT_SLOT)[2] + 1
        self.slot = 0
        self.sync()

    @classmethod
    def open(cls, path=None):
        """Open ``path``, or the first direct multitouch device; None if there is none."""
        for device in [path] if path else sorted(glob.glob("/dev/input/event*")):
            try:
                fd = os.open(device, os.O_RDONLY)
            except OSError:
                continue
            try:
                properties = fcntl.ioctl(fd, _ioc_read(0x09, 8), bytes(8))  # EVIOCGPROP
                abs_axes = fcntl.ioctl(fd, _ioc_read(0x20 + EV_ABS, 8), bytes(8))  # EVIOCGBIT
                if (
                    _has_bit(properties, INPUT_PROP_DIRECT)
                    and _has_bit(abs_axes, ABS_MT_SLOT)
                    and _has_bit(abs_axes, ABS_MT_POSITION_X)
                    and _has_bit(abs_axes, ABS_MT_POSITION_Y)
                ):
                    return cls(fd)
            except OSError:
                pass
            os.close(fd)
        return None

    def _slot_values(self, code):
        # EVIOCGMTSLOTS: the kernel's current value of one axis for every slot.
        buffer = bytearray(struct.pack("I", code) + bytes(4 * self.slot_count))
        fcntl.ioctl(self.fd, _ioc_read(0x0A, len(buffer)), buffer)
        return list(struct.unpack_from("%di" % self.slot_count, buffer, 4))

    def sync(self):
        """Take over the kernel's slot state.

        Needed at start and after dropped events; also because the kernel only
        reports a coordinate when it differs from the slot's previous one.
        """
        self.xs = self._slot_values(ABS_MT_POSITION_X)
        self.ys = self._slot_values(ABS_MT_POSITION_Y)
        self.ids = self._slot_values(ABS_MT_TRACKING_ID)

    def read_events(self):
        """Apply the pending events. Raises OSError when the device is gone."""
        data = os.read(self.fd, INPUT_EVENT.size * 64)
        for offset in range(0, len(data) - INPUT_EVENT.size + 1, INPUT_EVENT.size):
            _sec, _usec, kind, code, value = INPUT_EVENT.unpack_from(data, offset)
            if kind == EV_SYN and code == SYN_DROPPED:
                self.sync()
            elif kind != EV_ABS:
                continue
            elif code == ABS_MT_SLOT:
                self.slot = value
            elif self.slot >= self.slot_count:
                continue
            elif code == ABS_MT_TRACKING_ID:
                self.ids[self.slot] = value
            elif code == ABS_MT_POSITION_X:
                self.xs[self.slot] = value
            elif code == ABS_MT_POSITION_Y:
                self.ys[self.slot] = value

    def _corner(self, slot, size):
        """0-3 for the corner the slot's touch is in, None outside the corners."""
        fx = (self.xs[slot] - self.x_min) / max(1, self.x_max - self.x_min)
        fy = (self.ys[slot] - self.y_min) / max(1, self.y_max - self.y_min)
        column = 0 if fx <= size else 1 if fx >= 1 - size else None
        row = 0 if fy <= size else 1 if fy >= 1 - size else None
        if column is None or row is None:
            return None
        return row * 2 + column

    def all_corners_touched(self, size):
        """True while every corner has a finger and no finger is anywhere else."""
        corners = {self._corner(slot, size) for slot in range(self.slot_count) if self.ids[slot] >= 0}
        return corners == ALL_CORNERS


def watch(screen, hold, corner, command):
    """Run ``command`` each time the four corners have been held for ``hold`` seconds."""
    held_since = None
    fired = False
    while True:
        timeout = None
        if held_since is not None and not fired:
            timeout = max(0.0, held_since + hold - time.monotonic())
        if select.select([screen.fd], [], [], timeout)[0]:
            screen.read_events()

        if not screen.all_corners_touched(corner):
            held_since = None
            fired = False  # lift at least one finger before the next run
        elif held_since is None:
            held_since = time.monotonic()
        elif not fired and time.monotonic() - held_since >= hold:
            fired = True
            print(f"kiosk_gesture: four corners held, running {command[0]}", file=sys.stderr, flush=True)
            try:
                subprocess.run(command, timeout=10, check=False)
            except (OSError, subprocess.TimeoutExpired) as error:
                print(f"kiosk_gesture: {command[0]} failed: {error}", file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser(description="Run a command on a four-corner touch hold.")
    parser.add_argument("--hold", type=float, default=2.0, help="seconds the corners must be held (default 2)")
    parser.add_argument(
        "--corner", type=float, default=0.2, help="corner size as a fraction of width and height (default 0.2)"
    )
    parser.add_argument("--device", help="touchscreen event device (default: first multitouch screen)")
    parser.add_argument("command", nargs="+", help="command to run")
    args = parser.parse_args()

    while True:  # the touchscreen may appear late or be re-plugged
        screen = Touchscreen.open(args.device)
        if screen is not None:
            try:
                watch(screen, args.hold, args.corner, args.command)
            except OSError:
                pass
            os.close(screen.fd)
        time.sleep(RETRY_SECONDS)


if __name__ == "__main__":
    main()
