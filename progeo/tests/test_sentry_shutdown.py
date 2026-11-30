"""Sentry shutdown handling: no DSN no-op, signal handler and event filtering."""
import signal
import sys
import types

from progeo import sentry


def test_init_sentry_without_dsn_is_a_noop(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)

    assert sentry.init_sentry(server_role="test") is False


def test_before_send_drops_events_while_shutting_down(monkeypatch):
    monkeypatch.setattr(sentry, "_shutting_down", True)

    assert sentry._before_send({"message": "boom"}, {}) is None
    assert sentry._before_send({"message": "boom", "tags": {"shutdown": "true"}}, {}) is not None
    assert sentry._before_send({"message": sentry.SHUTDOWN_MESSAGE}, {}) is not None


def test_before_send_keeps_events_normally(monkeypatch):
    monkeypatch.setattr(sentry, "_shutting_down", False)

    assert sentry._before_send({"message": "boom"}, {}) is not None


def test_celery_processes_are_detected(monkeypatch):
    monkeypatch.setattr(sentry.sys, "argv", ["celery", "-A", "progeo.celery", "worker"])
    assert sentry._is_celery_process()

    monkeypatch.setattr(sentry.sys, "argv", ["daphne", "progeo.asgi:application"])
    assert not sentry._is_celery_process()


def test_shutdown_handler_captures_and_chains_to_the_previous_handler(monkeypatch):
    captured = {}
    previous_calls = []
    installed = {}

    fake_sdk = types.ModuleType("sentry_sdk")

    class FakeScope:
        def __enter__(self):
            return self

        def __exit__(self, *exc_info):
            return False

        @staticmethod
        def set_tag(key, value):
            captured["tag"] = (key, value)

    def capture_message(message, level=None):
        captured.update(message=message, level=level, calls=captured.get("calls", 0) + 1)

    fake_sdk.push_scope = FakeScope
    fake_sdk.capture_message = capture_message
    fake_sdk.flush = lambda timeout=None: captured.update(flushed=timeout)
    monkeypatch.setitem(sys.modules, "sentry_sdk", fake_sdk)

    def previous(signum, frame):
        previous_calls.append(signum)

    monkeypatch.setattr(sentry, "_shutting_down", False)
    monkeypatch.setattr(sentry, "_installed_signals", set())
    monkeypatch.setattr(sentry, "_previous_handlers", {})
    monkeypatch.setattr(sentry.signal, "getsignal", lambda signum: previous)
    monkeypatch.setattr(sentry.signal, "signal", lambda signum, handler: installed.update({signum: handler}))

    sentry._install_shutdown_handlers()
    assert set(installed) == {signal.SIGTERM, signal.SIGINT}

    installed[signal.SIGTERM](signal.SIGTERM, None)
    assert sentry._shutting_down is True
    assert captured["message"] == sentry.SHUTDOWN_MESSAGE
    assert captured["level"] == "info"
    assert captured["tag"] == (sentry.SHUTDOWN_TAG, "true")
    assert captured["flushed"] == 2
    assert previous_calls == [signal.SIGTERM]  # chained to the previous handler

    # A second SIGTERM does not capture/flush twice, but still chains.
    installed[signal.SIGTERM](signal.SIGTERM, None)
    assert captured["calls"] == 1
    assert previous_calls == [signal.SIGTERM, signal.SIGTERM]


def test_shutdown_handler_without_previous_handler_restores_default_and_reraises(monkeypatch):
    restored = []
    raised = []
    monkeypatch.setattr(sentry, "_shutting_down", False)
    monkeypatch.setattr(sentry, "_installed_signals", set())
    monkeypatch.setattr(sentry, "_previous_handlers", {})
    monkeypatch.setattr(sentry.signal, "getsignal", lambda signum: signal.SIG_DFL)
    monkeypatch.setattr(sentry.signal, "signal", lambda signum, handler: restored.append((signum, handler)))
    monkeypatch.setattr(sentry.os, "kill", lambda pid, signum: raised.append((pid, signum)))

    fake_sdk = types.ModuleType("sentry_sdk")
    fake_sdk.push_scope = lambda: types.SimpleNamespace(
        __enter__=lambda self: self, __exit__=lambda *args: False, set_tag=lambda *args: None
    )
    fake_sdk.capture_message = lambda *args, **kwargs: None
    fake_sdk.flush = lambda *args, **kwargs: None
    monkeypatch.setitem(sys.modules, "sentry_sdk", fake_sdk)

    sentry._install_shutdown_handlers()
    handler = restored[0][1]
    handler(signal.SIGTERM, None)

    assert (signal.SIGTERM, signal.SIG_DFL) in restored
    assert raised == [(sentry.os.getpid(), signal.SIGTERM)]


