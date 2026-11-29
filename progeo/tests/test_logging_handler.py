"""SharedRotatingFileHandler (progeo/logging.py): errors.jsonl, written by
processes of different users (progeo: web, celery; root: cron, docker exec)."""
import io
import logging
import os
import stat
import sys
from types import SimpleNamespace
from urllib.parse import parse_qsl

import pytest

from progeo.helper import basics
from progeo.logging import (
    SHARED_FILE_MODE,
    BelowWarningFilter,
    ConsoleFormatter,
    JsonFormatter,
    SanitizeURLFilter,
    SharedRotatingFileHandler,
    SkipClientErrorsFilter,
    mask_sensitive,
    process_role,
    sanitize_query,
)

pytestmark = pytest.mark.django_db(databases=[])


def _logger(path, **options):
    handler = SharedRotatingFileHandler(str(path), **options)
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger = logging.getLogger(f"test-shared-{path}")
    logger.propagate = False
    logger.handlers = [handler]
    return logger, handler


def test_writes_and_rotates(tmp_path):
    path = tmp_path / "errors.jsonl"
    logger, handler = _logger(path, max_bytes=50, backup_count=2)
    try:
        for index in range(12):
            logger.warning("line %02d %s", index, "x" * 10)
    finally:
        handler.close()
    assert path.exists() and (tmp_path / "errors.jsonl.1").exists()
    assert path.read_text(encoding="utf-8").strip().endswith("line 11 xxxxxxxxxx")


@pytest.mark.skipif(os.name != "posix", reason="file modes")
def test_files_stay_writable_for_every_process(tmp_path):
    """Regression: a root cron job recreated errors.jsonl after a rotation
    with 0644 - the web server (progeo) then failed with Errno 13."""
    path = tmp_path / "errors.jsonl"
    old_umask = os.umask(0o022)
    try:
        logger, handler = _logger(path, max_bytes=50, backup_count=2)
        try:
            for index in range(12):
                logger.warning("line %02d %s", index, "x" * 10)
        finally:
            handler.close()
    finally:
        os.umask(old_umask)
    for name in ("errors.jsonl", "errors.jsonl.lock"):
        assert stat.S_IMODE(os.stat(tmp_path / name).st_mode) == SHARED_FILE_MODE, name


def _record(level=logging.INFO, message="message"):
    return logging.LogRecord("example", level, __file__, 42, message, (), None, func="example")


def test_sanitize_query_masks_tokens_case_insensitively_and_preserves_other_values():
    query = "token=first&foo=hello+world&TOKEN=second&empty=&token="

    assert parse_qsl(sanitize_query(query), keep_blank_values=True) == [
        ("token", "***"), ("foo", "hello world"), ("TOKEN", "***"), ("empty", ""), ("token", "***"),
    ]


def test_process_role_uses_first_two_arguments_and_falls_back(monkeypatch):
    monkeypatch.setattr(sys, "argv", [os.path.join("directory", "manage.py"), "evaluate_measurements", "--once"])
    assert process_role() == "manage.py evaluate_measurements"
    monkeypatch.setattr(sys, "argv", ["--option"])
    assert process_role() == "python"


@pytest.mark.parametrize(("level", "expected"), [
    (logging.DEBUG, True), (logging.INFO, True), (logging.WARNING, False), (logging.ERROR, False),
])
def test_below_warning_filter(level, expected):
    assert BelowWarningFilter().filter(_record(level)) is expected


@pytest.mark.parametrize(("status", "expected"), [
    (None, True), (200, True), (399, True), (400, False), (499, False), (500, True), ("404", True),
])
def test_skip_client_errors_filter(status, expected):
    record = _record()
    if status is not None:
        record.status_code = status
    assert SkipClientErrorsFilter().filter(record) is expected


def test_sanitize_url_filter_removes_secret_and_attaches_cleaned_path():
    request = SimpleNamespace(get_full_path=lambda: "/download?token=secret&file=plan.pdf")
    record = _record()
    record.request = request

    assert SanitizeURLFilter().filter(record) is True
    assert record.cleaned_path == request.cleaned_path == "/download?token=%2A%2A%2A&file=plan.pdf"
    assert "secret" not in record.cleaned_path


