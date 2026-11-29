"""Serializer of the mail log (EMail)."""

from progeo.v1.models import EMail
from progeo.v1.serializers.base import ProgeoBaseSerializer


class EMailSerializer(ProgeoBaseSerializer):
    """Sent-mail log row (EMail) - one entry per send, not per recipient."""

    class Meta:
        model = EMail
        fields = ["id", "location", "created", "sent_to", "subject", "message", "sent", "error"]
