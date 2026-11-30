"""Outdoor climate of a location: hourly temperature, relative humidity and
dew point at its coordinates from Open-Meteo (helper/outdoor_climate.py).

Lives in the location's project database, like ProgeoRainEvent
(project_dbs.project_models); the measure-event detector reads it as the
main climate source (helper/measure_events/store.load_climate)."""

from django.db import models

from progeo.v1.models.locations import ProgeoLocation


class ProgeoOutdoorClimate(models.Model):
    """One hour of outdoor climate at a location. `hour` is the start of the
    hour, naive local time (Europe/Berlin) like every stored time - Open-Meteo
    is asked with timezone=Europe/Berlin."""

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="outdoor_climate")
    hour = models.DateTimeField()
    temperature = models.FloatField(null=True, blank=True, help_text="Air temperature 2 m above ground in °C")
    humidity = models.FloatField(null=True, blank=True, help_text="Relative humidity 2 m above ground in %")
    dew_point = models.FloatField(null=True, blank=True, help_text="Dew point 2 m above ground in °C")
    source = models.CharField(max_length=16, default="open-meteo")
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["location", "hour"]
        # The unique constraint's index is the (location, hour) index of the
        # range reads - a second, identical one would only slow the inserts.
        constraints = [
            models.UniqueConstraint(fields=["location", "hour"], name="progeo_outdoor_climate_location_hour"),
        ]

    def __str__(self):
        return f"Location={self.location_id} {self.hour:%Y-%m-%d %H:%M} {self.temperature} °C {self.humidity} %"
