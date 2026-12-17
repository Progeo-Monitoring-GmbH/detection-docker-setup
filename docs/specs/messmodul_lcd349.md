# Display-Messmodul ESP32S3_LCD349_Rx: Konfigurationen, Flashen, Messungen

Stand 2026-12-17. Phase 1 (Firmware 2.3.0, Backend, Portal) ist gebaut, Phase 2 (App) ist nur beschrieben
(Abschnitt 7).

Das Display-Messmodul (Waveshare ESP32-S3-Touch-LCD-3.49, Firmware-Repo `ESP32S3_LCD349_Rx`) speichert
Messungen auf SD und lädt sie per WLAN an einen Server hoch. Staff legt **benannte Konfigurationen** an
(WLANs, Einsatz Werk/Baustelle) und flasht damit Module. Jedes geflashte Modul bekommt ein **eigenes
Upload-Token** und schickt seine Messungen an einen eigenen Endpunkt.

## 1. Ablauf

```
Portal /staff/messmodule/ → „Modul flashen“ (Chrome/Edge am PC, Web Serial, USB-C)
 1. Port wählen (Filter USB-VID 0x303a) → esptool-js: Chip = ESP32-S3, MAC lesen → Modul-ID 567BD8
 2. Konfiguration (nicht archiviert) und Firmware-Bundle wählen (neuestes im Kanal lcdrx vorgewählt)
 3. Bundle-Zip über das Backend laden → Größe, sha256, Ed25519-Signatur, bundle.json und jedes Abbild prüfen
    (erst danach geht etwas an Backend oder Gerät)
 4. POST …/messmodule/567BD8/flash/ → Modul im Inventar (Hardware, Einsatz), ModuleFlash-Zeile, neues Token,
    Antwort config_line (Token + WLAN-Passwörter, nur dieses eine Mal)
 5. Abbilder schreiben (flash mode/freq/size „keep“), Hard-Reset, Port freigeben
 6. Port wiederfinden (gleiche USB-IDs; sonst wählt Staff ihn erneut), 115200 Baud ohne Reset öffnen
 7. „config?“ alle 2 s bis zur Antwort (≤ 30 s) = Modul ist hochgefahren
 8. config_line einmal senden, Antwort (≤ 10 s) prüfen: ok, token gesetzt, Server, SSIDs, cfg-Version
 9. POST …/flash/<id>/ergebnis/ {ok, fw} bzw. {ok:false, fehler}
```

Die config_line liegt im Browser nur in einer Variablen des Dialogs, erscheint nie in der Oberfläche, im
Protokoll (das nur esptool-Ausgaben zeigt) oder in einem Log des Backends.

## 2. Token-Regeln

- `flash/` erzeugt ein neues Token (`secrets.token_urlsafe(24)`, gespeichert nur als SHA-256). Alte Tokens
  des Moduls bleiben bis zum Ergebnis gültig: ein abgebrochener Flash legt ein funktionierendes Modul nicht
  still.
- `ergebnis` mit `ok: true` widerruft alle anderen aktiven Tokens des Moduls; mit `ok: false` wird das
  neue Token des Flashs widerrufen.
- Ein zweites `ergebnis` mit gleichem `ok` gibt die Zeile zurück, mit anderem `ok` 409 `flash_abgeschlossen`.
- Ein Flash ohne Ergebnis (Tab geschlossen) bleibt offen (`ok` null); sein Token ist gültig, bis ein
  späterer erfolgreicher Flash es widerruft.

Abweichung vom ursprünglichen Plan: kein „höchstens ein aktives Token je Modul“ in der Datenbank, sondern
diese Regeln.

## 3. Endpunkte (`progeo/werk`, Datenbank „default“)

Fehler wie im Rest von `werk`: `{"fehler": "<code>", "meldung": "<Text>", "feld": "<Feld>"|null}`.

| Methode + Pfad | Wer | Inhalt |
|---|---|---|
| `GET /v1/werk/modul-konfig/` | Staff | `{"konfigurationen": [...]}`: id, name, einsatz, notizen, `wlan: [{ssid}]` (nie ein Passwort), version, archiviert_am, geaendert_am/von, module (Anzahl Module, deren neuester erfolgreicher Flash sie nutzt) |
| `POST /v1/werk/modul-konfig/` | Staff | `{name, einsatz, notizen, wlan: [{ssid, pwd}]}` → 201; Name schon vergeben (ohne Groß/klein) 409 `konfig_vorhanden` |
| `PATCH /v1/werk/modul-konfig/<id>/` | Staff | wie POST plus `archiviert`; `pwd` fehlt oder null = gespeichertes Passwort dieses WLANs behalten. Name, Einsatz oder WLANs geändert → `version` + 1 |
| `GET /v1/werk/lcd349/firmware/` | Staff | `{"bundles": [{id, release, firmware, created, channels, latest_in, size, sha256, sig}], "vorgabe": id}` - nur signierte Bundles des Geräts `esp32s3-lcd349` |
| `GET /v1/werk/lcd349/firmware/<bundle>/` | Staff | das Zip (`FileResponse` aus `FIRMWARE_DIR`) |
| `POST /v1/werk/messmodule/<modul>/flash/` | Staff | `{konfig, bundle}` → 201 `{flash, modul, config_line, server}`; ausgemustertes Modul 409 `modul_ausgemustert`, Zeile zu lang 422, keine Server-URL 503 `server_url_fehlt` |
| `POST /v1/werk/messmodule/<modul>/flash/<flash>/ergebnis/` | Staff | `{ok, fehler?, fw?}`; bei ok wird `firmware` des Moduls auf `fw` gesetzt |
| `GET /v1/werk/messmodule/<modul>/verlauf/` | Staff | `{modul, uploads (100 neueste), uploads_gesamt, flashes (10), tokens (ohne Werte)}` |
| `POST /v1/werk/messmodule/<modul>/messungen` | Modul-Token | Messung annehmen (Abschnitt 5), Slash optional |

