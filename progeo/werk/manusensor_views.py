"""The manuSensor app's endpoints (werk/manusensor.py, SPEC.md section 5 of
progeo-manusensor). Every error is {"fehler", "meldung"[, "feld"]}, as the
app reads it - not the {"success", "reason"} of the other views.

- GET  /v1/werk/baustelle/<projekt>/sensor/<sensor>/   (or .../sensor/?tag_uid=)
- GET  /v1/werk/baustelle/<projekt>/sensor/   every factory sensor of the project
- POST /v1/werk/baustelle/<projekt>/messungen
  module_manusensor_enabled and access to the location of the project number;
  staff/superusers also a project with factory sensors but no location yet.
- GET  /v1/werk/projekte/   the projects with factory sensors whose location
  the user may open - module_manusensor_enabled, the same location access
  (staff/superusers: every project with factory sensors).
- POST /v1/werk/sensoren/   the factory values (factory app) - factory accounts.
- GET  /v1/werk/sensoren/   the staff page (/staff/sensors/) - factory accounts.
- GET  /v1/werk/sensoren/airtable/             projects to import (staff)
- GET  /v1/werk/sensoren/airtable/<projekt>/   preview of the import (staff)
- POST /v1/werk/sensoren/airtable/<projekt>/   import "dm Sensoren" (staff)
- GET  /v1/werk/auftraege/[<ID>/]   the dm production orders from Airtable
  (werk/dm_orders.py) - factory accounts.
- POST /v1/werk/modul-login/   the QR code on a measuring module: JWT pair
  and the module reserved (werk/module_access.py) - no login needed.
- GET/POST /v1/werk/module/<modul>/reservierung/   who holds the module;
  reserve (renew), take over, give back - the app's permission.
- GET/POST /v1/werk/modul-codes/, POST .../<pk>/widerrufen/   the modules'
  QR codes (staff page /staff/messmodule/) - staff.
Factory accounts: staff, superuser or group "Werk" (werk/werk_users.py).
"""

from rest_framework.authentication import SessionAuthentication
from rest_framework.exceptions import AuthenticationFailed, NotAuthenticated, ParseError
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import has_module_permissions
from progeo.helper.location_access import is_staff_admin
from progeo.werk import airtable_dm_sensors, dm_orders, manusensor, module_access, production
from progeo.werk.common import ManuSensorError, invalid
from progeo.werk.werk_users import is_factory_user

PERMISSION = "module_manusensor_enabled"


def _error(error: ManuSensorError):
    return Response(error.body(), status=error.status)


def _staff(user):
    return user.is_staff or user.is_superuser


# docs/specs/fertigung.md 1a: staff, superuser or group "Werk".
_factory = is_factory_user


class _ManuSensorView(APIView):
    """Every error in the app's format: a ManuSensorError raised anywhere in a
    handler, and DRF's own (bad token, broken JSON) - not {"detail"}."""

    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    # Checked in check_user - the answers must be the app's error format.
    permission_classes = []

    def handle_exception(self, exc):
        if isinstance(exc, ManuSensorError):
            return _error(exc)
        if isinstance(exc, (NotAuthenticated, AuthenticationFailed)):
            return _error(ManuSensorError(401, "nicht_angemeldet", "Bitte anmelden."))
        if isinstance(exc, ParseError):
            return _error(ManuSensorError(400, "ungueltig", "Kein gültiges JSON."))
        return super().handle_exception(exc)

    @staticmethod
    def check_user(request, allowed):
        user = getattr(request, "user", None)
        if not getattr(user, "is_authenticated", False):
            raise ManuSensorError(401, "nicht_angemeldet", "Bitte anmelden.")
        if not allowed(user):
            raise ManuSensorError(403, "keine_berechtigung", "Keine Berechtigung für die manuSensor-App.")
        return user

    @classmethod
    def check_app_user(cls, request):
        """Signed in with the app's permission (staff always)."""
        return cls.check_user(request, lambda user: has_module_permissions(user, PERMISSION))

    def location_of(self, request, projekt):
        """The user's location with project number `projekt` (as the portal
        finds it - every account of the user, staff any), else 404. Staff
        and superusers may also use a project that has factory sensors but no
        location yet (bands are produced and laid before the project gets
        one): then the location is None and measurements keep location_pk
        empty."""
        from progeo.v1.viewsets.locations_viewset import LocationViewSet

        user = self.check_app_user(request)
        project_id = manusensor.parse_project(projekt)
        location = None
        if project_id is not None:
            location, _account = LocationViewSet._find_location(request, project_id=project_id)
            if location is None and is_staff_admin(user) and manusensor.has_factory_sensors(project_id):
                return project_id, None
        if location is None:
            raise ManuSensorError(404, "projekt_unbekannt", f"Projekt {projekt} nicht gefunden.")
        return project_id, location


def _project_number(projekt):
    project_id = manusensor.parse_project(projekt)
    if not project_id:
        raise invalid("projekt", "Projektnummer ist keine Zahl.")
    return project_id


