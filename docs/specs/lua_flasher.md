# SPEC: Router und Profile der App „LUA Flasher“ – Backend

Stand: 03.12.2026 · Gegenstück zur Android-App **LUA Flasher** (Repo `android-lua-flash`, Reiter
*Profiles* und *Routers*; Konzept in `DRAFT.md`, Client in `app/.../router/RouterBackend.kt`).

> **Umgesetzt** im Modul `progeo/flasher` (`FLASHER_ENABLED`): alle Endpunkte 3.1–3.6 und 4.1–4.4,
> die Zuweisungen (4a, Staff-Seite `/staff/flasher/`) und die Installationsberichte. Der Pfad ist
> `/v1/flasher/`. Abschnitt 0 und die Aufgabenliste (5) beschreiben die Lage vor der Umsetzung; die
> übrigen Fragen in 6 sind nicht geprüft.

## 0. Warum das dringend war

Die App richtet Teltonika-Router (RUT241, RUT901, RUT986) auf der Baustelle ein: Firmware, neues WLAN,
**neues Admin-Passwort**. Dazu verwaltet sie **Profile**, die `device_config.lua` einer microBOX
(LUA) bzw. die `config.py` eines M5Stack, mit WLAN-Passwort und Upload-Token des Geräts.

Beides liegt heute **nur auf dem Handy**: Für Profile gibt es keinen Endpunkt. Die Router-Endpunkte
ruft die App seit dem 25.11. auf; sie fehlen im Backend, also bleiben die Aufträge in der Warteschlange
der App (Stand 03.12.: 9 Router, 25 Aufträge).

Folgen, wenn das Handy verloren geht, zurückgesetzt oder die App deinstalliert wird:
- Die Router-Passwörter, die die App gesetzt hat, sind weg. Hineinkommen geht dann nur noch per
  Werksreset vor Ort.
- Bei einem halb abgeschlossenen Passwortwechsel kennt **nur das Handy** das neue Passwort (Fall
  heute: Router 6009511745).
- Kollegen können einen Router, den jemand anderes eingerichtet hat, nicht öffnen.

Am 03.12. wurden die Daten per adb vom Testhandy gerettet. Die App hat jetzt eine verschlüsselte
Datei-Sicherung, aber das ist kein Ersatz für den Server.

## 1. Überblick

| # | Endpunkt | Zweck | Priorität |
|---|---|---|---|
| 3.1 | `GET /v1/flasher/routers/<serial>/` | Router-Datensatz, mit Zugangsdaten, wenn erlaubt | **hoch** |
| 3.2 | `POST /v1/flasher/routers/<serial>/` | Datensatz anlegen/ändern (ohne Geheimnisse) | **hoch** |
| 3.3 | `POST /v1/flasher/routers/<serial>/credentials/` | Zugangsdaten speichern (versioniert) | **hoch** |
| 3.4 | `POST /v1/flasher/routers/<serial>/reports/` | Installationsbericht | mittel |
| 3.5 | `POST /v1/flasher/routers/<serial>/backups/` | Konfig-Sicherung des Routers (Datei) | mittel |
| 3.6 | `GET /v1/flasher/routers/` | Liste ohne Geheimnisse (neues Handy, Übersicht) | niedrig |
| 3.7 | `POST /v1/flasher/photos/` | Foto einer Installation (Router und/oder Profil) | mittel |
| 3.8 | `GET /v1/flasher/photos/`, `GET /v1/flasher/photos/<id>/image/`, `POST /v1/flasher/photos/<id>/delete/` | Fotos auf der Staff-Seite (nur Staff) | mittel |
| 4.1 | `GET /v1/flasher/profiles/` | Profile, gefiltert nach Projekt / Änderungsdatum | **hoch** |
| 4.2 | `GET /v1/flasher/profiles/<id>/` | ein Profil | **hoch** |
| 4.3 | `PUT /v1/flasher/profiles/<id>/` | Profil anlegen/ändern (mit Versionsprüfung) | **hoch** |
| 4.4 | `DELETE /v1/flasher/profiles/<id>/` | Profil löschen (weich) | mittel |

Nicht nötig (die App nutzt es nicht mehr oder noch nicht): `routers/templates/` (Vorlagen sind
geparkt, `DRAFT.md` 4), Firmware-Kanäle (laufen bereits über den Firmware-Server), `jobs/<id>/routers`.

**Pfad:** `/v1/flasher/...`, passend zu `/v1/werk/`. Die App ist umgestellt (`RouterBackend.BASE`).
Nur `api/routers/templates/` ist noch der alte Pfad; Vorlagen sind geparkt.

## 2. Gemeinsame Regeln

**Modul.** Alles in einem eigenen Modul `progeo/flasher` (Modelle, Views, URLs, Admin, Tests unter
`progeo/flasher/tests/`), wie `progeo/werk`. Abschaltbar über `FLASHER_ENABLED` in `django.env`
(Standard aus, dann gibt es keine `/v1/flasher/`-Routen).