Die Server-URL in der config_line ist `device_base_url()` (`DEVICE_SAMPLE_BASE_URL` bzw.
`DEFAULT_SAMPLE_BASE_URL`, wie die Sample-URL der Provisionierung) plus
`/v1/werk/messmodule/<modul>/messungen`.

Die WLAN-Passwörter liegen verschlüsselt in `ModuleConfigTemplate.secret` (Fernet-Schlüssel des Flashers,
`progeo/flasher/crypto.py`; Rotation über `rotate_encryption_keys`, Tabelle in `FLASHER_COLUMNS`).
Abweichung vom Plan: kein eigener `MODULE_CONFIG_ENCRYPTION_KEY`. Ein unlesbares Secret gibt 500
`konfig_unlesbar`, nie eine leere WLAN-Liste.

## 4. Firmware (ab 2.3.0)

### 4.1 `config {json}` und `config?` (nur über USB-Serial, nie über BLE)

```
config {"v":1,"server":"https://api.progeo.com/v1/werk/messmodule/567BD8/messungen","token":"…",
        "wlan":[{"ssid":"Buero","pwd":"…"}],"mode":"werk","cfg":{"name":"Werk Buero","version":3}}
```

- Pflicht: `v` = 1, `server` (leer oder http(s), ≤ 200 Zeichen), `token` (≤ 128, ohne Leer-/Steuerzeichen),
  `wlan` (≤ 5, SSID 1–32, Passwort leer oder 8–63, keine doppelte SSID). Optional `mode` (`werk`|`baustelle`)
  und `cfg` (Name ≤ 64, Version).
- Erst wenn alles gültig ist, wird geschrieben (NVS „uplink“, Schlüssel `cfg`/`cfgv` für Name/Version).
  Kalibrierung, Messzähler und Kopplungen bleiben unberührt. Fehlt die aktuelle SSID in der neuen Liste,
  trennt das Modul und sucht neu.
- Zeile bis 2048 Zeichen (nur für Zeilen, die mit `config ` beginnen; sonst weiter 128).
- `config?` (oder `config` allein) liefert den Stand ohne Geheimnisse.
- Antwort jeweils eine JSON-Zeile:

```json
{"v":1,"evt":"antwort","dev":"567BD8","cmd":"config","ok":true,"msg":"","fw":"2.3.0",
 "state":{"server":"…","token":true,"wlan":["Buero"],"cfg":{"name":"Werk Buero","version":3},"mode":"werk"}}
```

Die bisherigen Einzelbefehle (`server`, `token`, `wlan add`, …) bleiben.

### 4.2 TLS

`SERVER_CA_PEM` in `src/config.h` enthält ISRG Root X1 und X2 (Kette von api.progeo.com: YE2 → Root YE →
X2 → X1). Das Token geht nur über geprüftes TLS.

### 4.3 Bundle (`tools/release_bundle.py`, Kanal `lcdrx`)

`lcd349-rx-<ver>.zip` mit `bundle.json`:

```json
{"format": 1, "device": "esp32s3-lcd349", "chip": "esp32s3", "bundle_id": "lcd349-rx-2.3.0",
 "release": "v2.3.0", "firmware": "2.3.0", "commit": "<sha>", "created": "<ISO>",
 "flash": {"size": "16MB", "write": "unchanged"},
 "segments": [{"name": "bootloader", "offset": 0, "file": "bootloader.bin", "size": 19504, "sha256": "…"},
              {"name": "partitions", "offset": 32768, …}, {"name": "boot_app0", "offset": 57344, …},
              {"name": "firmware", "offset": 65536, …}],
 "config": {"command": "config", "format": 1}}
```

Signiert mit Ed25519 wie die M5-/LUA-Pakete (`<keyid>:<base64>`, Schlüssel `keys/firmware-signing.pub.json`,
im Portal `firmwareBundle.ts`). `publish` verweigert Pakete aus einem Arbeitsstand mit Änderungen (`-dirty`).

## 5. Messungen hochladen

