from rest_framework.decorators import action
from rest_framework.response import Response

from progeo.decorator import require_module_permissions
from progeo.helper import help_requests
from progeo.helper.basics import RequestFailed, RequestSuccess


class LocationHelpMixin:
    """"Analyse durch ProGeo anfordern" of the status page (helper/
    help_requests.py) - for every user who may open the location (customers
    included). The location lookup (_location) is the viewset's."""

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path="help-request", methods=["GET", "POST"])
    def help_request(self, request, pk=None, *args, **kwargs):
        """GET: {open, request} - whether ProGeo already works on the project
        (an open escalation) and, for a customer's escalation, its state:
        {status: in_progress | waiting | closed, requested_at, closed_at,
        last_reply: {text, at} | null} (help_requests.customer_status) -
        never internal comments, assignees or staff names.
        POST {text, view_state?}: the message (required, at most
        help_requests.MESSAGE_MAX characters) as a new escalation of the
        project - or added to its open one - with the status page's view
        (escalation_viewset.clean_view_state; an unusable one is dropped);
        the ProGeo team gets a mail. Returns {id, created} only - customers
        can't read escalations. At most REQUESTS_PER_WINDOW per user and hour."""
        from progeo.v1.viewsets.escalation_viewset import clean_view_state

        location, _account = self._location(request, pk)
        main = help_requests.main_location(location)
        if request.method == "GET":
            if main is None:
                return RequestSuccess({"open": False, "request": None})
            return RequestSuccess({
                "open": help_requests.open_escalation(main) is not None,
                # The customer escalation's state and the latest text sent to
                # the customer - nothing internal (helper/help_requests.py).
                "request": help_requests.customer_status(main),
            })
        if main is None:
            return RequestFailed({"reason": "Requests are not available for this location"})

        data = request.data if hasattr(request.data, "get") else {}
        text = data.get("text")
        if not isinstance(text, str) or not text.strip():
            return RequestFailed({"reason": "text required"})
        text = text.strip()
        if len(text) > help_requests.MESSAGE_MAX:
            return RequestFailed({"reason": f"text is limited to {help_requests.MESSAGE_MAX} characters"})
        view_state, view_error = clean_view_state(data.get("view_state"))
        if view_error:
            view_state = None
        if help_requests.rate_limited(request.user):
            return Response({"success": False, "reason": "Too many requests - please try again later"}, status=429)

        escalation, created = help_requests.submit(main, request.user, text, view_state)
        help_requests.notify_team(escalation, main, request.user, text, created)
        return RequestSuccess({"id": escalation.pk, "created": created})
