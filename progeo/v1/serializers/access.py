"""Serializer of the access rules (ProgeoAccess)."""

from rest_framework import serializers

from progeo.v1.models import ProgeoAccess
from progeo.v1.serializers.base import ProgeoBaseSerializer


class ProgeoAccessSerializer(ProgeoBaseSerializer):
    """A notification access rule (ProgeoAccess) for a location."""

    user_name = serializers.CharField(source="user.username", read_only=True)
    user_email = serializers.EmailField(source="user.email", read_only=True, allow_null=True)
    transport_unpacked = serializers.SerializerMethodField("get_transport_unpacked")
    type_unpacked = serializers.SerializerMethodField("get_type_unpacked")
    # Lets the frontend split customer (Rechte) vs ProGeo staff (Objektleitung)
    # rows from the same /access/ response instead of needing a second endpoint.
    is_staff = serializers.BooleanField(source="user.is_staff", read_only=True, default=False)

    class Meta:
        model = ProgeoAccess
        fields = [
            "id",
            "location",
            "user",
            "user_name",
            "user_email",
            "is_staff",
            "objektleitung",
            "site_photos",
            "transport",
            "type",
            "transport_unpacked",
            "type_unpacked",
        ]

    @staticmethod
    def get_transport_unpacked(obj):
        return obj.unpack_transport()

    @staticmethod
    def get_type_unpacked(obj):
        return obj.unpack_type()
