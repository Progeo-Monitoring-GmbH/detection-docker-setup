"""The WhatsApp Cloud API webhook (helper/whatsapp_webhook.py) - public, Meta calls it:

  GET  /api/whatsapp/webhook/?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
  POST /api/whatsapp/webhook/   events, header X-Hub-Signature-256

A plain Django view, not DRF: the signature covers the raw body, and nothing
of the request may be parsed or changed before it is checked.
"""
import json

from django.http import HttpResponse, HttpResponseForbidden
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods

from progeo.helper import whatsapp_webhook
from progeo.helper.basics import elog, wlog


@csrf_exempt
@require_http_methods(["GET", "POST"])
def whatsapp_webhook_view(request):
    if request.method == "GET":
        challenge = whatsapp_webhook.verify_subscription(request.GET)
        if challenge is None:
            wlog("WhatsApp webhook verification refused (wrong or no verify token)", tag="[WHATSAPP]")
            return HttpResponseForbidden()
        return HttpResponse(challenge, content_type="text/plain")

    raw = request.body  # Django's DATA_UPLOAD_MAX_MEMORY_SIZE caps it
    if not whatsapp_webhook.valid_signature(raw, request.headers.get("X-Hub-Signature-256")):
        wlog("WhatsApp webhook post refused: missing or wrong signature", tag="[WHATSAPP]")
        return HttpResponseForbidden()
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return HttpResponse(status=400)
    try:
        whatsapp_webhook.handle(payload)
    except Exception as exc:  # noqa: BLE001 - answer 500: Meta retries the post later
        elog(f"WhatsApp webhook post failed: {exc!r}", tag="[WHATSAPP]")
        return HttpResponse(status=500)
    return HttpResponse(status=200)