**Anmeldung.** JWT wie die übrigen App-Endpunkte (`JWTAuthentication`, `ExpiringTokenAuthentication`).
Der Demo-Nutzer darf nichts schreiben (`DemoReadOnlyMiddleware` greift schon).

**Rechte.** Neue Modulrechte in `progeo/v1/models/base.py` und eine Migration, die die Zeilen anlegt
(wie `0066_module_mini_admin.py`):

| Recht | Bedeutung |
|---|---|
| `module_flasher_enabled` | Router-Datensätze und Profile lesen und schreiben, Zugangsdaten **schreiben** |
| `module_routers_credentials` | Router-Zugangsdaten **lesen** (der Name steht so schon in der App) |

Profile zusätzlich nur mit Zugriff auf den Standort der Projektnummer (`device.project_id` im Profil),
dieselbe Prüfung wie bei `module_manusensor_enabled` in `werk/manusensor_views.py`. Router sind keinem
Projekt zugeordnet: Zugriff hat jeder mit `module_flasher_enabled`.

**Antworten.** Was der App-Client (`progeo-core`, `BackendClient.execute`) erwartet:
- **Erfolg (2xx): immer ein JSON-Body.** Ein leerer Body (z. B. 204) gilt in der App als Fehler.
  Ohne sinnvolle Antwort: `{"stored": true}`.
- **400:** `{"reason": "<Text für den Nutzer>"}`; die App zeigt `reason` an.
- **403:** `{"missing_permissions": ["module_…"]}` (wie `require_module_permissions`).
- **404:** unbekannter Router/unbekanntes Profil. Bei `GET routers/<serial>/` ist das der Normalfall
  für einen neuen Router, kein Fehler.
- **409:** nur bei Profilen, Versionskonflikt (4.3).
- 401 ⇒ die App erneuert das Token und wiederholt; 5xx und Netzfehler ⇒ sie versucht es später.

**Sprache.** Jeder `reason` kommt auf Deutsch oder Englisch, je nach `Accept-Language`
(`common.language`): Es gewinnt die höher gewichtete der beiden Sprachen. Ohne Header bleibt es
Deutsch. Ein Header ohne `de`/`en` (z. B. `nl`) bekommt Englisch. Die App schickt ihre Sprache
(`Lang.code`: Deutsch auf deutschem Handy bzw. bei der App-Sprache aus Android 13+, sonst Englisch),
das Portal schickt seine i18next-Sprache (`axiosConfig`). Neue Texte im Backend werden mit
`t("…", "…")` geschrieben, erst die Antwort wählt die Sprache.

**Idempotenz (wichtig).** Die App schickt aus einer Warteschlange, der Reihe nach, und wiederholt einen
Auftrag, wenn die Antwort verloren ging. Jeder POST muss deshalb **mehrfach gesendet dasselbe Ergebnis**
haben:
- Datensatz: Upsert.
- Zugangsdaten: neue Version nur, wenn anders als die letzte.
- Berichte und Sicherungen: eindeutig über `(serial, created)`, doppelt gesendet heißt einmal gespeichert.

**Geheimnisse.** Router-Passwörter, WLAN-Schlüssel und Profil-Konfigurationen (enthalten WLAN-Passwort
und Geräte-Token) nur **verschlüsselt** speichern:
- **Muster:** wie `helper/device_commands.py`, Fernet mit eigenem Schlüssel `FLASHER_ENCRYPTION_KEY`
  (leer ⇒ aus `SECRET_KEY` abgeleitet, eigener Präfix im Ableitungstext).
- **Rotation:** In `rotate_encryption_keys` und `scripts/rotate_secrets.sh` aufnehmen, Eintrag in
  `django.env.template`.
- **Unlesbare Werte:** Anders als `device_commands.decrypt` darf ein nicht entschlüsselbarer Wert **nie
  als „leer“ an die App gehen und nie überschrieben werden**. Sonst hält die App „kein Passwort“ für
  den Stand und sperrt sich aus. Stattdessen HTTP 500 mit Log-Eintrag.
- **Nicht ins Log und nicht in Fehlertexte:** keine Passwörter, Schlüssel oder Konfigurationen.

**Audit.** Jeder Schreibzugriff und **jedes Ausliefern von Zugangsdaten** wird protokolliert: Nutzer,
Zeit, Seriennummer bzw. Profil, Aktion. Werte werden nicht protokolliert.

## 3. Router

Schlüssel ist die **Seriennummer** (10 Ziffern, vom Geräteaufkleber). JSON-Felder in `snake_case`,
genau so, wie die App sie sendet (`RouterStore.json`). Unbekannte Felder bitte speichern und
zurückgeben, nicht verwerfen.

### 3.1 `GET /v1/flasher/routers/<serial>/`

Antwort 200, der Datensatz (Beispiel):

