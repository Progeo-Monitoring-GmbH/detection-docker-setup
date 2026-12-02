"""Who sends to the GeobaseWEB endpoints - the basis for locking them down
(nginx: an IP allowlist per site, Basic Auth again):

    manage.py geobase_senders             the last 30 days
    manage.py geobase_senders --days 90

Per site and station: every client IP with its number of requests, first and
last time, and the Basic Auth user names it sent (GeobaseEvent.remote_ip,
detail.auth_user - "-" = no Authorization header). Rejected requests are
listed too: a station whose uploads were refused still shows up.
"""

from collections import defaultdict
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.db.models import Count, Max, Min
from django.utils import timezone

from progeo.v1.models import GeobaseEvent


class Command(BaseCommand):
    help = "List the clients of the GeobaseWEB endpoints (IPs, Basic Auth users) per site."

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=30)

    def handle(self, *args, **options):
        since = timezone.now() - timedelta(days=options["days"])
        events = GeobaseEvent.objects.using("default").filter(created__gte=since).exclude(kind=GeobaseEvent.Kind.IMPORT)
        rows = (events.values("site", "station", "remote_ip")
                .annotate(requests=Count("id"), first=Min("created"), last=Max("created"))
                .order_by("site", "station", "-requests"))
        users = defaultdict(set)
        for site, station, ip, user in events.values_list("site", "station", "remote_ip", "detail__auth_user").distinct():
            users[(site, station, ip)].add("-" if user is None else (user or "(not basic)"))

        current = None
        for row in rows:
            key = (row["site"], row["station"])
            if key != current:
                current = key
                self.stdout.write(f"\n{row['site']}/{row['station'] or '-'}")
            names = ", ".join(sorted(users[(row["site"], row["station"], row["remote_ip"])]))
            self.stdout.write(
                f"  {row['remote_ip'] or '?':<40} {row['requests']:>6}x  "
                f"{row['first']:%d.%m.%Y} - {row['last']:%d.%m.%Y %H:%M}  auth: {names}"
            )
        if current is None:
            self.stdout.write(f"No requests in the last {options['days']} days.")
