# Leckage und Klima in einem Objekt (Tabs auf Status und Analyse)

> **Archived 2026-12-03.** Implemented (Leckage/Klima tabs, `frontend/src/components/ui/DeviceKindTabs.tsx`, `progeo/tests/test_device_kinds.py`). Kept as the design record; the code is the reference now.

Stand: 2026-11-27

## Worum es geht

Eine M5 misst Leckage (Samples ihrer Sensoren) und über RS485 (XY-MD04) das
Klima (Temperatur/Feuchte). Bisher müssen die RS485-Sensoren in ein eigenes
Projekt; im Leckage-Projekt "landen sie, werden aber nicht angezeigt"
(Kommentar in `device_provisioning.py`, Validierung "rs485_project_id must
differ from the leak project").

Ziel: Leckage und Klima eines Objekts werden im **selben Objekt** gezeigt, auf
**Status** und **Analyse**, als Tabs. Ladezeit ist dem Nutzer sehr wichtig:
der nicht aktive Tab wird im Hintergrund vorgeladen, sobald der aktive fertig
geladen hat, damit der Wechsel sofort geht.

## Ziele

- Ein Objekt mit Leckage- und Klimageräten zeigt auf Status und Analyse Tabs
  **"Leckage"** und **"Klima"**.
- Ein Objekt mit nur einer Geräteart sieht aus wie heute (keine Tabs).
- Der inaktive Tab lädt seine Daten, sobald der aktive fertig geladen ist;
  der Wechsel zeigt dann ohne neue Wartezeit an.
- RS485-Sensoren einer M5 gehen standardmäßig ins Objekt der M5.

## Nicht-Ziele (jetzt)

- Klimasensoren auf dem Lageplan eines Leckage-Objekts platzieren, Klima-
  Heatmap dort. Kommt später; im Klima-Tab eines gemischten Objekts gibt es
  nur die Diagramme (ClimateChart & Co.), keine Klima-Heatmap.
- Andere Mischungen als Leckage + Klima (z. B. dm + mx-va in einem Objekt).
- Änderungen an Alarmen: Klimawerte lösen weiterhin keine Alarme aus.

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Spürbar längere Ladezeit des ersten (aktiven) Tabs, weil der andere
  gleichzeitig lädt - das Vorladen beginnt erst, wenn der aktive fertig ist.
- Der Tab-Wechsel löst ein sichtbares Neuladen aus (Spinner), obwohl
  vorgeladen wurde.
- Klimamessungen verfälschen die Leckage-Ansicht: Messbereich, verfügbare
  Zeiträume, "Letzte Messung", KPIs ("Anlage online"), Heatmap-Frames.
- Reine Leckage- oder reine smartex-io-Objekte verhalten sich anders als heute.

## Begriffe

- **Klimagerät**: `ProgeoDevice.type == "smartex io"` (LoRaWAN-Funk oder RS485
  an einer M5, Modell "RS485" über `device_model_of`). Seine Messungen tragen
  humidity/temperature/battery, keine Samples.
- **Leckagegerät**: jedes andere Gerät des Objekts (Samples).
- **Art** (`kind`): `"leak"` oder `"climate"`.

Hinweis: Die smartex-io-Umstellung (Gerätetyp `"smartex io"`, Projekttyp 10 =
Klima, `device_model_of`) ist Voraussetzung und muss im Stand enthalten sein.

## Entschieden (mit dem Nutzer)

- Kombination: M5 mit Leckage + RS485-Klima. Seiten: Status und Analyse.
- Klima im gemischten Objekt: erstmal nur Diagramme, Lageplan später.
- Auf Mobile und Tablet wechselt ein **Wischen** (horizontal) zwischen den
  Tabs.
- Die UI weist durch **regelmäßiges Blinken** darauf hin, dass hier gewechselt
  werden kann.
- **Offline-Fall für Klimasensoren**: Schickt ein Klimasensor (z. B. RS485) im
  Leckage-Objekt keine Werte mehr, löst er wie ein Leckagegerät einen
  Offline-Fall mit Benachrichtigung aus - erkennbar als Klimasensor.

## Entschieden (meine Calls - zur Prüfung)

1. **Welche Tabs**: aus den Geräten des Objekts. Das Backend liefert im
   Objekt-Detail (`LocationDetail`) ein Feld `device_kinds`: Liste der
   vorhandenen Arten in fester Reihenfolge `["leak", "climate"]`. Ein Objekt
   vom Projekttyp smartex io (10) ist immer `["climate"]` (wie heute), auch
   ohne Geräte; ein anderes Objekt ohne Geräte `["leak"]`.
2. **Tab-Reihenfolge/Default**: "Leckage" zuerst und aktiv. Der aktive Tab
   steht in der URL (`?tab=climate`), damit Links und Eskalationen ihn
   behalten; ohne Parameter: der erste.
3. **Backend filtert nach Art**: `?kind=leak|climate` an
   `measurement-range` und `latest-measurement`, `?kind=leak` an `heatmap`.
   Die Alarm-Endpunkte (`alarm/clusters`, `alarm/computed-clusters`) brauchen
   keinen Filter (Klimageräte erzeugen keine Alarme). Ohne `kind` bleibt alles wie heute (alle Geräte) -
   rückwärtskompatibel für reine Objekte. `leak` = Geräte mit Typ ungleich
   `"smartex io"` (inkl. NULL), `climate` = Typ `"smartex io"`.
   `climate` braucht nur `measurement-range` und `latest-measurement`; `/climate/`
   filtert schon auf Klimawerte.
4. **Live-Meldungen mit Art**: `notify_location_status` schickt `kind` mit
   (`"climate"` für Geräte vom Typ smartex io, sonst `"leak"`). Der
   LoRaWAN/RS485-Ingest (`catch_lorawan_data`) meldet künftig auch (heute
   meldet nur der Sample-Ingest). Das Frontend lädt nur den Tab dieser Art
   neu und springt nur dort auf "Letzte Messung" (siehe vorheriges Feature).
   Toast für beide Arten, wie heute (ohne Messberechtigung nur der Toast).
   Die "neue Daten?"-Prüfung (latest-measurement) läuft je Art.
5. **Vorladen**: Der inaktive Tab wird gemountet, sobald der aktive Tab
   "fertig geladen" meldet (erste Daten da, kein Ladeindikator mehr), aber
   unsichtbar (`hidden`/`display:none`). Er bleibt danach gemountet: seine
   Daten bleiben aktuell (Live-Updates), der Wechsel schaltet nur die
   Sichtbarkeit um. Diagramme (Plotly) müssen beim Sichtbarwerden ihre Größe
   neu bestimmen (Resize auslösen) - sonst bleiben sie 0 px breit.
   Ist der aktive Tab nach 10 s noch nicht fertig, wird trotzdem vorgeladen
   (ein hängender Request soll den anderen Tab nicht blockieren).
6. **Provisionierung**: RS485 ohne Projektnummer = Objekt der M5
   (`rs485_project_id` optional; `rs485_path` nimmt dann schon heute
   `plan["project_id"]`). Die Validierung "must differ from the leak project"
   entfällt. Der Kommentar in der erzeugten `platform_config.h` sagt: ohne
   eigene Nummer erscheinen die Klimawerte im Klima-Tab des Leckage-Objekts;
   mit eigener Nummer in einem eigenen smartex-io-Objekt (wie bisher).
   Frontend (DeviceProvisionPanel): Projektnummer-Feld optional, Hinweistext
   entsprechend; `rs485Valid` akzeptiert leer.
7. **Leckage-Ansicht ohne Klimageräte**: Messbereich, Heatmap, KPIs und
   Geräteliste der KPIs im Leckage-Tab rechnen nur mit Leckagegeräten (über
   `kind=leak`). Die Heatmap-Abfrage darf Klimamessungen ohnehin nicht als
   Frames liefern.
8. **Analyse**: dieselben Tabs; Klima-Tab = `AnalyseClimateSection` ohne
   Klima-Heatmap (keine platzierten Klimasensoren), Leckage-Tab = heutige
   Leckage-Analyse. Vorladen wie auf Status.
9. **Tab-UI**: react-bootstrap `Nav variant="tabs"` (nur Bootstrap, kein MUI),
   Styles in einer CSS-Datei neben der Komponente, Labels über i18n
   (`status_tab_leak` "Leckage"/"Leak", `status_tab_climate` "Klima"/"Climate").
   Auf Telefonen (≤ 640 px) volle Breite, Tabs nebeneinander.
10. **Demo**: keine Änderung nötig (das Demo hat getrennte Objekte).
11. **Wischen - wo**: Geräte mit Touch als Hauptzeiger (`(pointer: coarse)`),
    also Telefone und Tablets - unabhängig von der Breite. Desktop: nur Klick
    auf die Tabs.
12. **Wischen - Geste**: horizontal über den Tab-Inhalt, mindestens 60 px und
    deutlich horizontaler als vertikal (|dx| > 2·|dy|); links wischen = nächster
    Tab, rechts = vorheriger, am Rand nichts. Vertikales Scrollen der Seite
    bleibt unberührt. Keine Geste, wenn sie in einem Element beginnt, das
    horizontale Gesten selbst braucht: Zeit-Slider/Range-Inputs, der Lageplan
    (Pan/Zoom), Plotly-Diagramme im Zoom-/Pan-Modus, horizontal scrollende
    Tabellen. Der Wechsel ist derselbe wie per Klick (URL `?tab=`, Vorladen
    unverändert); kurze Slide-Animation (≤ 200 ms) - nicht bei
    `prefers-reduced-motion`.
13. **Blinken**: Nur auf Touch-Geräten (wie 11) und nur wenn es Tabs gibt.
    Der inaktive Tab-Reiter pulsiert sanft (Hervorhebung ein/aus, ca. 1 s) alle
    6 s, solange der Nutzer auf dieser Seite noch nicht gewechselt hat. Nach
    dem ersten Wechsel (Wischen oder Tippen) hört es für diesen Browser auf
    (localStorage, fehlertolerant); wer nie wechselt, sieht es weiter.
    Bei `prefers-reduced-motion` kein Blinken, stattdessen dauerhaft ein
    kleiner Wisch-Hinweis (Pfeil-Symbol) am inaktiven Reiter. Farben über die
    bestehenden Bootstrap-/Theme-Variablen, auch im Dark Mode lesbar.

14. **Leckage-Logik ignoriert Klimageräte überall**, nicht nur auf Status/
    Analyse. Jede Stelle, die Leckage-Geräte eines Objekts über
    `ProgeoDevice.filter(location=...)` liest, nimmt nur Leckagegeräte
    (Typ ≠ "smartex io"), u. a.:
    - Readiness/QS (`location_readiness`, `device_ranges`): Klimageräte haben
      keinen `first_sensor_order` und dürfen die Messpunkte nicht "mehrdeutig"
      machen.
    - Analyse-Leckage: `/measurements/` und die Geräteauswahl.
    - CSV/PDF-Exporte und Archiv der Leckagedaten.
    - Login-Warm-up (`login_warmup.py`): ruft `measurement-range`/`heatmap` mit
      `kind=leak` für gemischte Objekte.
    - Ausnahme Offline-Fälle (`notification_cases.detect_offline`): siehe
      Punkt 18 - Klimasensoren lösen dort weiterhin Fälle aus.
    Eine gemeinsame Hilfsfunktion (z. B. `leak_devices(location)` /
    `climate_devices(location)`) statt verstreuter Filter.
15. **Live-Updates Klima**: Reine smartex-io-Objekte bleiben ohne Live-Updates
    (wie heute). Nur in gemischten Objekten lädt eine Klimameldung den
    Klima-Tab still neu, im aktuell gewählten Zeitraum - kein Sprung, denn die
    Klima-Panels haben kein "Letzte Messung". Toast wie bei Leckage.
16. **RS485 landet im Objekt der M5**: Der Ingest erkennt RS485-Geräte an der
    devEui `<M5-Hash>-RS<Adresse>` und legt ein neues Gerät in das Objekt
    (und die Datenbank) des M5-Geräts mit diesem Hash - nicht in "das erste
    Objekt mit dieser Projektnummer". So stimmt es auch nach einem
    Projekt-Merge (M5 im Hauptprojekt, Firmware sendet die alte Nummer).
    Gibt es kein M5-Gerät mit dem Hash, gilt die bisherige Zuordnung über die
    Projektnummer. Ein bestehendes Gerät behält sein Objekt (wie heute).
17. **Analyse-Zeitraum**: Ein gemeinsamer Zeitraum für beide Tabs (wie heute
    eine Einstellung der Seite). Ändert er sich, lädt zuerst der sichtbare Tab;
    der versteckte lädt erst nach, wenn der sichtbare fertig ist (dieselbe
    Regel wie beim Vorladen, gleiche 10-s-Grenze). Leckage-only-Bedienelemente
    (Auflösung, Wärmeprofil, Rauschprofile, Plan-Hotkeys, Exporte) sind nur im
    Leckage-Tab sichtbar.

18. **Offline-Fall Klimasensor** (Nutzer-Entscheidung oben): eigener Fall je
    Gerät wie bei Leckagegeräten, nach dem `data_interval` des Geräts. Für
    RS485 soll das dem an der M5 eingestellten `rs485_interval_sec`
    entsprechen (heute bekommt ein neues Gerät den Default 3600 s); woher der
    Ingest es nimmt (z. B. aus der Provisionierung der M5), bleibt dem Builder
    überlassen. LoRaWAN-Funk: wie heute. Text und Fallliste
    nennen das Gerät mit Modell/Typ (`device_label`, z. B. "RS485 · …"), damit
    klar ist, dass ein Klimasensor fehlt und keine Leckage-Messung.

## Randbedingungen

- Projekt-DB-Split: Abfragen laufen in der DB des Objekts (`location_db`).
- Berechtigungen: Messdaten brauchen `module_measurements_enabled`
  (Staff/Superuser immer); ohne: keine Datenrequests, nur Toasts.
- Tests: Backend pytest mit `--ds=progeo.tests.settings`, Frontend vitest.
  Testdaten mit erfundenen Namen, Adressen @progeo.com.
- Migrationen führt der Nutzer selbst aus; voraussichtlich ist keine nötig.

## Dem Builder überlassen

- Wie "fertig geladen" je Tab ermittelt wird (z. B. ein `onReady`-Callback
  oder ein Ladezustand, den die Tab-Komponente nach oben meldet).
- Ob `device_kinds` per Query (`exists` je Art) oder aus einer vorhandenen
  Geräteabfrage kommt - solange es eine billige Abfrage bleibt.
- Struktur der Komponenten (z. B. eine gemeinsame `DeviceKindTabs`-Komponente
  für Status und Analyse).
- Wie die Live-Revision je Art im Frontend geführt wird.