```json
{
  "serial": "6009511745",
  "model": "RUT901",
  "product_code": "RUT901000000",
  "imei": "860000000000000",
  "mac": "20:97:27:00:00:01",
  "batch": "0123",
  "firmware": "RUT9M_R_00.07.24.8",
  "cert_fingerprint": "AB:CD:…",
  "username": "admin",
  "access": {"ssid": "smartex7011-1", "lan_ip": "192.168.1.1"},
  "pending_access": null,
  "factory_access": {"ssid": "RUT901_0001"},
  "template_id": null,
  "template_version": null,
  "overrides": {},
  "last_seen": "2026-11-26T09:47:15+01:00",
  "note": null,
  "credentials": {
    "username": "admin",
    "password": "…",
    "pending_password": "…",
    "factory_password": "…",
    "template_wifi_key": null,
    "wifi_key": "…",
    "pending_wifi_key": null,
    "factory_wifi_key": "…"
  }
}
```

- `credentials` nur mit `module_routers_credentials`, sonst fehlt der Schlüssel ganz. Inhalt: die
  **neueste** Version aus 3.3.
- 404, wenn der Router unbekannt ist.

### 3.2 `POST /v1/flasher/routers/<serial>/`

Body: der Datensatz wie oben, **ohne** `credentials` und ohne Schlüssel in `access`/`pending_access`/
`factory_access` (die App entfernt sie vorher). Upsert. `serial` im Body muss zum Pfad passen
(sonst 400).
- Antwort 200: der gespeicherte Datensatz (ohne `credentials`).
- Felder, die im Body fehlen, bleiben auf dem Server unverändert. Ein `null` setzt das Feld auf leer.

### 3.3 `POST /v1/flasher/routers/<serial>/credentials/`

Body (alle Felder vorhanden, `null` erlaubt):

```json
{
  "username": "admin",
  "password": null,
  "pending_password": "…",
  "factory_password": "…",
  "template_wifi_key": null,
  "wifi_key": "…",
  "pending_wifi_key": null,
  "factory_wifi_key": "…"
}
```

- Gespeichert wird als **neue Version**: eine Zeile mit Zeitpunkt und Nutzer, Inhalt verschlüsselt.
  Alte Versionen **nie löschen und nie überschreiben**. Wenn ein Wechsel schiefgeht, ist eine alte
  Version der einzige Weg zurück in den Router.
- Identisch mit der letzten Version ⇒ keine neue Zeile (Idempotenz).
- Legt den Datensatz an, falls er noch nicht existiert. Die App sendet 3.2 zwar immer vorher, aber
  verlasst euch nicht darauf.
- Antwort 200: `{"stored": true, "version": 7}`. **Keine Geheimnisse im Echo.**
- Schreiben braucht `module_flasher_enabled`, nicht `module_routers_credentials`. Der Installateur
  muss neue Passwörter ablegen können, auch wenn er sie später nicht lesen darf.
- Der Ablauf eines Passwortwechsels aus Sicht des Servers:
  1. `pending_password` gesetzt, `password` alt.
  2. Später `password` = neu, `pending_password` = null.

  Beides sind normale Versionen, der Server braucht keine eigene Logik dafür.
- Admin: eine Seite mit den Versionen (Zeit, Nutzer, welche Felder sich geändert haben). Werte nur auf
  ausdrücklichen Klick, und dieser Klick wird protokolliert.

### 3.4 `POST /v1/flasher/routers/<serial>/reports/`

Installationsbericht, so wie die App ihn baut (`RouterController.sendReport`):

```json
{
  "serial": "6009511745",
  "created": "2026-11-25T16:41:40+01:00",
  "model": "RUT901", "product_code": "…", "imei": "…", "mac": "…",
  "firmware": "RUT9M_R_00.07.24.8",
  "wifi_ssid": "smartex7011-1",
  "template_id": null,
  "own_password": true,
  "steps_done": ["firmware", "wifi", "password", "mobile"],
  "modems": [{"operator": "…", "technology": "LTE", "band": "B20", "rssi": -71, "rsrp": -98,
              "rsrq": -11, "sinr": 9, "quality": "good", "iccid": "…", "sim_state": "inserted"}],
  "dhcp_clients": 1,
  "phone": "samsung SM-A546B",
  "note": "Antenne an der Nordwand",
  "wifi_measurement": { … }
}
```

`quality` eines Modems ist eine von `"excellent"`, `"good"`, `"fair"`, `"poor"`, `"none"`.

**WLAN-Messung (`wifi_measurement`, optional).** Die App misst das WLAN des Routers vom Handy aus:
ICMP-Ping an den Router alle 100 ms, dazu RSSI und Link-Geschwindigkeit von Android. Fehlt der
Schlüssel, gab es keine Messung. Format, Version 1:

