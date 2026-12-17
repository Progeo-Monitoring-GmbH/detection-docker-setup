# Dragino NB-IoT sensors

The Dragino PS-NB sensors (smartex io point sensors, the dm-Dragino) send over NB-IoT through the 1NCE platform. The old system's receiver (legacyPro `dragino/dragino.php`) logs every packet to `dragino.txt`. The portal imports that log for **every project**. A registry, not IMEI lists in code, decides where a sensor's values go. Staff manage the sensors on **Staff → Dragino sensors** (`/staff/dragino/`) or with `manage.py dragino`.

Code:

- [progeo/helper/dragino_registry.py](../progeo/helper/dragino_registry.py) (registry)
- [progeo/helper/dragino_log.py](../progeo/helper/dragino_log.py) (reading the log)
- [progeo/helper/dragino_ingest.py](../progeo/helper/dragino_ingest.py) (import)
- [progeo/helper/dragino_convert.py](../progeo/helper/dragino_convert.py) (conversion)
- [progeo/helper/dragino_onboarding.py](../progeo/helper/dragino_onboarding.py) (production list)
- [progeo/helper/dragino_alarms.py](../progeo/helper/dragino_alarms.py) (alarms, health mail)
- [progeo/helper/dragino_compare.py](../progeo/helper/dragino_compare.py) (parallel-run checks)
- [progeo/v1/legacy/dragino.py](../progeo/v1/legacy/dragino.py) (receiver `/dragino/dragino.php`)
- [progeo/v1/viewsets/dragino_viewset.py](../progeo/v1/viewsets/dragino_viewset.py) (API)
- [progeo/management/commands/dragino.py](../progeo/management/commands/dragino.py) (command)
- [frontend/src/main/staff/DraginoSensorsView.tsx](../frontend/src/main/staff/DraginoSensorsView.tsx) (staff page)
- tests in `progeo/tests/test_dragino_*.py`

## Data path

```
sensor --NB-IoT--> 1NCE --HTTP POST--> legacyPro dragino.php --appends--> dragino.txt (+ dragino_old.txt after rotation)
                                                                              |
                          portal: import_dragino_log every 10 min (read the appended part only)
                                                                              |
                                      registry: IMEI -> location, measuring point, sensor type
```

### Receiver in the portal

The portal also answers the old receiver's path itself: `POST https://api.progeo.com/dragino/dragino.php?data_dragino=122` (also plain http, no redirect). Each packet is stored right away, the same way as the log import ([progeo/v1/legacy/dragino.py](../progeo/v1/legacy/dragino.py)):

```
sensor --NB-IoT--> 1NCE --HTTP POST--> portal /dragino/dragino.php --> registry --> measuring point (or placeholder)
                                                     |
                                                     +--appends--> media/dragino/dragino.txt (DRAGINO_RECEIVER_LOG)
```

- No authentication, like the old script. nginx passes the path before its `*.php` scanner block ([docker/nginx/snippets/dragino.conf](../docker/nginx/snippets/dragino.conf)).
- Answers: 200 for a stored packet and for platform messages without telemetry; 400 for a body that is no JSON; 500 when the packet could not be stored, so the platform sends it again.
- A packet that also arrives through `dragino.txt` or the IMEI endpoint is stored once.
- Every request is appended to `DRAGINO_RECEIVER_LOG` in the format of `dragino.txt`. `dragino sync --source <that file> --apply` imports it again.

To switch over, set the 1NCE data streamer's URL to the portal. The log import of `data-progeo.net` can keep running; it then finds nothing new.

The sensor's clock runs in **UTC**. Every datalog value ("1".."8" of a packet) is stored at its own time. A value that two packets carry is stored once (per device and time).

## Registry

The registry is SystemConfig `dragino_sensors`: one entry per IMEI and validity period. An entry holds the location, label, sensor type (`io_point` / `dm_dragino`), measuring point (`sensor_order`), divider, firmware and ICCID. It can also hold its own wetness threshold `wet_threshold_ma`. The device password (column PW of the production lists) is never read or stored.

- **Register**: when one IMEI is registered, the data it sent before is moved to its measuring point (`reprocess`).
- **Swap** (`replace <old> <new> --since`): the new IMEI continues at the same measuring point on the same device, and the history stays. The old IMEI's packets after `since` are "outside validity" and are not stored.
- **Not registered**: the packets are kept unconverted on a placeholder device. The staff page lists them as unassigned.

## Onboarding: production list