@pytest.mark.parametrize("request_object", [None, SimpleNamespace(), SimpleNamespace(get_full_path="not callable")])
def test_sanitize_url_filter_handles_missing_request_method(request_object):
    record = _record()
    if request_object is not None:
        record.request = request_object
    assert SanitizeURLFilter().filter(record) is True
    assert record.cleaned_path == "-"


def test_json_formatter_strips_ansi_and_includes_context(monkeypatch):
    import json

    monkeypatch.setattr(sys, "argv", ["manage.py", "task"])
    try:
        raise ValueError("invalid input")
    except ValueError:
        record = _record(logging.ERROR, "\x1b[31mFehler\x1b[0m")
        record.exc_info = sys.exc_info()
    record.cleaned_path = "/download?token=%2A%2A%2A"
    record.stack_info = "stack trace"

    data = json.loads(JsonFormatter().format(record))

    assert data["message"] == "Fehler"
    assert data["level"] == "ERROR"
    assert data["logger"] == "example"
    assert data["function"] == "example"
    assert data["location"].endswith(":42")
    assert data["process"].startswith("manage.py task (")
    assert data["path"] == record.cleaned_path
    assert "ValueError: invalid input" in data["exception"]
    assert data["stack"] == "stack trace"


def test_json_formatter_omits_optional_fields_when_not_supplied():
    import json

    data = json.loads(JsonFormatter().format(_record()))

    assert data["message"] == "message"
    assert {"path", "exception", "stack"}.isdisjoint(data)


@pytest.mark.parametrize("text, expected", [
    ("<ASGIRequest: POST '/v1/device/sample/query/?token=Cf4hqJQ4Jm9N'>", "<ASGIRequest: POST '/v1/device/sample/query/?token=***'>"),
    ("/v1/x/?a=1&TOKEN=abc&event=status", "/v1/x/?a=1&TOKEN=***&event=status"),
    ("kwargs={'token': 'abc', 'pk': 7}", "kwargs={'token': '***', 'pk': 7}"),
    ('{"token": "abc"}', '{"token": "***"}'),
    ("no secrets, tokens=3 of 5", "no secrets, tokens=3 of 5"),
])
def test_mask_sensitive_hides_token_values_in_free_text(text, expected):
    assert mask_sensitive(text) == expected


def test_calc_runtime_logs_no_token(monkeypatch, settings):
    """The [RUNTIME] line prints the request's repr - its URL carries the device token."""
    from progeo import decorator

    settings.REQUEST_RUNTIME_LOG = True
    logged = []
    monkeypatch.setattr(decorator, "ilog", lambda message, tag: logged.append((tag, message)))

    class Request:
        def __repr__(self):
            return "<ASGIRequest: POST '/v1/device/sample/query/?token=Cf4hqJQ4Jm9N'>"

    @decorator.calc_runtime
    def view(request, token=None):
        return "ok"

    assert view(Request(), token="Cf4hqJQ4Jm9N") == "ok"
    (tag, message), = logged
    assert tag == "[RUNTIME]"
    assert "Cf4hqJQ4Jm9N" not in message
    assert "token=***" in message and "'token': '***'" in message


def _timed_view():
    from progeo import decorator

    @decorator.calc_runtime
    def view(request):
        return "ok"

    return view


def test_calc_runtime_is_quiet_by_default(caplog, settings):
    settings.REQUEST_RUNTIME_LOG = False

    with caplog.at_level(logging.INFO):
        assert _timed_view()("request") == "ok"

    assert not [r for r in caplog.records if "[RUNTIME]" in r.getMessage()]


@pytest.mark.parametrize(("switch", "level", "expected"), [
    (False, logging.DEBUG, logging.DEBUG), (True, logging.INFO, logging.INFO),
])
def test_calc_runtime_logs_on_debug_or_with_the_setting(caplog, settings, switch, level, expected):
    settings.REQUEST_RUNTIME_LOG = switch

    with caplog.at_level(level):
        _timed_view()("request")

    (record,) = [r for r in caplog.records if "[RUNTIME]" in r.getMessage()]
    assert (record.name, record.levelno) == ("progeo.decorator", expected)
    assert record.getMessage().startswith("[RUNTIME] ")


