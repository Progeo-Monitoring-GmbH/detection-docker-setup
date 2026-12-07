#!/usr/bin/env python3
"""Touch gesture for the kiosk display (installed by setup_kiosk.sh).

Runs a command when one finger rests in each of the four screen corners for
two seconds; setup_kiosk.sh uses it to toggle the browser's fullscreen mode.

The multitouch events are read straight from the kernel (evdev), so the gesture
works whatever the display rotation is and needs no extra packages. The user
needs read access to /dev/input/event* (group "input").

  kiosk_gesture.py [--hold 2.0] [--corner 0.33] [--device /dev/input/eventN] -- COMMAND [ARG...]

Three or more fingers that rest without making the gesture are logged once
with their positions (stderr) - what to look at when the gesture "does nothing".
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
# Without events for this long the kernel's state is taken over again: a touch
# this process got wrong must not block the gesture until the next restart.
RESYNC_SECONDS = 5
TICK_SECONDS = 0.1  # while fingers are down or the command runs
# A finger at the edge of the panel loses contact for a moment now and then -
# that long a missing corner does not start the hold over.
GRACE_SECONDS = 0.3
COMMAND_SECONDS = 10  # the command is killed after that
# A corner is a third of the width and of the height. With a fifth, fingers
# kept missing it on the 10" display: they rest 20-27 % away from the short
# side's edges (further in while the desktop panel is at the top).
CORNER_SIZE = 0.33


def _ioc_read(number, size):
    """_IOC(_IOC_READ, 'E', number, size) of <linux/input.h>."""
    return (2 << 30) | (size << 16) | (ord("E") << 8) | number


def _has_bit(bits, bit):
    return bool(bits[bit // 8] >> (bit % 8) & 1)


def _abs_info(fd, code):
    return ABS_INFO.unpack(fcntl.ioctl(fd, _ioc_read(0x40 + code, ABS_INFO.size), bytes(ABS_INFO.size)))


def _log(message):
    print(f"kiosk_gesture: {message}", file=sys.stderr, flush=True)


class Touchscreen:
    """An opened multitouch screen and the current state of its touch slots."""

    def __init__(self, fd):
        self.fd = fd
        _, self.x_min, self.x_max, *_ = _abs_info(fd, ABS_MT_POSITION_X)
        _, self.y_min, self.y_max, *_ = _abs_info(fd, ABS_MT_POSITION_Y)
        self.slot_count = _abs_info(fd, ABS_MT_SLOT)[2] + 1
        self.sync()

    @classmethod
    def open(cls, path=None):
        """Open ``path``, or the first direct multitouch device; None if there is none."""
        for device in [path] if path else sorted(glob.glob("/dev/input/event*")):
            try:
                # Non-blocking: read_events() empties the kernel's buffer.
                fd = os.open(device, os.O_RDONLY | os.O_NONBLOCK)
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
        reports a coordinate when it differs from the slot's previous one. The
        slot the next events belong to is part of that state: the kernel names
        it only when it changes.
        """
        self.xs = self._slot_values(ABS_MT_POSITION_X)
        self.ys = self._slot_values(ABS_MT_POSITION_Y)
        self.ids = self._slot_values(ABS_MT_TRACKING_ID)
        self.slot = _abs_info(self.fd, ABS_MT_SLOT)[0]

    def read_events(self):
        """Apply all pending events. Raises OSError when the device is gone."""
        dropped = False
        while True:
            try:
                data = os.read(self.fd, INPUT_EVENT.size * 64)
            except BlockingIOError:
                break
            if not data:
                raise OSError("touchscreen closed")
            for offset in range(0, len(data) - INPUT_EVENT.size + 1, INPUT_EVENT.size):
                _sec, _usec, kind, code, value = INPUT_EVENT.unpack_from(data, offset)
                if kind == EV_SYN and code == SYN_DROPPED:
                    dropped = True
                elif dropped or kind != EV_ABS:
                    continue
                elif code == ABS_MT_SLOT:
                    self.slot = value
                elif not 0 <= self.slot < self.slot_count:
                    continue
                elif code == ABS_MT_TRACKING_ID:
                    self.ids[self.slot] = value
                elif code == ABS_MT_POSITION_X:
                    self.xs[self.slot] = value
                elif code == ABS_MT_POSITION_Y:
                    self.ys[self.slot] = value
        if dropped:
            # The kernel's buffer overflowed: what it still held starts in the
            # middle of a packet and is older than the state taken over here.
            self.sync()

    def fingers(self):
        """The touches as (x, y) fractions of the panel's axes (0..1)."""
        return [
            (
                (self.xs[slot] - self.x_min) / max(1, self.x_max - self.x_min),
                (self.ys[slot] - self.y_min) / max(1, self.y_max - self.y_min),
            )
            for slot in range(self.slot_count)
            if self.ids[slot] >= 0
        ]