```json
"wifi_measurement": {
  "version": 1,
  "started": "2026-12-03T18:40:00+01:00",
  "duration_s": 312.4,
  "ssid": "smartex7011-1",
  "frequency_mhz": 2437,
  "probe": {"method": "icmp", "interval_ms": 100, "timeout_ms": 1000},
  "summary": STATS,
  "points": [
    {"label": "Keller, Sensor 3", "start_s": 0.0, "end_s": 45.2, "summary": STATS}
  ],
  "series": {
    "bucket_s": 1.0,
    "t_s":            [0.0, 1.0, 2.0],
    "sent":           [10, 10, 10],
    "lost":           [0, 1, 0],
    "rtt_median_ms":  [3.1, 4.0, null],
    "rtt_max_ms":     [5.2, 210.0, null],
    "rssi_dbm":       [-61, -62, null],
    "link_mbps":      [72, 72, null]
  }
}
```

mit `STATS`:

```json
{"sent": 450, "lost": 2, "loss_pct": 0.44,
 "rtt_median_ms": 3.2, "rtt_p95_ms": 11.8, "rtt_max_ms": 210.0, "jitter_ms": 1.9,
 "rssi_median_dbm": -61, "rssi_min_dbm": -70, "rssi_max_dbm": -55,
 "link_median_mbps": 72, "rating": "good"}
```

- `probe.method`: `"icmp"`, oder `"tcp"`, wenn Ping nicht geht. `frequency_mhz` darf `null` sein.
- In `STATS` darf jeder Wert außer `sent`, `lost`, `loss_pct` und `rating` `null` sein.
- `rating` wie `quality` oben. Die Schwellen der App: RSSI ≥ −60 `excellent`, ≥ −67 `good`, ≥ −75
  `fair`, sonst `poor`. Verlust stuft ab: über 1 % höchstens `fair`, über 5 % `poor`. `"none"` heißt:
  keine Messwerte.
- `points`: die benannten Messpunkte, Zeiten in Sekunden ab `started`. Darf leer sein.
- `series`: ein Wert je Intervall von `bucket_s` Sekunden, ab `t_s` (Beginn des Intervalls). Alle
  Reihen sind gleich lang, höchstens 3600 Werte; bei längeren Messungen macht die App `bucket_s`
  größer. `null` heißt: kein Messwert in diesem Intervall.

**Was der Server mit einem Bericht macht.**
- Speichert ihn als JSON, so wie er kam, eindeutig über `(serial, created)`. Antwort 200
  `{"stored": true}`. Ein zweites Senden mit demselben `created` ändert nichts, auch wenn der Inhalt
  anders ist.
- Abgelehnt (400) wird ein Bericht nur aus den bisherigen Gründen: kein JSON-Objekt, `serial` passt
  nicht zum Pfad, `created` fehlt oder ist keine ISO-Zeit, größer als 512 KB. Eine fehlende oder
  kaputte `wifi_measurement` ist nie ein Grund.
- Liest beim Speichern Werte aus dem Bericht in eigene Spalten (`progeo/flasher/reports.py`), damit
  der Admin danach filtern und sortieren kann:
  - `firmware`;
  - Mobilfunk vom besten Modem (beste `quality`, bei Gleichstand das erste): Betreiber, Technik, Band,
    RSRP, SINR, `quality`;
  - WLAN aus `wifi_measurement.summary`: `rating`, RSSI Median und Minimum, RTT Median und p95,
    `loss_pct` (fehlt er, aus `lost`/`sent` gerechnet), dazu `duration_s` und die Zahl der Messpunkte.

  Fehlt ein Wert oder passt er nicht zum Format, bleibt die Spalte leer. Was an der WLAN-Messung nicht
  stimmte (nur Feldnamen, keine Werte), steht im Bericht unter „Fehler in der WLAN-Messung“ und im Log
  (`[FLASHER]`). Die Berichte von vor dieser Änderung hat die Migration `flasher.0003_report_values`
  genauso nachgetragen.
- Admin („Router reports“): Liste mit Router, Datum, Mobilfunk-Qualität mit RSRP/SINR, WLAN-Bewertung
  mit RSSI Median, Verlust und RTT p95; filterbar nach Mobilfunk-Qualität, WLAN-Bewertung und Datum,
  suchbar nach Seriennummer, Firmware und Betreiber. Die Seite eines Berichts zeigt Gerät, Modems,
  Schritte, Notiz, die WLAN-Übersicht, die Messpunkte und den Verlauf als Diagramm (RTT Median und
  Max, Paketverlust je Intervall, RSSI mit den Schwellen der App, Messpunkte als Abschnitte), darunter
  das JSON wie gesendet (eingeklappt). Die Router-Seite listet die Berichte mit denselben Werten.
- Später (nicht jetzt): Verknüpfung mit Standort/Projekt, PDF für den Kunden.

### 3.5 `POST /v1/flasher/routers/<serial>/backups/`

```json
{"created": "2026-11-25T16:40:02+01:00", "file_name": "backup-RUT901-2026-11-25.tar.gz", "content_base64": "…"}
```

- RutOS-Sicherung (`sysupgrade`-Archiv), typisch unter 1 MB; bis 10 MB annehmen (sonst 400 mit
  `reason`).
- Die Datei enthält WLAN-Schlüssel und Passwort-Hashes, also **verschlüsselt ablegen**. Herunterladen
  nur mit `module_routers_credentials`.