class ManuSensorSensorView(_ManuSensorView):
    """The factory values of a sensor: by its number or its tag (B2: does it
    belong to the project? R_Werk to show). With neither: every factory
    sensor of the project with its newest site measurement (the app's list)."""

    def get(self, request, projekt, sensor=None):
        project_id, _location = self.location_of(request, projekt)
        if sensor is not None:
            number = manusensor.normalize_sensor(sensor)
            factory = manusensor.find_factory_sensor(project_id, sensor=number) if number else None
        elif "tag_uid" in request.query_params:
            tag_uid = manusensor.normalize_tag_uid(request.query_params.get("tag_uid"))
            if tag_uid is None:
                raise invalid("tag_uid", "Tag-UID muss Hex sein (8-20 Zeichen).")
            factory = manusensor.find_factory_sensor(project_id, tag_uid=tag_uid)
        else:
            return Response(manusensor.project_sensors(project_id))
        if factory is None:
            raise ManuSensorError(404, "sensor_unbekannt", "Sensor nicht im Projekt")
        return Response(manusensor.sensor_info(factory))


class ManuSensorMeasurementsView(_ManuSensorView):
    """A site measurement: 201 stored, 200 the same one again (same answer),
    409 its mess_id with other content, 422 invalid."""

    def post(self, request, projekt):
        project_id, location = self.location_of(request, projekt)
        measurement, created = manusensor.record_measurement(request.data, project_id, location, request.user)
        return Response(manusensor.answer(measurement), status=201 if created else 200)


class ManuSensorProjectsView(_ManuSensorView):
    """The app's project picker: every project with factory sensors whose
    location the user may open (found as location_of finds it) - its number,
    the location's name, its sensors and how many of them were measured on
    site. Staff and superusers get every project with factory sensors, those
    without a location yet without a name."""

    def get(self, request):
        from progeo.v1.viewsets.locations_viewset import LocationViewSet

        user = self.check_app_user(request)
        counts = manusensor.project_counts()
        locations = LocationViewSet._find_project_locations(request, counts)
        every = is_staff_admin(user)
        return Response({"projekte": [
            {"projekt": str(project_id),
             "name": (locations[project_id].name or None) if project_id in locations else None,
             "sensoren": sensors, "gemessen": measured}
            for project_id, (sensors, measured) in counts.items() if every or project_id in locations
        ]})


class FactorySensorsView(_ManuSensorView):
    """POST - the factory app: {"sensoren": [{projekt, sensor, band, tag_uid,
    r_werk_ohm, gemessen_am}]} - created or updated, all or none.
    GET - the staff page (/staff/sensors/): the sensors with their newest site
    measurement, the measurements without factory values, the counts
    (?projekt= only that project)."""

    def get(self, request):
        # The app's users have its permission, not a factory account:
        # tell them what the page needs instead of "no permission for the app".
        user = self.check_user(request, lambda u: _factory(u) or has_module_permissions(u, PERMISSION))
        if not _factory(user):
            raise ManuSensorError(403, "nur_mitarbeiter", "Nur für ProGeo-Mitarbeiter (Seite /staff/sensors/).")
        project = request.query_params.get("projekt")
        return Response(manusensor.staff_overview(_project_number(project) if project else None))

    def post(self, request):
        user = self.check_user(request, _factory)
        data = request.data if isinstance(request.data, dict) else {}
        return Response(manusensor.store_factory_sensors(data.get("sensoren"), user=user))


class DmOrdersView(_ManuSensorView):
    """The dm production orders ("PA: dm" in Airtable, werk/dm_orders.py) -
    factory accounts. ?status= "zu Produzieren" (default), "Produziert", "alle"."""

    def get(self, request):
        self.check_user(request, _factory)
        status = dm_orders.parse_status(request.query_params.get("status"))
        return Response(production.augment_list(dm_orders.orders(status)))


class DmOrderView(_ManuSensorView):
    """One dm production order (its ID or Airtable record id) with its sensors."""

    def get(self, request, auftrag):
        self.check_user(request, _factory)
        return Response(dm_orders.order_detail(auftrag))


class DmSensorProjectsView(_ManuSensorView):
    """The staff page's Airtable import: the projects with production orders
    in Airtable (werk/airtable_dm_sensors.py)."""

    def get(self, request):
        self.check_user(request, _staff)
        return Response(airtable_dm_sensors.projects())


class DmSensorImportView(_ManuSensorView):
    """GET - what importing the "dm Sensoren" rows of the project would do;
    POST - import them (reads Airtable again, all or none)."""

    def get(self, request, projekt):
        self.check_user(request, _staff)
        return Response(airtable_dm_sensors.preview(_project_number(projekt)))

    def post(self, request, projekt):
        user = self.check_user(request, _staff)
        return Response(airtable_dm_sensors.import_project(_project_number(projekt), user=user))


class FactorySensorMeasurementsView(_ManuSensorView):
    """The staff page: the site measurements of one factory sensor."""

    def get(self, request, pk):
        self.check_user(request, _factory)
        return Response(manusensor.sensor_history(pk))