def corner_of(finger, size):
    """0-3 for the corner the touch is in, None outside the corners."""
    fx, fy = finger
    column = 0 if fx <= size else 1 if fx >= 1 - size else None
    row = 0 if fy <= size else 1 if fy >= 1 - size else None
    if column is None or row is None:
        return None
    return row * 2 + column


def corners_touched(fingers, size):
    """The corners with a finger. Touches elsewhere (the ball of the hand, a
    fifth finger) neither count nor stand in the gesture's way."""
    return {corner_of(finger, size) for finger in fingers} - {None}


class Hold:
    """Decides from the fingers of each moment when the gesture is made."""

    def __init__(self, hold, corner):
        self.hold = hold
        self.corner = corner
        self.held_since = None  # all four corners touched
        self.lost_since = None  # ... and since then one of them missing
        self.fired = False
        self.resting_since = None  # three or more fingers down without the gesture
        self.reported = False

    def update(self, fingers, now):
        """True once per gesture: the four corners were held long enough."""
        fire = False
        corners = corners_touched(fingers, self.corner)
        if corners == ALL_CORNERS:
            # How long a corner was missing is judged when it is back: nothing
            # calls this while no finger moves.
            if self.held_since is None or (
                self.lost_since is not None and now - self.lost_since > GRACE_SECONDS
            ):
                self.held_since = now
                self.fired = False  # lift at least one finger before the next run
            elif not self.fired and now - self.held_since >= self.hold:
                self.fired = fire = True
            self.lost_since = None
        elif not fingers:
            self.held_since = self.lost_since = None
            self.fired = False
        elif self.held_since is not None and self.lost_since is None:
            self.lost_since = now

        if len(fingers) < 3 or self.fired:
            self.resting_since = None
            self.reported = False
        elif self.resting_since is None:
            self.resting_since = now
        elif not self.reported and now - self.resting_since >= self.hold + 1:
            self.reported = True
            places = " ".join(f"{fx:.0%}/{fy:.0%}" for fx, fy in fingers)
            # All four corners and still no gesture: one of them lost contact
            # for longer than GRACE_SECONDS and the hold started over.
            interrupted = ", the hold was interrupted" if corners == ALL_CORNERS else ""
            _log(
                f"{len(fingers)} fingers rest without the gesture - corners touched: "
                f"{sorted(corners)} of [0, 1, 2, 3]{interrupted}, fingers at {places} (x/y of the panel's own axes)"
            )
        return fire


def watch(screen, hold, corner, command):
    """Run ``command`` each time the four corners have been held for ``hold`` seconds."""
    state = Hold(hold, corner)
    process = None
    kill_at = 0.0
    last_events = time.monotonic()
    while True:
        busy = process is not None or any(tracking_id >= 0 for tracking_id in screen.ids)
        readable = select.select([screen.fd], [], [], TICK_SECONDS if busy else RESYNC_SECONDS)[0]
        now = time.monotonic()
        if readable:
            screen.read_events()
            last_events = now
        elif now - last_events >= RESYNC_SECONDS:
            screen.sync()
            last_events = now

        # The command runs beside the loop: while it blocked the loop, four
        # resting fingers overflowed the kernel's event buffer.
        if process is not None:
            if process.poll() is not None:
                process = None
            elif now >= kill_at:
                process.kill()
                process.wait()
                process = None
                _log(f"{command[0]} killed after {COMMAND_SECONDS} seconds")

        if state.update(screen.fingers(), now) and process is None:
            _log(f"four corners held, running {command[0]}")
            try:
                process = subprocess.Popen(command)
                kill_at = now + COMMAND_SECONDS
            except OSError as error:
                _log(f"{command[0]} failed: {error}")


def main():
    parser = argparse.ArgumentParser(description="Run a command on a four-corner touch hold.")
    parser.add_argument("--hold", type=float, default=2.0, help="seconds the corners must be held (default 2)")
    parser.add_argument(
        "--corner",
        type=float,
        default=CORNER_SIZE,
        help=f"corner size as a fraction of width and height (default {CORNER_SIZE})",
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