- Eindeutig über `(serial, created)`. Antwort 200 `{"stored": true}`.

### 3.6 `GET /v1/flasher/routers/` (später)

`{"routers": [<Datensatz ohne credentials>, …]}`, optional `?changed_since=<ISO-Zeit>`. Damit kann ein
neues Handy die Router der Kollegen laden. Die Zugangsdaten holt es dann einzeln über 3.1.

### 3.7 `POST /v1/flasher/photos/`

Fotos der Installation (Montageort, Etiketten, Verkabelung), aufgenommen in der App: am Router, am
Profil oder auf der Startseite. Nach der Aufnahme kann man mit dem Finger Bereiche markieren; die
Markierungen sind Teil des gesendeten Bildes. Sie warten auf dem Handy, bis es online ist (`PhotoSync`), und gehen
einzeln an den Server.

```json
{"id": "<UUID der App>", "serial": "6009511745", "profile_id": "<UUID>", "device_hash": "7011-03",
 "profile_name": "Halle 3", "caption": "Router im Schaltschrank", "taken_at": "2026-12-09T10:15:30+01:00",
 "file_name": "<id>.jpg", "content_type": "image/jpeg", "content_base64": "…"}
```

- `id` vergibt die App, sie ist der Primärschlüssel. Dieselbe ID mit demselben Bild ergibt 200 mit
  `"new": false`; mit einem anderen Bild 400.
- `serial` und/oder `profile_id` (mit `device_hash` und `profile_name` zum Zeitpunkt der Aufnahme).
  Das Profil kann nur auf dem Handy existieren, darum kein Fremdschlüssel. Beides ist optional (Fotos
  von der Startseite), ebenso `caption`. Mit `serial` wird der Router angelegt, falls er neu ist (wie bei 3.4/3.5).
- Nur JPEG und PNG, geprüft mit Pillow, bis 15 MB und 50 Megapixel, sonst 400 mit `reason`. Die App
  schickt JPEG mit höchstens 2048 px, aufrecht gedreht und ohne EXIF-Daten (kein Standort).
- Ablage: `MEDIA_ROOT/flasher/photos/<Jahr>/<Monat>/<id>.jpg`, Zeile `FlasherPhoto`. Ausgeliefert
  über `/media/` (AuthenticatedMediaView): nur Staff, Kunden nicht. Löschen der Zeile löscht die Datei.
- Admin: Liste „photos" mit Vorschaubild, Detailseite mit großer Vorschau, auf der Router-Seite als
  Inline. Audit: `photo_stored`.
- Antwort 200 `{"stored": true, "id": "<id>", "new": true}`.

### 3.8 `GET /v1/flasher/photos/` und `GET /v1/flasher/photos/<id>/image/`

Die Fotos auf der Staff-Seite `/staff/flasher/` (Tab „Fotos“). Nur Staff (`is_staff` oder
`is_superuser`, wie `assignments/`), sonst 403; die App braucht beides nicht.

- `GET photos/?q=&offset=&limit=`: neueste Aufnahme zuerst, `limit` Standard 48, höchstens 200.
  `q` sucht jedes Wort in Beschreibung, Seriennummer, Profil, Device-Hash und Absender.
  Antwort `{"photos": [...], "total": <Treffer>, "offset": 0, "limit": 48}`; ein Foto:
  `id, serial, profile_id, device_hash, profile_name, caption, taken_at, received_at,
  received_by {username, name} | null, content_type, size, width, height` – ohne die Datei.
- `GET photos/<id>/image/`: die Datei (JPEG/PNG); mit `?thumb=1` ein JPEG von höchstens 480 px für
  die Kacheln. Unbekannte ID oder fehlende Datei: 404. `Cache-Control: private`.
- `POST photos/<id>/delete/`: löscht das Foto samt Datei (Audit `photo_deleted`), Antwort
  `{"deleted": true, "id": "<id>"}`; unbekannte ID: 404. Auf der Seite: „Löschen“ in der großen
  Ansicht, mit Rückfrage.

## 4. Profile

Ein Profil ist die Konfiguration **eines Geräts**:
- **LUA (microBOX):** `device_config.lua` als JSON-Baum (Abschnitte `wifi`, `device`, `measurement`,
  `control`, `portal`, `firmware`, optional `router`).
- **M5Stack:** die `config.py` als Text.

Schlüssel ist die **UUID, die die App vergibt** (`id`). Der Name ist der Device-Hash, z. B. `7011-01`.
Geheim sind darin u. a. `wifi.pwd`, `portal.pwd`, `router.pwd` und `control.token` (Upload-Token des
Geräts). Deshalb wird die **ganze Konfiguration** verschlüsselt gespeichert.

Format einer Antwort:

```json
{
  "id": "a04991f3-c76a-4388-a436-8f1ce5ab9fb9",
  "kind": "lua",
  "name": "7011-01",
  "device_hash": "7011-01",
  "project_id": "7011",
  "config": {"wifi": {"ssid": "smartex7011-1", "pwd": "…"}, "device": {"device_hash": "7011-01", "project_id": "7011"}, "control": {"token": "…"}},
  "config_py": null,
  "board_read_at": null,
  "version": 3,
  "updated_at": "2026-12-03T13:28:00+01:00",
  "updated_by": "j.mueller"
}
```

