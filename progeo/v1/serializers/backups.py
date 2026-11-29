"""Serializer of the backups."""

from rest_framework import serializers

from progeo.helper.project_dbs import backup_project_key, database_of_backup
from progeo.v1.models import Backup
from progeo.v1.serializers.base import ProgeoBaseSerializer


class BackupSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    is_compressed = serializers.BooleanField(read_only=True)
    size = serializers.SerializerMethodField("get_size_display")
    created_at = serializers.SerializerMethodField("get_created_at_display")
    # Database the dump belongs to ("default", "4711", "unknown", ...), its
    # project (project id, "unknown", or None for non-project databases) and
    # the names of that project's locations - see helper/project_dbs.py.
    database = serializers.SerializerMethodField()
    project = serializers.SerializerMethodField()
    project_name = serializers.SerializerMethodField()

    class Meta:
        model = Backup
        fields = "__all__"

    @staticmethod
    def get_database(obj):
        return database_of_backup(obj.name)

    @staticmethod
    def get_project(obj):
        return backup_project_key(obj.name)

    def get_project_name(self, obj):
        return self.context.get("project_names", {}).get(backup_project_key(obj.name))

    @staticmethod
    def get_clazz_name(_):
        return "Backup"

    @staticmethod
    def get_size_display(obj):
        return obj.get_size()

    @staticmethod
    def get_created_at_display(obj):
        created_at = obj.get_created_at()
        return created_at.isoformat() if created_at else None