# -- ConsoleFormatter ---------------------------------------------------------------------------

class _Stream(io.StringIO):
    def __init__(self, tty):
        super().__init__()
        self.tty = tty

    def isatty(self):
        super().isatty()  # ValueError once closed, like a real stream
        return self.tty


def _console_formatter(stream="stdout"):
    return ConsoleFormatter("[%(levelname)s] [%(name)s] %(cleaned_path)s %(message)s", stream=stream)


def test_console_formatter_has_no_escape_sequences_without_a_terminal(monkeypatch):
    monkeypatch.setattr(sys, "stdout", _Stream(tty=False))

    line = _console_formatter().format(_record(logging.WARNING, "[TAG] text"))

    assert line == "[WARNING] [example] - [TAG] text"
    assert "\x1b" not in line


def test_console_formatter_colours_by_level_on_a_terminal(monkeypatch):
    monkeypatch.setattr(sys, "stdout", _Stream(tty=True))

    line = _console_formatter().format(_record(logging.ERROR, "[TAG] text"))

    assert line == "\x1b[31m[ERROR] [example] - [TAG] text\x1b[0m"


def test_console_formatter_checks_its_own_stream(monkeypatch):
    monkeypatch.setattr(sys, "stdout", _Stream(tty=True))
    monkeypatch.setattr(sys, "stderr", _Stream(tty=False))

    assert "\x1b" not in _console_formatter("stderr").format(_record(logging.ERROR))


def test_console_formatter_survives_a_closed_stream(monkeypatch):
    stream = _Stream(tty=True)
    stream.close()  # isatty() of a closed stream raises ValueError
    monkeypatch.setattr(sys, "stdout", stream)

    assert _console_formatter().format(_record()) == "[INFO] [example] - message"


# -- log helpers (progeo.helper.basics) ---------------------------------------------------------

def _records(caplog):
    return [r for r in caplog.records if r.name == __name__]


@pytest.mark.parametrize(("helper", "level", "tag"), [
    ("dlog", logging.DEBUG, "[DEBUG]"),
    ("ilog", logging.INFO, "[INFO]"),
    ("okaylog", logging.INFO, "[OK]"),
    ("wlog", logging.WARNING, "[???]"),
    ("elog", logging.ERROR, "[ERROR]"),
    ("flog", logging.CRITICAL, "[FATAL]"),
])
def test_log_helpers_log_on_the_callers_logger_and_print_nothing(caplog, capsys, helper, level, tag):
    with caplog.at_level(logging.DEBUG):
        line = sys._getframe().f_lineno + 1
        getattr(basics, helper)("text", 42)

    (record,) = _records(caplog)
    assert (record.levelno, record.getMessage()) == (level, f"{tag} text 42")
    # stacklevel: module, function and line are the caller's, not the helper's.
    assert (record.module, record.funcName, record.lineno) == (
        "test_logging_handler", "test_log_helpers_log_on_the_callers_logger_and_print_nothing", line)
    assert not record.exc_info
    assert capsys.readouterr() == ("", "")


def test_log_helpers_keep_a_custom_tag_and_skip_inactive_calls(caplog):
    with caplog.at_level(logging.DEBUG):
        basics.ilog("ignored", tag="[DEMO]", active=False)
        basics.wlog("plan missing", tag="[FIRMWARE]")

    assert [r.getMessage() for r in _records(caplog)] == ["[FIRMWARE] plan missing"]


def test_elog_attaches_the_traceback_inside_except_only(caplog):
    with caplog.at_level(logging.INFO):
        try:
            raise ValueError("broken")
        except ValueError:
            basics.elog("sync failed", tag="[SYNC]")
            basics.wlog("only a warning")
        basics.elog("outside")

    error, warning, outside = _records(caplog)
    assert error.exc_info[0] is ValueError
    assert not warning.exc_info and not outside.exc_info


def test_dlog_below_the_level_does_not_format_its_arguments(caplog):
    class Expensive:
        def __str__(self):
            raise AssertionError("formatted although DEBUG is off")

    with caplog.at_level(logging.INFO):
        basics.dlog(Expensive())

    assert not _records(caplog)


