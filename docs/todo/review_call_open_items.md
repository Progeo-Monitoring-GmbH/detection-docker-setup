# Open items from the review call

The three items still open from the change requests of the review call (the full, otherwise done
list: [../archived/monitoring-platform-feedback-tasks.md](../archived/monitoring-platform-feedback-tasks.md)).

- [ ] **Locations without GPS (data task, not UI).** About 500 locations have no position (0/0).
  The tool is ready but has not been run: `python manage.py fix_locations` (dry run by default;
  `--apply` writes, `--limit N` caps the lookups per database).
- [ ] **Status / heatmap: use the available space** *(deferred, do together with the responsive
  work)*. Less whitespace under the roof view; enlarge the heatmap to fill its container.
- [ ] **Responsive / mobile.** The UI greys out at small widths. Planned as the final step; the
  deferred layout items belong here. Partly started: phones up to 640 px get the mobile table
  columns and fullscreen plots.
