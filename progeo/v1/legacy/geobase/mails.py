"""The mails of the GeobaseWEB scripts, sent through the portal's mail path
(helper/emailhelper.send_mail: SMTP config, outbound guard, EMail log)
instead of PHPMailer with a password in the script.

- ack_<st>.php:  "Geologger <station>, Auto-Messung wird gestartet." to ProGeo
- exec_<st>.php: "New database <station>" with the database zip to the
                 station's recipients (conf/email_<st>_mod.txt, nau:
                 email_nau.txt), BCC ProGeo
- stabi reply.php: the posted message - to ProGeo only (PHP: to
                 conf/reply_recipients.txt; anyone can post it, and stabi
                 sent nothing since 2019 - no relay of foreign text to them)
- imports.py:    an upload not imported as sent (implausible times, a
                 changed station structure) - a warning to ProGeo
- catch.php:     a site's folder at its limit (storage.over_limit) - a
                 warning to ProGeo

PHPMailer ran with SingleTo: every recipient got a mail of their own - so
here, one send_mail per recipient (the BCC included).

The endpoints are open (the stations can't do more), so the mails are
throttled (cache): ack once per station in ACK_MAIL_SECONDS, reply once in
REPLY_MAIL_SECONDS, exec once per station and database in EXEC_MAIL_SECONDS
- a flood of requests sends one mail, not thousands.
"""

import re
from dataclasses import dataclass, field
from html import escape

from django.conf import settings
from django.core.cache import cache

from progeo.helper.basics import wlog
from progeo.v1.legacy.geobase import storage
from progeo.v1.legacy.geobase.sites import REPLY_SUBJECT, Station

TAG = "[GEOBASE]"
CATEGORY = "geobase"
# What lname_<st>.txt may name: a database zip next to it. Anyone can upload
# lname_<st>.txt - any other name (a path: "../../.env", "/etc/passwd")
# would attach that file to the customers' mail.
DATABASE_NAME = re.compile(r"database_\d{8}_\d{6}\.zip")
ACK_MAIL_SECONDS = 10 * 60
REPLY_MAIL_SECONDS = 10 * 60
EXEC_MAIL_SECONDS = 24 * 60 * 60
# Warnings to ProGeo (import, folder limit): once a day per station / site.
WARNING_SECONDS = 24 * 60 * 60


def first_within(key: str, seconds: int) -> bool:
    """True the first time `key` comes up within `seconds` - False (throttled)
    for the repeats in that window."""
    return cache.add(f"geobase:mail:{key}", 1, seconds)


def staff_address() -> str:
    """ProGeo's recipient of the ack mails and BCC of the exec mails."""
    return getattr(settings, "GEOBASE_STAFF_EMAIL", "") or ""


def _send(recipients, subject, message, files=(), html=None) -> int:
    from progeo.helper.emailhelper import send_mail

    sent = 0
    for recipient in recipients:
        if send_mail([recipient], subject, message, list(files), html=html, category=CATEGORY) is not None:
            sent += 1
    return sent


def send_ack(station: Station, ip: str | None, now_text: str) -> int:
    staff = staff_address()
    if not staff:
        wlog(f"ack {station.code}: GEOBASE_STAFF_EMAIL not set - no mail", tag=TAG)
        return 0
    if not first_within(f"ack:{station.code}", ACK_MAIL_SECONDS):
        wlog(f"ack {station.code}: mailed within {ACK_MAIL_SECONDS}s - throttled", tag=TAG)
        return 0
    subject = f"Geologger {station.name}, Auto-Messung wird gestartet."
    message = f"{now_text}; {ip or ''}; {station.name} Messung start"
    return _send([staff], subject, message)


def exec_html(file_name: str) -> str:
    """The mail's HTML - file_name escaped (it comes from an upload)."""
    return (
        "<html>\r\n\t <head>\r\n\t <title>Data</title>\r\n\t </head>\r\n"
        "\t <body style='font-family: Arial, Helvetica, sans-serif; font-size: 12px'>\r\n"
        f"\t <p>New Database:  {escape(file_name)}</p><br>\r\n"
        "\t <br>ProGeo Monitoring Systeme und Services GmbH & Co. KG<br>\r\n"
        "\t </body>\r\n\t </html>"
    )


@dataclass
class ExecResult:
    sent: bool = False
    file_name: str | None = None
    recipients: list[str] = field(default_factory=list)
    attached: bool = False
    # This database was mailed for this station within EXEC_MAIL_SECONDS.
    throttled: bool = False
    reason: str = ""
    php_body: str = ""