def test_dlog_uses_a_given_logger(caplog):
    with caplog.at_level(logging.DEBUG):
        basics.dlog("prerun", tag="[CELERY]", logger=logging.getLogger("progeo.tasks"))

    assert [(r.name, r.getMessage()) for r in caplog.records] == [("progeo.tasks", "[CELERY] prerun")]


def test_long_messages_are_still_shortened(caplog):
    with caplog.at_level(logging.INFO):
        basics.ilog("x" * (basics.MAX_LOG_LENGTH + 10))

    (record,) = _records(caplog)
    assert record.getMessage().startswith(f"[INFO] [SHORTED len={basics.MAX_LOG_LENGTH + 10}] xxx")


# -- the handlers of LOGGING (progeo/settings.py) -----------------------------------------------

def test_production_logging_has_no_console_logger_of_its_own():
    import progeo.settings as production

    config = production.LOGGING
    assert "progeo.console" not in config["loggers"]
    assert config["root"]["level"] == production.LOG_LEVEL == config["handlers"]["stdout"]["level"]
    assert config["handlers"]["stderr"]["level"] == "WARNING"
    for name in ("default", "default_stderr"):
        assert config["formatters"][name]["()"] == "progeo.logging.ConsoleFormatter"


@pytest.fixture
def production_handlers(tmp_path, monkeypatch):
    """stdout, stderr and errors_file built from the production LOGGING (streams and file
    redirected) on this module's logger - not via dictConfig, which would close pytest's
    own handlers for the rest of the run."""
    import copy
    from logging.config import DictConfigurator

    import progeo.settings as production

    out, err = _Stream(tty=False), _Stream(tty=False)
    config = copy.deepcopy(production.LOGGING)
    config["handlers"]["stdout"]["stream"] = out
    config["handlers"]["stderr"]["stream"] = err
    config["handlers"]["errors_file"]["filename"] = str(tmp_path / "errors.jsonl")

    configurator = DictConfigurator(config)
    formatters, filters = configurator.config["formatters"], configurator.config["filters"]
    for name in list(formatters):
        formatters[name] = configurator.configure_formatter(formatters[name])
    for name in list(filters):
        filters[name] = configurator.configure_filter(filters[name])
    handlers = [configurator.configure_handler(configurator.config["handlers"][name])
                for name in ("stdout", "stderr", "errors_file")]

    # The formatters look at sys.stdout/sys.stderr: no terminal, as under supervisor.
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setattr(sys, "stderr", err)
    logger = logging.getLogger(__name__)
    monkeypatch.setattr(logger, "handlers", handlers)
    monkeypatch.setattr(logger, "propagate", False)
    old_level = logger.level
    logger.setLevel(production.LOG_LEVEL)
    try:
        yield SimpleNamespace(out=out, err=err, errors_file=tmp_path / "errors.jsonl")
    finally:
        logger.setLevel(old_level)
        for handler in handlers:
            handler.close()


def test_log_helpers_split_into_stdout_stderr_and_errors_jsonl(production_handlers):
    import json

    basics.dlog("cache created", tag="[CACHE]")
    basics.ilog("request done", tag="[RUNTIME]")
    line = sys._getframe().f_lineno + 1
    basics.wlog("no plan", tag="[DEMO]")
    basics.elog("transfer failed", tag="[TRANSFER]")

    out = production_handlers.out.getvalue().splitlines()
    err = production_handlers.err.getvalue().splitlines()
    assert len(out) == 1 and len(err) == 2
    assert out[0].endswith(f"] [INFO] [{__name__}] - [RUNTIME] request done")
    assert err[0].endswith(f"] [WARNING] [{__name__}] - [DEMO] no plan")
    assert err[1].endswith(f"] [ERROR] [{__name__}] - [TRANSFER] transfer failed")
    assert "\x1b" not in production_handlers.out.getvalue() + production_handlers.err.getvalue()

    text = production_handlers.errors_file.read_text(encoding="utf-8")
    records = [json.loads(row) for row in text.splitlines()]
    assert [(row["level"], row["logger"], row["message"]) for row in records] == [
        ("WARNING", __name__, "[DEMO] no plan"),
        ("ERROR", __name__, "[TRANSFER] transfer failed"),
    ]
    assert records[0]["location"].endswith(f"test_logging_handler.py:{line}")