def test_elog_reaches_sentry_as_an_event_with_breadcrumbs(monkeypatch):
    """The log helpers log through `logging` (no own console logger): the LoggingIntegration
    that init_sentry sets up turns elog into an event and ilog/wlog into breadcrumbs."""
    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration
    from sentry_sdk.transport import Transport

    from progeo.helper.basics import elog, ilog, wlog

    events = []

    class CaptureTransport(Transport):
        def capture_envelope(self, envelope):
            event = envelope.get_event()
            if event is not None:
                events.append(event)

    real_init = sentry_sdk.init

    def init(**options):
        # Only the logging integration - Django/Celery/Redis would patch those libraries for
        # the rest of the test run.
        options["integrations"] = [i for i in options["integrations"] if isinstance(i, LoggingIntegration)]
        return real_init(**options, default_integrations=False, transport=CaptureTransport)

    monkeypatch.setenv("SENTRY_DSN", "https://public@sentry.invalid/1")
    monkeypatch.setattr(sentry_sdk, "init", init)
    monkeypatch.setattr(sentry, "_install_shutdown_handlers", lambda: None)
    monkeypatch.setattr(sentry, "_shutting_down", False)
    try:
        assert sentry.init_sentry(server_role="test") is True

        ilog("sync started", tag="[SYNC]")
        wlog("slow answer", tag="[SYNC]")
        try:
            raise ValueError("connection refused")
        except ValueError:
            elog("sync failed", tag="[SYNC]")
    finally:
        sentry_sdk.get_client().close()
        sentry_sdk.get_global_scope().set_client(None)

    (event,) = events
    assert event["logger"] == __name__
    assert event["logentry"]["message"] == "[SYNC] sync failed"
    assert event["exception"]["values"][-1]["type"] == "ValueError"
    crumbs = [crumb["message"] for crumb in event["breadcrumbs"]["values"]]
    assert "[SYNC] sync started" in crumbs and "[SYNC] slow answer" in crumbs


SECRET = "s3cr3t-value"


def test_breadcrumbs_lose_the_secrets_in_their_query_parameters():
    """requests' breadcrumbs carry the full URL and http.query - e.g. Open-Meteo's apikey."""
    crumb = {"type": "http", "category": "httplib", "data": {
        "url": "https://customer-archive-api.open-meteo.com/v1/archive",
        "http.query": f"latitude=51.2&apikey={SECRET}&hourly=temperature_2m",
        "http.method": "GET", "status_code": 403}}
    cleaned = sentry._before_breadcrumb(crumb, {})
    assert SECRET not in str(cleaned)
    assert cleaned["data"]["http.query"] == "latitude=51.2&apikey=***&hourly=temperature_2m"
    assert cleaned["data"]["status_code"] == 403
    for name in ("api_key", "key", "token", "APIKEY"):
        assert SECRET not in sentry.scrub_secrets(f"https://x.progeo.com/a?b=1&{name}={SECRET}#top")
    assert sentry.scrub_secrets("monkey=banana&keyring=1") == "monkey=banana&keyring=1"  # only whole names


def test_before_send_cleans_the_breadcrumbs_of_an_event(monkeypatch):
    monkeypatch.setattr(sentry, "_shutting_down", False)
    event = {"message": "boom", "breadcrumbs": {"values": [
        {"category": "httplib", "data": {"url": f"https://api.progeo.com/x?apikey={SECRET}"}},
        {"category": "log", "message": f"GET /v1/archive?key={SECRET} failed"}]}}
    assert SECRET not in str(sentry._before_send(event, {}))
    assert SECRET not in str(sentry._before_send({"message": "boom", "breadcrumbs": [
        {"message": f"token={SECRET}"}]}, {}))