The production list, "Nummerierung Smartex IO Punktsensoren-&lt;project&gt;.xlsx" or a CSV, is uploaded on the staff page or via `dragino import-list <file> --location <id>`. The upload first shows a preview with one status per row:

- new
- changed
- unchanged
- conflict: the IMEI is at another location, or the point is taken; two devices swapped between points are offered as a swap
- invalid

Only new and changed rows are registered.

## Alarms

| What | Rule | Setting |
| --- | --- | --- |
| Wetness (io point) | IDC above the threshold → `ProgeoAlarm` at the measuring point, through the normal escalation. The next dry value ends it. Evaluated on import; the hourly alarm evaluation skips these sensors. | `DRAGINO_WET_THRESHOLD_MA` (1.0 mA; dry sensors leak ≤ 0.5 mA, wet ones sent 4–21 mA) |
| Silent | They send every 12 h and often skip one or two. Shown as offline after 48 h; offline case (mails, [notifications.md](notifications.md)) after 72 h. | `DRAGINO_SILENT_HINT_HOURS`, `DRAGINO_SILENT_ALARM_HOURS` |
| Battery | Below 3.40 V: a chip in the device list and a warning on the staff page (normal 3.45–3.67 V). | `DRAGINO_BATTERY_LOW_V` |
| Health mail | Daily at 09:20 to staff. It lists only new warnings (low battery, silent). | — |

The dm-Dragino keeps the normal resistance evaluation.

## Checks for the parallel run

**`dragino compare <old table .json | URL>`** puts each row of Andreas' old table (`table_dragino`, exported by `bad_dragino.php`) next to the portal. For each row it checks:

- the same project and measuring point;
- the same packet stored;
- the same VDC, IDC, battery and signal.

The table keeps only the newest packet per IMEI, so run it on several days. Statuses:

| Status | Meaning |
| --- | --- |
| ok | same assignment, packet and values |
| differs | assignment or a value differs (see notes) |
| not imported yet | received after the import's last run |
| missing | should have been imported, but is not in the portal |
| not registered | the old table has a project, the portal no entry |
| unassigned in both | neither knows where it belongs (commissioning packets) |
| outside validity | a replaced sensor still sending |

The old script reads the sensor's UTC clock as local time, so its `ts` is 1 h (winter) or 2 h (summer) early. The report counts the offset and does not treat it as a difference.

**`dragino log-report [--gap-hours 24]`** reads both log files from the server (or `--source` copies). Per IMEI it reports packets, first and last, and the gaps. For registered sensors it reports the log's values that are missing in the portal. Receiver outages are times when no sensor at all arrived: the receiver, not the sensors.

Result of 2026-12-11 (the old table and the log up to 02.12.2026):

- **compare**: all 9 sensors of Herne (7010/1–9) are ok: the same assignment and values. The other 34 IMEIs are unassigned in both (commissioning only).
- **log-report**: every value of the registered sensors is in the portal.
- **receiver outages**:
  - 2026-03-16 15:44 → 03-19 12:09 UTC (68 h);
  - 2026-11-19 10:13 → 11-24 09:25 UTC (119 h).

  These gaps are already in `dragino.txt`, so they were not caused by the import.

## Rollout and switching off the old script

1. Register the sensors of every project: upload the production list, then check the swaps.
2. Before enabling, make sure `dragino.txt` is growing again. Nothing has arrived since 02.12.2026. If the import is enabled first, every registered sensor opens an offline case after 72 h.
3. Set `DRAGINO_IMPORT_ENABLED=1`. The first run imports the whole current `dragino.txt`; later runs import only the part appended since (the state is in SystemConfig `dragino_import`). For the archive (`dragino_old.txt`), run `dragino sync --source dragino_old.txt dragino.txt --apply` once. Values already stored are skipped.
4. Parallel run of a few days:
   - Run `dragino compare <export of table_dragino>` daily. Expect only ok, not imported yet and unassigned in both.
   - Run `dragino log-report`. Expect `missing` = 0 for every registered sensor.
5. Switch off on the old server (legacyPro):
   - Andreas' cron script that fills `table_dragino`.
   - The forwarding of `$specialForwardImeis` in `dragino.php` to the IMEI endpoint. Registered sensors that still arrive there go through the same import and are stored once, so this step is cleanup rather than a fix.
6. **Keep `dragino.php` logging to `dragino.txt`** while the 1NCE data streamer still posts to legacyPro: the log is then the import's only source. Once the streamer posts to the portal's receiver, the old script is no longer needed.
