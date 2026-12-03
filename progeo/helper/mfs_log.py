"""The MfS log (MfSLog): which request changed data, by whom, with what."""
from django.db import DEFAULT_DB_ALIAS

from progeo.helper.account_db import default_account
from progeo.helper.basics import elog
from progeo.v1.models import MfSLog

# Never in the log. "signed": a provisioning plan (provision/confirm) - Django's
# signing signs but does not encrypt, so it carries the Wi-Fi and router
# passwords and the device token readably (base64 JSON).
SECRET_KEYS = ("password", "signed", "wifi_pwd", "router_pwd", "token")


def without_secrets(data):
    """`data` without SECRET_KEYS (a new dict)."""
    return {key: value for key, value in data.items() if key not in SECRET_KEYS}


def create_MfS_log(request):
    try:
        url = request.get_full_path()
        files = []
        for file in request.FILES:
            _file = request.FILES.get(file)
            files.append({"name": str(_file)})

        if len(files):
            data = {"files": files}
        else:
            # A plain copy: request.data may be an immutable QueryDict.
            data = dict(request.data.items()) if hasattr(request.data, "items") else {}
        # Never store credentials in the audit log.
        data = without_secrets(data)

        user = getattr(request, "user", None)
        MfSLog.objects.using(DEFAULT_DB_ALIAS).create(
            # The log of every request hangs off the default account.
            account=default_account(),
            # By id, like every user reference of a logged row.
            user_id=user.pk if user is not None and user.is_authenticated else None,
            url=url,
            data=data,
        )
    except Exception as e:  # noqa: BLE001 - the MfS log must never break the request it logs
        elog("Failed Creating MfS-Log")
        elog(e)