- `kind`: `lua` (dann `config`), `m5` (dann `config_py` als Text, `config` = null) oder `lcd349`
  (dann `config`, siehe unten).
- `device_hash` und `project_id` liest der Server aus der Konfiguration: bei LUA `device.device_hash`
  und `device.project_id`, bei M5 die Werte in `config.py`, bei `lcd349` nur `project_id` (kein
  Device-Hash). Er speichert sie unverschlüsselt als Spalten zum Filtern. Das sind keine Geheimnisse.

**`lcd349`: Rx-Prüfgerät** (Waveshare ESP32-S3-Touch-LCD-3.49, Repo `ESP32S3_LCD349_Rx`, Firmware ab
2.2.0). Nur die Einstellungen, die die Firmware im NVS hält und per Serial-Befehl setzt; die App schreibt
sie per USB (`server`, `token`, `wlan clear`/`wlan add`, `mode`) und liest sie zurück. Kalibrierung,
Messzähler und alles aus `config.h` gehören nicht dazu.

```json
{"project_id": "7011", "server_url": "https://…", "server_token": "…",
 "wifi": [{"ssid": "Buero", "pwd": "…"}, {"ssid": "Mein Hotspot", "pwd": ""}], "mode": "baustelle"}
```

- `project_id` Pflicht (Zugriff über den Standort), wird nicht auf das Gerät geschrieben.
- `server_url`/`server_token` Text, leer = nicht gesetzt. `wifi` höchstens 5 Einträge, je `ssid`
  (nicht leer) und `pwd` (leer = offenes WLAN). `mode` `werk`, `baustelle` oder fehlt (Gerät behält
  seinen Modus). Sonst 400. Die Feinprüfung (128 Byte je Serial-Zeile, Anführungszeichen) macht die App.
- Nicht an ein Gerät gebunden: Dieselbe Konfiguration kann auf mehrere Prüfgeräte.
- Die App lädt sie über 4.1 (`GET profiles/`, filtert `kind`) und speichert über 4.3; Zuweisungen (4a)
  funktionieren wie bei den anderen Arten.

### 4.1 `GET /v1/flasher/profiles/?project=<nr>&changed_since=<ISO-Zeit>`

`{"profiles": [<Profil>, …]}`: nur Profile von Projekten, deren Standort der Nutzer öffnen darf. Beide
Filter sind optional. Gelöschte Profile (4.4) erscheinen mit `changed_since` als
`{"id": "…", "deleted": true, "version": n}`, damit die App sie auch löschen kann.

### 4.2 `GET /v1/flasher/profiles/<id>/`

Das Profil; 404, wenn unbekannt oder gelöscht. 403, wenn der Standort nicht erlaubt ist.

### 4.3 `PUT /v1/flasher/profiles/<id>/`

Body: `kind`, `name`, `config` bzw. `config_py`, `board_read_at` sowie `base_version`, die Version,
auf der die Änderung beruht. Bei einem neuen Profil ist `base_version` 0 oder fehlt.
- Passt `base_version` zur aktuellen Version (oder das Profil ist neu), wird gespeichert, `version`
  + 1. Antwort 200: das gespeicherte Profil.
- Sonst **409** `{"reason": "Das Profil wurde inzwischen geändert.", "current": <Profil>}`. Die App
  zeigt dann beide Stände; der Server mischt nichts.
- Identischer Inhalt wie die aktuelle Version ⇒ 200 ohne neue Version (Idempotenz).
- Kein Zugriff auf den Standort von `project_id` ⇒ 403. Fehlt `project_id` ⇒ 400 `reason`.
- Ältere Versionen aufbewahren (wie 3.3): Ein versehentlich überschriebenes WLAN-Passwort oder Token
  muss wiederherstellbar sein.

### 4.4 `DELETE /v1/flasher/profiles/<id>/`

Weich löschen: Markierung, Versionen bleiben. Antwort 200 `{"deleted": true}`.

## 4a. Zuweisungen an einzelne Nutzer

Staff (`is_staff` oder `is_superuser`) weist im Portal unter **`/staff/flasher/`** einzelnen Nutzern
Profile und Router zu (`FlasherAssignment`, `progeo/flasher/assignments.py`). Die App des Nutzers lädt
sie selbst.

| Endpunkt | Wer | Zweck |
|---|---|---|
| `GET /v1/flasher/assigned/` | jeder angemeldete Nutzer | `{"profiles": [...], "routers": [...]}`: was ihm zugewiesen ist |
| `GET /v1/flasher/assignments/` | Staff | Zuweisungen, Nutzer (mit Rechten), Profile (**ohne** Konfiguration), Router |
| `POST /v1/flasher/assignments/` | Staff | `{"user", "profiles": [ids], "routers": [serials], "include_credentials"}` |
| `POST /v1/flasher/assignments/remove/` | Staff | `{"ids": [...]}` |