```
POST /v1/werk/messmodule/567BD8/messungen
Authorization: Bearer <Token des Moduls>
{"id": "567BD8-000042", "dev": "567BD8", "fw": "2.3.0", "ts": "2026-12-17T11:07:54Z" | null,
 "src": "web", "r": 56276 | null, "rs": "ok" | "offen" | "kurzschluss", "rb": "22k" | "2k2",
 "u": 921, "vb": 4142, "pass": true}
```

- Token fehlt 401 `token_fehlt`, unbekannt oder widerrufen 401 `token_ungueltig`, Token eines anderen Moduls
  403 `token_falsches_modul`. Ein JWT ist kein Token.
- `dev` muss dem Pfad entsprechen, `id` muss `<DEV>-<1–12 Ziffern>` sein (sonst 422 mit `feld`). Andere Werte,
  die nicht passen, werden leer gespeichert statt abgelehnt: ein 4xx würde die Warteschlange des Moduls für
  immer blockieren (es wiederholt bis 2xx).
- Neu → 201 `{"stored":true,"new":true,"id":…}`; Wiederholung derselben `id` → 200 `"new": false`. Weicht
  der Inhalt ab, wird nur die ID geloggt.
- Jede neue Messung aktualisiert das Inventar (Firmware, Akku, zuletzt gesehen).
- Body höchstens 4 KB, Throttle 3000/Stunde je IP.
- CORS nur für diesen Pfad und nur für `http://192.168.4.1` (die Web-Oberfläche des Moduls im AP-Modus),
  ohne Credentials (Signal `check_request_enabled` von django-cors-headers), nicht in der globalen Liste.

## 6. Portal (`frontend/src/main/staff/`)

- `/staff/messmodule/`: Panel „Konfigurationen der Display-Messmodule“ (`ModuleConfigsPanel`,
  `ModuleConfigModal`: Name, Einsatz, bis 5 WLANs; leeres Passwortfeld eines gespeicherten WLANs = unverändert;
  archivieren). Im Inventar der Knopf „Modul flashen“ (`ModuleFlashModal`). Ohne Web Serial (Firefox, Safari,
  iOS, Android-Browser) steht statt des Knopfs ein Hinweis.
- `moduleFlasher.ts`: esptool-js per dynamischem `import()` (eigener Chunk, nur beim Verbinden geladen).
- `firmwareBundle.ts`: Prüfung des Bundles (fflate, @noble/hashes, @noble/curves).
- `moduleSerial.ts`: Konsole nach dem Reset (RTS, dann DTR aus, damit das Modul nicht neu startet oder im
  Download-Modus hängen bleibt; Schreiben in 64-Byte-Stücken).
- Der Dialog eines Moduls zeigt seine Flash-Vorgänge und hochgeladenen Messungen (`ModuleHistory`).

## 7. Phase 2: Flasher-App (nicht gebaut)

Die App flasht heute ESP8266 (ROM-Loader) und M5 (MicroPython-REPL). Für dieses Modul braucht sie:

- **ROM-Loader für ESP32-S3**: Chip-Erkennung über `GET_SECURITY_INFO` (Chip-ID 9) statt der
  Magic-Register des ESP8266, `SPI_ATTACH` vor dem Schreiben, Reset über die USB-Serial/JTAG-Signale
  (wie esptool `USBJTAGSerialReset`), danach Hard-Reset per RTS.
- **`Lcd349Installer`** analog zu `M5Installer`: Bundle aus `/firmware/` (Kanal `lcdrx`) mit der vorhandenen
  Signaturprüfung, Abbilder nach `bundle.json` schreiben, dann dieselben Endpunkte wie das Portal:
  `POST …/flash/` vor dem Schreiben, `config`-Zeile über USB, `…/ergebnis/` am Ende.
- Offene Fragen:
  - Recht für Nicht-Staff: die `werk`-Endpunkte oben sind Staff-only. Mit `module_flasher_enabled` freigeben?
  - Verhältnis zur Profilart `lcd349` des Flashers (`docs/specs/lua_flasher.md`, `/v1/flasher/profiles/`):
    die ist an ein Projekt gebunden, teilt ein Token für mehrere Geräte und schreibt mit den Einzelbefehlen
    (`server`, `token`, `wlan add`). Entweder bleibt sie für Baustellen-Geräte, oder die App nutzt nur noch
    die Vorlagen hier mit Token je Modul.

## 8. Tests

- Backend: `progeo/werk/tests/test_module_configs.py`, `test_module_uploads.py` (Bereich `devices` in
  `progeo/tests/pytest_selection.py`).
- Portal: `ModuleFlashModal.spec.tsx`, `ModuleConfigsPanel.spec.tsx`, `firmwareBundle.spec.ts`,
  `moduleSerial.spec.ts`.
- Gerät: nur von Hand (Modul an USB, z. B. COM14): `config {…}`, `config?`, `cal show` (Kalibrierung
  unverändert), Upload über WLAN, zweiter Flash → das alte Token bekommt 401.
