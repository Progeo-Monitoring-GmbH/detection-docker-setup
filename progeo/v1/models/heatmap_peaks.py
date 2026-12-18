"""The stored heatmap v2 maxima of a Lageplan over time
(helper/heatmap_peak_history.py, computed by helper/heatmap_peaks.py under
its REFERENCE configuration).

Lives in the location's project database, like ProgeoRainEvent
(project_dbs.project_models)."""

from django.db import models

from progeo.v1.models.locations import ProgeoLageplan, ProgeoLocation


class ProgeoHeatmapPeaks(models.Model):
    """The maxima of one plan at one time: the frame of the last
    `config["count"]` runs up to `at`, at most five maxima, highest first.
    `peaks` = [{rank, x_m, y_m, value, edge, sensor, sensor_name,
    sensor_distance, track}] - `track` follows a maximum from snapshot to
    snapshot. Snapshots of another `config_hash` (configuration, algorithm,
    plan frame, heat limitations, points or exclusions changed) are another
    history: their tracks are counted on their own."""

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="heatmap_peaks")
    lageplan = models.ForeignKey(ProgeoLageplan, on_delete=models.CASCADE, related_name="heatmap_peaks")
    # The newest run of the frame (naive local time like every stored time) and its oldest.
    at = models.DateTimeField()
    since = models.DateTimeField()
    runs = models.PositiveIntegerField(help_text="Runs the frame averages (up to the configuration's count)")
    config_hash = models.CharField(max_length=64)
    algo_version = models.PositiveSmallIntegerField()
    config = models.JSONField(default=dict)
    unit = models.CharField(max_length=8, blank=True, default="", help_text="Unit of the values: mV, or 1 with ratio")
    spacing = models.FloatField(help_text="Mean distance of the points to their nearest neighbour in m")
    notes = models.JSONField(default=dict, blank=True)
    peaks = models.JSONField(default=list, blank=True)
    # The tracks numbered up to this snapshot in its history (plan + config_hash) - the next gets this + 1.
    tracks = models.PositiveIntegerField(default=0)
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["lageplan", "at"]
        constraints = [
            models.UniqueConstraint(fields=["lageplan", "config_hash", "at"], name="progeo_heatmap_peaks_plan_hash_at"),
        ]
        indexes = [models.Index(fields=["location", "-at"], name="progeo_heatmap_peaks_loc_at")]

    def __str__(self):
        top = self.peaks[0]["value"] if self.peaks else None
        return f"Heatmap peaks plan={self.lageplan_id} {self.at:%Y-%m-%d %H:%M} n={len(self.peaks)} top={top}"