Was eine Zuweisung erlaubt:
- **Profil:** lesen (auch in `GET profiles/` und `GET profiles/<id>/`) und speichern, auch außerhalb
  der eigenen Standorte. Die Projektnummer darf dabei nicht geändert werden. Löschen braucht weiter
  den Standort.
- **Router:** der Datensatz in `GET assigned/`. Die neueste Version der Zugangsdaten ist nur dabei, wenn
  die Zuweisung `include_credentials` hat oder der Nutzer `module_routers_credentials` hält. Dann
  liefert auch `GET routers/<serial>/` die Zugangsdaten.
- `GET assigned/` braucht **kein** Modulrecht: Die Zuweisung ist die Freigabe. Ein Nutzer ohne
  `module_flasher_enabled` lädt das Zugewiesene, kann aber nichts hochladen.
- Gelöschte Profile werden nicht ausgeliefert. Jede Zuweisung, jedes Entfernen und jedes Ausliefern
  wird protokolliert (`assignment_added`/`assignment_removed`, `profile_read`/`credentials_read` mit
  `assigned: true`).

Die App (`AssignedSync`, `AssignedMerge`) prüft beim Start, nach jedem Login, beim Öffnen der
Profilliste und mit dem täglichen Sync. Regel: **Was auf dem Handy liegt, wird nie überschrieben.**
- Ein Profil, das das Handy unter diesem Namen schon mit **anderem** Inhalt hat, kommt als
  Server-Kopie daneben und ist als **abweichend** markiert. Bei gleichem Inhalt kommt nichts dazu.
- Die unveränderte Server-Kopie folgt dem Server: Neuere Versionen ersetzen sie, eine entfernte
  Zuweisung entfernt sie. Wird die Kopie auf dem Handy bearbeitet, gehört sie danach dem Handy.
- Router laufen wie bei `GET routers/<serial>/`: Es gilt der Stand des Servers, außer das Handy hat
  noch ungesendete Änderungen für diesen Router.

## 4b. Profile neu angelegter Geräte

Wer auf der Seite „Gerät hinzufügen“ ein Gerät bestätigt (`provision/confirm`), bekommt dessen
Konfiguration als Profil in die App (`progeo/flasher/provisioned.py`, nur mit `FLASHER_ENABLED`).
- **Inhalt:** genau die Konfiguration des QR-Codes. LUA: `config_table(plan)` ist dieselbe Tabelle wie
  `render_config`, ein Test hält beide gleich. M5: der Text des Konfigurations-QR-Codes
  (`render_m5_qr_payload`). Name = Device-Hash, Version 1, verschlüsselt wie jedes Profil.
- **Zuweisung:** an den anlegenden Nutzer. Staff können es zusätzlich weiteren Nutzern geben
  (`assign_to: [ids]`; die Auswahl liefert `provision/locations` als `flasher_users`: Inhaber von
  `module_flasher_enabled` und Staff). Nicht-Staff mit `assign_to` ⇒ abgelehnt.
- Gerät, Token und Profil entstehen in **einer** Transaktion (`create_device(..., also=...)`).
- Die Antwort enthält `profile: {id, name, assigned_to}` (`null`, wenn das Modul aus ist).

**Nachträglich** für Geräte, die vorher angelegt wurden: `manage.py create_device_profiles --days N
[--assign-to <user> ...] [--dry-run]`. Quelle sind die Transfer-Tokens der Geräte. Geräte mit Profil
werden übersprungen. Der Server hat die WLAN- und Router-Passwörter nie gespeichert: Diese Profile
haben ein leeres WLAN (in der App per „WLAN von Router“ verknüpfen). Schutzleiter, `rpi` und die
M5-Werte Schwelle/Poll/RS485 bekommen die Standardwerte, die Firmware das aktuelle Standard-Bundle.

**Airtable:** Jede bestätigte Konfiguration kommt zusätzlich als JSON-Datei in die Dokumente-Tabelle
(`helper/airtable_device_configs.py`). Sie wird über das Feld „Dokumente“ mit dem Projekt
(`Projektnummer`) verknüpft.
- Name `<device_hash>_config.json`, Dokumententyp `AIRTABLE_DEVICE_CONFIG_TYPE`
  („Gerätekonfiguration“, die Option entsteht per `typecast` von selbst). Inhalt: Gerät, wer wann
  bestätigt hat, und die Konfiguration (LUA als Tabelle, M5 als `config.py`).
- **Vollständig**, mit WLAN- und Router-Passwort und Geräte-Token (so entschieden am 2026-12-03):
  Jeder mit Zugriff auf die Base kann sie lesen.
- Hochgeladen wird im Hintergrund (`tasks.store_device_config_in_airtable`, bis zu 6 Wiederholungen
  über etwa eine Stunde). Ein langsames oder ausgefallenes Airtable verhindert nie das Anlegen. Die
  Konfiguration geht verschlüsselt durch die Queue, Passwörter stehen weder dort noch in Fehler-Logs.
