import csv

from django.http import HttpResponse
from django.utils.decorators import method_decorator
from django.views.decorators.vary import vary_on_cookie
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication
from tablib import Dataset

from progeo.decorator import calc_runtime
from progeo.helper.basics import spreadsheet_safe, spreadsheet_safe_row
from progeo.helper.cacher import (
    cache_save,
    cache_save_and_return,
    clear_cache_pattern,
    search_cache,
    search_cache_raw,
)


class ProgeoModalViewSet(viewsets.ModelViewSet):
    authentication_classes = [JWTAuthentication, SessionAuthentication]

    # The inherited ModelViewSet writes and the table exports are staff-only:
    # serializers with fields="__all__" accept any foreign key, and nothing
    # checks a module permission. A subclass lists in customer_actions the
    # ones it guards itself (module permission, scoped queryset, checked
    # foreign keys).
    STAFF_ONLY_ACTIONS = ("create", "update", "partial_update", "destroy", "get_as_csv", "get_as_ods")
    customer_actions = ()

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        from progeo.helper.location_access import is_staff_admin

        if (
            self.action in self.STAFF_ONLY_ACTIONS
            and self.action not in self.customer_actions
            and not is_staff_admin(request.user)
        ):
            raise PermissionDenied("Staff access required")

    # retrieve/list answers are cached per path and user (DEFAULT_TIME_OUT) -
    # a write drops those of the resource, its list and every object (e.g.
    # /v1/location/*), so the change shows at once, not 15 minutes later.
    def _clear_cached_answers(self):
        path = self.request.path
        if self.kwargs.get(self.lookup_url_kwarg or self.lookup_field) is not None:
            path = path.rstrip("/").rsplit("/", 1)[0] + "/"
        clear_cache_pattern(f"{path}*")

    def perform_create(self, serializer):
        super().perform_create(serializer)
        self._clear_cached_answers()

    def perform_update(self, serializer):
        super().perform_update(serializer)
        self._clear_cached_answers()

    def perform_destroy(self, instance):
        super().perform_destroy(instance)
        self._clear_cached_answers()

    def get_queryset_ids(self, qs=None):
        if qs:
            return qs.values_list("id", flat=True)
        return self.get_queryset().values_list("id", flat=True)

    @calc_runtime
    @method_decorator(vary_on_cookie)
    def retrieve(self, request, pk=None, *args, **kwargs):
        cache_key, _cache = search_cache(request)
        if not kwargs.get("no_cache", False) and _cache:
            return _cache
        instance = self.get_object()
        serializer = self.get_serializer(instance)
        return cache_save_and_return(cache_key, serializer.data)

    @calc_runtime
    @method_decorator(vary_on_cookie)
    def list(self, request, *args, **kwargs):

        cache_key, _cache = search_cache(request)
        if not kwargs.get("no_cache", False) and _cache:
            return _cache

        queryset = self.filter_queryset(self.get_queryset())
        use_detailed_cache = kwargs.get("use_detailed_cache", False)
        db = request.account.db_name if hasattr(request, "account") else "default"
        if use_detailed_cache:
            _ids = self.get_queryset_ids(queryset)
            _result = []
            _missing = []
            for _id in _ids:
                found = search_cache_raw(f"{cache_key}{_id}/")
                if found:
                    _result.append(found)
                else:
                    _missing.append(_id)

            if len(_missing) > 0:
                _data = queryset.filter(id__in=_missing)
                serializer = self.get_serializer(_data, using=db, many=True)
                for obj in serializer.data:
                    cache_save(f"{cache_key}{obj.get('id')}/", obj)
                _result.extend(list(serializer.data))

            return Response(data=_result)

        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, using=db, many=True)
            return self.get_paginated_response(serializer.data)

        serializer = self.get_serializer(queryset, using=db, many=True)
        if use_detailed_cache:
            for obj in serializer.data:
                cache_save(f"{cache_key}{obj.get('id')}/", obj)

        return cache_save_and_return(cache_key, serializer.data)

    @action(detail=False, url_path="csv", methods=["POST"])
    def get_as_csv(self, request, *args, **kwargs):
        response = export_queryset_to_csv(self.get_queryset())
        return response

    @action(detail=False, url_path="ods", methods=["POST"])
    def get_as_ods(self, request, *args, **kwargs):
        response = queryset_to_ods(self.get_queryset())
        return response


# ==============================================================================================


def queryset_to_ods(queryset):
    # Create a tablib Dataset to hold the data
    dataset = Dataset()

    # Get the field names from the model's _meta
    fields = [field.name for field in queryset.model._meta.fields]

    # Add headers to the dataset
    dataset.headers = fields

    # Iterate through the queryset and add data rows to the dataset
    for obj in queryset:
        data_row = [spreadsheet_safe(getattr(obj, field)) for field in fields]
        dataset.append(data_row)

    # Create an ODS representation
    ods_data = dataset.export("ods")

    # Create an HttpResponse with the ODS data
    response = HttpResponse(ods_data, content_type="application/vnd.oasis.opendocument.spreadsheet")
    response["Content-Disposition"] = f'attachment; filename="{queryset.model._meta}.ods"'
    return response


def export_queryset_to_csv(queryset):
    response = HttpResponse(content_type="text/csv")
    response["Content-Disposition"] = f'attachment; filename="data-{queryset.model._meta}.csv"'

    writer = csv.writer(response)

    if queryset.exists():
        # Write header row with field names
        fields = [field.name for field in queryset.model._meta.fields]
        writer.writerow(fields)

        # Write data rows
        for row in queryset.values_list():
            writer.writerow(spreadsheet_safe_row(row))

    return response
