"""Shared serializers: the base class of the model serializers and the
file serializers."""

import os
from datetime import datetime

from rest_framework import serializers

from progeo.helper.basics import dlog
from progeo.v1.helper import pretty_sizeof


class EmptySerializer(serializers.Serializer):
    def create(self, validated_data):
        pass

    def update(self, instance, validated_data):
        pass


class FileSerializer(serializers.Serializer):
    path = serializers.SerializerMethodField("get_path")
    meta = serializers.SerializerMethodField("get_meta")

    def update(self, instance, validated_data):
        dlog("UPDATE", instance, validated_data, tag="[FILE]")
        return instance

    @staticmethod
    def get_path(_path):
        return _path

    @staticmethod
    def get_meta(_path):
        timestamp = os.path.getctime(_path) if os.name == "nt" else os.path.getmtime(_path)
        return {
            "name": os.path.basename(_path),
            "type": _path[_path.rindex(".") + 1:],
            "size": pretty_sizeof(os.path.getsize(_path)),
            "date": datetime.fromtimestamp(timestamp)
        }


class LogFileSerializer(serializers.Serializer):
    """Serializer for log file metadata and content."""
    file = serializers.CharField()
    path = serializers.CharField()
    size_bytes = serializers.IntegerField()
    modified_at = serializers.CharField()
    content = serializers.CharField(required=False, allow_blank=True)
    lines = serializers.IntegerField(required=False)

    def update(self, instance, validated_data):
        return instance


class ProgeoBaseSerializer(serializers.ModelSerializer):
    using = None
    _type = None

    def __init__(self, *args, skip_documents=False, **kwargs):
        self.skip_documents = skip_documents
        if "using" in kwargs:
            self.using = kwargs.get("using")
            del kwargs["using"]
        if "_type" in kwargs:
            self._type = kwargs.get("_type")
            del kwargs["_type"]
        super().__init__(*args, **kwargs)