- Idempotent über den Dateinamen. Eine Sperre pro Projekt verhindert, dass gleichzeitige Uploads sich
  die Verknüpfung überschreiben.
- Das Portal zeigt nach dem Bestätigen, wie der Upload steht: in der Warteschlange, wird wiederholt
  (Versuch n von 6, mit Grund), abgelegt, fehlgeschlagen oder übersprungen (z. B. kein Projekt mit
  der Nummer). Es fragt alle 3 s bei `GET provision/airtable/?device=<hash>` nach, höchstens
  3 Minuten lang. Danach steht dort „läuft im Hintergrund weiter“. Der Stand liegt 2 Tage im Cache.
  Sehen darf ihn nur, wer den Standort des Geräts öffnen darf. Fehler kommen als Code
  (`unreachable`, `http`, `no_project`, `not_configured`, `not_queued`, `other`), das Portal formuliert
  sie in seiner Sprache.
- Aus mit `AIRTABLE_DEVICE_CONFIGS=0`. Das Token braucht `data.records:write` auf der Base.
- Nachträglich (vorher bestätigte Geräte oder aufgegebene Uploads): `manage.py upload_device_configs
  --days N [--dry-run]`, aus den App-Profilen der Geräte. Profile von `create_device_profiles` haben
  keine Passwörter.

**MfS-Log:** `create_MfS_log` speichert `password`, `signed`, `wifi_pwd`, `router_pwd` und `token`
nicht mehr. `signed` war der signierte, aber **nicht verschlüsselte** Plan von `provision/confirm`,
mit WLAN- und Router-Passwort und Geräte-Token. Bestehende Einträge bereinigt
`manage.py redact_mfs_secrets [--dry-run]`.

## 5. Aufgabenliste

1. Modul `progeo/flasher` mit Schalter `FLASHER_ENABLED`, URLs unter `/v1/flasher/`.
2. Rechte `module_flasher_enabled` und `module_routers_credentials` (base.py und Migration); in der
   Rechteverwaltung des Portals sichtbar machen.
3. Schlüssel `FLASHER_ENCRYPTION_KEY`, Verschlüsselungshelfer, Aufnahme in `rotate_encryption_keys`,
   `rotate_secrets.sh` und `django.env.template`.
4. Modelle:
   - `RouterRecord`: Seriennummer, Felder aus 3.1, Rest-JSON für unbekannte Felder.
   - `RouterCredentials`: versioniert, verschlüsselt.
   - `RouterReport`, `RouterBackup`: eindeutig über `(serial, created)`.
   - `FlasherProfile`: versioniert, verschlüsselt, mit `device_hash`, `project_id` und Löschmarke.
   - Audit-Einträge.
5. Endpunkte 3.1–3.5, 3.7 und 4.1–4.4 (3.6 später), mit den Antwortformaten aus Abschnitt 2.
6. Admin-Seiten: Router mit Berichten und Zugangsdaten-Versionen (Werte nur per protokolliertem Klick),
   Profile mit Versionen. Dazu je eine eigene, nur lesbare Liste aller Zugangsdaten-Versionen,
   Sicherungen, Profil-Versionen und Zuweisungen. Sie zeigt nur Metadaten; Werte und Dateien gibt es
   nur über den protokollierten Klick auf der Router- bzw. Profilseite.
7. Tests unter `progeo/flasher/tests/`, mindestens:
   - Doppelt gesendeter POST (3.2–3.5) ergibt genau einen Eintrag bzw. eine Version.
   - `credentials` fehlt ohne `module_routers_credentials`; mit dem Recht ist es die neueste Version,
     und das Ausliefern wird protokolliert.
   - Eine nicht entschlüsselbare Version führt zu 500, nicht zu `null`-Werten, und wird nicht
     überschrieben.
   - Profil: 409 bei veralteter `base_version`, 403 bei fremdem Standort, 200 ohne neue Version bei
     gleichem Inhalt.
   - Keine Geheimnisse in Logs, Fehlertexten und Echo-Antworten.
   - Erfolgsantworten haben immer einen JSON-Body.
8. Bescheid an die App-Seite, wenn 3.1–3.3 auf Staging laufen. Die App stellt den Pfad um, und die 25
   wartenden Aufträge vom Testhandy laufen dann als erster echter Test durch.

## 6. Offene Fragen an das Backend-Team

- Pfad `/v1/flasher/` oder `/api/routers/` (Abschnitt 1)?
- Sollen Router einem Standort zugeordnet werden (dann Zugriff wie bei Profilen)? Die App kennt heute
  keinen; sinnvoll wäre die Projektnummer aus dem verknüpften Profil (gleiche SSID).
- Profile stammen meist aus dem Konfigurations-QR-Code, den das Backend selbst erzeugt
  (`/setup/controller/qrcodes/`). Soll der Server beim Speichern prüfen, ob `control.token` zum Gerät
  `device_hash` passt?
