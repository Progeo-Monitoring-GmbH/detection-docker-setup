"""The display measuring modules' endpoints (ESP32S3_LCD349_Rx,
docs/specs/messmodul_lcd349.md) - errors as in the manuSensor app
({"fehler", "meldung"[, "feld"]}, manusensor_views._ManuSensorView).

Staff (the page /staff/messmodule/):
- GET/POST /v1/werk/modul-konfig/, PATCH /v1/werk/modul-konfig/<id>/
- GET /v1/werk/lcd349/firmware/, GET /v1/werk/lcd349/firmware/<bundle>/
- POST /v1/werk/messmodule/<modul>/flash/, POST .../flash/<id>/ergebnis/
- GET /v1/werk/messmodule/<modul>/verlauf/
The module itself (its token, no login):
- POST /v1/werk/messmodule/<modul>/messungen
"""

from django.http import FileResponse
from rest_framework.parsers import JSONParser
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from progeo.werk import module_configs, module_uploads
from progeo.werk.common import ManuSensorError
from progeo.werk.manusensor_views import _ManuSensorView, _staff
from progeo.werk.modules import device_id_or_422


class ModuleConfigsView(_ManuSensorView):
    """GET - every configuration (network names, never passwords). POST
    {name, einsatz, notizen, wlan: [{ssid, pwd}]} - a new one."""

    def get(self, request):
        self.check_user(request, _staff)
        return Response(module_configs.template_rows())

    def post(self, request):
        user = self.check_user(request, _staff)
        return Response(module_configs.create_template(request.data, user), status=201)


class ModuleConfigView(_ManuSensorView):
    """PATCH {name, einsatz, notizen, wlan, archiviert} - the fields present;
    a network without pwd keeps its password."""

    def patch(self, request, pk):
        user = self.check_user(request, _staff)
        return Response(module_configs.update_template(int(pk), request.data, user))


class ModuleFirmwareListView(_ManuSensorView):
    """GET - the display modules' firmware bundles (with size, sha256, sig)."""

    def get(self, request):
        self.check_user(request, _staff)
        return Response(module_configs.firmware_bundles())


class ModuleFirmwareFileView(_ManuSensorView):
    """GET - the bundle's zip (the flasher checks sha256 and signature)."""

    def get(self, request, bundle):
        self.check_user(request, _staff)
        path, name = module_configs.bundle_file(bundle)
        response = FileResponse(open(path, "rb"), content_type="application/zip", as_attachment=True,  # noqa: SIM115 - FileResponse closes it
                                filename=name)
        response["Cache-Control"] = "private, max-age=3600"
        return response


class ModuleFlashView(_ManuSensorView):
    """POST {konfig, bundle} - start flashing <modul>: the config line for the module (with its new token)."""

    def post(self, request, modul):
        user = self.check_user(request, _staff)
        return Response(module_configs.flash_start(device_id_or_422(modul), request.data, user), status=201)


class ModuleFlashResultView(_ManuSensorView):
    """POST {ok, fehler, fw} - how the flash ended."""

    def post(self, request, modul, flash):
        self.check_user(request, _staff)
        return Response(module_configs.flash_finish(device_id_or_422(modul), int(flash), request.data))


class ModuleHistoryView(_ManuSensorView):
    """GET - the module's newest uploads, flashes and active tokens."""

    def get(self, request, modul):
        self.check_user(request, _staff)
        return Response(module_configs.history(device_id_or_422(modul)))


class ModuleUploadThrottle(SimpleRateThrottle):
    """Per client IP: a module empties its queue as fast as the answers come
    (several modules may share an office line); 429 makes it wait 30 s."""

    scope = "module_upload"
    rate = "3000/hour"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class ModuleUploadView(_ManuSensorView):
    """POST - one measurement of the module, authenticated by its token
    (module_uploads.py). No login: the module has none."""

    authentication_classes = []
    parser_classes = [JSONParser]
    throttle_classes = [ModuleUploadThrottle]

    def post(self, request, modul):
        device_id = device_id_or_422(modul)
        if len(request.body) > module_uploads.MAX_BODY_BYTES:
            raise ManuSensorError(413, "zu_gross", "Eine Messung je POST, höchstens 4 KB.")
        answer, status = module_uploads.store(request, device_id, request.data)
        return Response(answer, status=status)