# ---------------------------------------------------------------------------- measuring modules

class ModuleLoginThrottle(SimpleRateThrottle):
    """Per client IP - a crew on site may share one (mobile network)."""

    scope = "module_qr_login"
    rate = "60/hour"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class ModuleLoginView(_ManuSensorView):
    """POST {token} - the QR code on a module (/manusensor/qr/#<token>): the
    user's JWT pair and the module, reserved for them - or, held by a
    colleague, who holds it ("reservierung" with eigene false: the page
    offers to take it over). 400 code_ungueltig: unknown, revoked, or its
    account may no longer use codes (module_access.code_problem)."""

    authentication_classes = []
    throttle_classes = [ModuleLoginThrottle]

    def post(self, request):
        from django.utils import timezone

        from progeo.v1.viewsets.access_viewset import _token_pair

        data = request.data if isinstance(request.data, dict) else {}
        result = module_access.login(str(data.get("token") or ""))
        if result is None:
            raise ManuSensorError(400, "code_ungueltig", "Dieser QR-Code ist nicht (mehr) gültig.")
        user, code = result
        user.last_login = timezone.now()
        user.save(update_fields=["last_login"])
        try:
            reservation = module_access.reserve(code.device_id, user)
        except ManuSensorError as exc:
            if exc.code != "modul_belegt":
                raise
            reservation = exc.extra["reservierung"]
        return Response({**_token_pair(user), "modul": code.device_id, "reservierung": reservation})


RESERVATION_ACTIONS = ("reservieren", "uebernehmen", "freigeben")


class ModuleReservationView(_ManuSensorView):
    """GET - who holds module <modul> (module_access.state). POST {"aktion":
    "reservieren" (default - again: renews it, the page's heartbeat) |
    "uebernehmen" (from a colleague) | "freigeben"} - its state; held by a
    colleague: 409 modul_belegt with "reservierung"."""

    def get(self, request, modul):
        user = self.check_app_user(request)
        return Response(module_access.status(module_access.device_id_or_422(modul), user))

    def post(self, request, modul):
        user = self.check_app_user(request)
        device_id = module_access.device_id_or_422(modul)
        data = request.data if isinstance(request.data, dict) else {}
        action = data.get("aktion") or "reservieren"
        if action not in RESERVATION_ACTIONS:
            raise invalid("aktion", "aktion: reservieren, uebernehmen oder freigeben.")
        if action == "freigeben":
            module_access.release(device_id, user)
            return Response(module_access.status(device_id, user))
        return Response(module_access.reserve(device_id, user, take_over=action == "uebernehmen"))


class ModuleCodesView(_ManuSensorView):
    """The staff page's QR codes of the modules (/staff/messmodule/).
    GET - the active codes and who may get one. POST {benutzer (user id),
    modul, bezeichnung} - a new code (the module's old one is revoked): its
    row with the URL and the QR image - the only time the token is shown."""

    def get(self, request):
        self.check_user(request, _staff)
        return Response({"codes": module_access.code_rows(), "benutzer": module_access.candidates()})

    def post(self, request):
        from django.contrib.auth.models import User

        from progeo.helper.matrix_accounts import qr_data_uri

        staff = self.check_user(request, _staff)
        data = request.data if isinstance(request.data, dict) else {}
        device_id = module_access.device_id_or_422(data.get("modul"))
        try:
            user = User.objects.get(pk=int(data.get("benutzer")))
        except (TypeError, ValueError, User.DoesNotExist):
            raise invalid("benutzer", "Benutzer nicht gefunden.") from None
        code, token = module_access.create_code(user, device_id, created_by=staff, label=data.get("bezeichnung"))
        url = module_access.qr_url(token)
        return Response({**module_access.code_row(code), "url": url, "qr": qr_data_uri(url)}, status=201)


class MeasuringModulesView(_ManuSensorView):
    """The inventory of the measuring modules (werk/modules.py), staff page
    /staff/messmodule/. GET - every module with its use. POST {modul, name,
    hardware, einsatz, notizen} - a module added before its first use."""

    def get(self, request):
        from progeo.werk import modules

        self.check_user(request, _staff)
        return Response(modules.module_rows())

    def post(self, request):
        from progeo.werk import modules

        staff = self.check_user(request, _staff)
        return Response(modules.create(request.data, staff), status=201)


class MeasuringModuleView(_ManuSensorView):
    """PATCH {name, hardware, einsatz, notizen, ausgemustert} - the module's row."""

    def patch(self, request, modul):
        from progeo.werk import modules

        self.check_user(request, _staff)
        return Response(modules.update(modules.device_id_or_422(modul), request.data))


class ModuleCodeRevokeView(_ManuSensorView):
    """POST - revokes a QR code (the sticker no longer logs in)."""

    def post(self, request, pk):
        self.check_user(request, _staff)
        if not module_access.revoke_code(pk):
            raise ManuSensorError(404, "code_unbekannt", "QR-Code nicht gefunden oder schon widerrufen.")
        return Response({"widerrufen": True})