def send_exec(station: Station) -> ExecResult:
    """Mail the database named in files/lname_<st>.txt. Without that file
    nothing is sent (PHP sent an empty-subject mail without attachment);
    with the zip missing the mail goes out without it, as before."""
    result = ExecResult()
    recipients_path = storage.conf_dir("Afvalzorg") / station.exec_recipients_file
    raw_recipients = storage.read_first_line(recipients_path)
    result.recipients = storage.recipients_from(recipients_path)
    # The PHP echoed its parsing as it went - kept for whoever reads it.
    body = "".join(f"<p>{entry}</p>" for entry in (raw_recipients or "").split(";"))
    if raw_recipients is None:
        body = f"Couldn't open: {station.exec_recipients_file}" + body

    lname_path = storage.upload_dir("Afvalzorg") / f"lname_{station.code}.txt"
    line = storage.read_first_line(lname_path)
    if line is None:
        result.reason = f"lname_{station.code}.txt missing"
        result.php_body = (
            body + f"Datei lname_{station.code}.txt konnte nicht geoeffnet werden!" + exec_html("") + "<br><br><br><br>"
        )
        wlog(f"exec {station.code}: {result.reason} - no mail", tag=TAG)
        return result

    file_name = line.strip()
    result.file_name = file_name
    html = exec_html(file_name)
    result.php_body = body + escape(line) + html + "<br><br><br><br>"

    files = []
    if not DATABASE_NAME.fullmatch(file_name):
        result.reason = f"lname_{station.code}.txt names no database zip"
        wlog(f"exec {station.code}: {file_name!r} is no database name - no mail", tag=TAG)
        return result
    if not first_within(f"exec:{station.code}:{file_name}", EXEC_MAIL_SECONDS):
        result.throttled = True
        result.reason = f"{file_name} was mailed within {EXEC_MAIL_SECONDS}s"
        wlog(f"exec {station.code}: {result.reason} - throttled", tag=TAG)
        return result
    if (storage.upload_dir("Afvalzorg") / file_name).is_file():
        files = [str(storage.upload_dir("Afvalzorg") / file_name)]
        result.attached = True
    else:
        wlog(f"exec {station.code}: {file_name} not found - mail without the database", tag=TAG)

    if not result.recipients:
        result.reason = f"{station.exec_recipients_file}: no recipients"
    from progeo.helper.emailhelper import html_to_text

    recipients = list(result.recipients)
    staff = staff_address()
    if staff:
        recipients.append(staff)
    sent = _send(recipients, station.exec_subject, html_to_text(html), files, html=html)
    result.sent = sent > 0
    if not result.sent and not result.reason:
        result.reason = "mail not sent"
    return result


def send_reply(message: str) -> int:
    """To ProGeo only, at most once in REPLY_MAIL_SECONDS (see the module)."""
    staff = staff_address()
    if not staff:
        wlog("stabi reply: GEOBASE_STAFF_EMAIL not set - no mail", tag=TAG)
        return 0
    if not first_within("reply", REPLY_MAIL_SECONDS):
        wlog(f"stabi reply: mailed within {REPLY_MAIL_SECONDS}s - throttled", tag=TAG)
        return 0
    return _send([staff], REPLY_SUBJECT, message)


def _send_staff_warning(key: str, subject: str, lines: list[str]) -> int:
    """A warning to ProGeo, at most once a day per `key`."""
    staff = staff_address()
    if not staff:
        wlog(f"{subject}: GEOBASE_STAFF_EMAIL not set - no mail", tag=TAG)
        return 0
    if not first_within(key, WARNING_SECONDS):
        return 0
    return _send([staff], subject, "\r\n".join(lines))


def send_import_warning(site: str, station: str, file_name: str, warnings: list[str]) -> int:
    """An upload the import did not take as sent (imports.py: times out of
    range, a station structure that changed) - once a day per station;
    every upload's warnings stay in its IMPORT event."""
    return _send_staff_warning(
        f"import:{site}:{station}",
        f"Geologger {site}/{station or '-'}: Upload nicht wie gesendet importiert",
        [f"Datei: {file_name}", "", *(f"- {warning}" for warning in warnings), "",
         "Weitere Warnungen dieser Station folgen frühestens morgen per Mail;"
         " alle stehen in den GeobaseEvents (IMPORT)."],
    )


def send_limit_warning(site: str, limit: str) -> int:
    """catch.php stores nothing more: the site's folder reached its limit
    (storage.over_limit) - once a day per site; each refused upload is a
    REJECTED event."""
    what = (f"{settings.GEOBASE_MAX_FILES} Dateien" if limit == "files"
            else f"{settings.GEOBASE_MAX_MB} MB")
    return _send_staff_warning(
        f"limit:{site}",
        f"GeobaseWEB {site}: Ordner voll ({what}) - Uploads werden verworfen",
        [f"Der Ordner {site} hat die Obergrenze von {what} erreicht (GEOBASE_MAX_FILES / GEOBASE_MAX_MB).",
         "catch.php speichert keine Uploads mehr, bis Platz ist - ein Logger, der flutet,"
         " oder ein Angriff: die Absender stehen in den GeobaseEvents (REJECTED, manage.py geobase_senders)."],
    )
