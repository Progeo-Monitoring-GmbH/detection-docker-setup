# Störungen und Leckagen in Messreihen erkennen (Ereignis-Suchlauf + Review)

> **Archived 2026-12-03.** Implemented (`progeo/helper/measure_events/`, `/staff/measure-events/`) and extended since (funnel/link rules, scene export). The follow-up design is [../specs/measure_events_nn.md](../specs/measure_events_nn.md); the code is the reference now.

Stand: 2026-11-30 · eigener Branch

## Worum es geht

Die Projekte haben sehr viele Messungen. Darin stecken echte Leckagen, aber
auch viele Störquellen. Heute gibt es nur den Schwellwert-Alarm pro
Einzelmessung (`|WP-EP| > threshold`, `ProgeoMeasurement.evaluate_all`,
`progeo/helper/alarm_evaluation.py`): die **Form** einer Kurve über die Zeit
spielt keine Rolle. Dadurch

- lösen Störungen Alarme aus, die keine Leckage sind, und
- bleiben Leckagen unentdeckt, die den Schwellwert nicht reißen (Beispiel
  Projekt 5968: 23.10. und 18.11.2026, alle Sensoren steigen gleichzeitig
  steil an und fallen danach über Tage gleichmäßig ab - kein Alarm).

Ziel: ein formalisierter **Suchlauf** über die historischen Messungen eines
Projekts, der jeden auffälligen Moment als **Ereignis** erfasst und ihn
bewertet ("mit 90 % Wahrscheinlichkeit Leckage", "mit 40 %
Störsignal-Überlagerung"). Staff-User reviewen die Ereignisse im Detail und
vergeben ein Urteil. Diese Urteile sind zugleich der Trainingsdatensatz für ein
kompaktes neuronales Netz, das später (eigener Branch) auf dem Server als
Hintergrund-Task die Bewertung übernimmt oder ergänzt.

## Begriffe

Code-Präfix `measure_event` / `MeasureEvent` - "signal" ist im Code schon für den
Signal-Messenger und `project_db_signals` belegt.

- **Ereignis** (Code: *measure event*): ein auffälliger Moment eines Geräts -
  Beginn, Ende, betroffene Sensoren, Merkmale, Punktzahlen je Klasse.
  Bewusst **nicht** "Verdachtsstelle": das Wort ist im Portal schon für die
  berechneten räumlichen Leckpunkte belegt (`progeo/helper/suspicion_clusters.py`,
  `docs/mx_peel_suspicion_points.md`).
- **Suchlauf** (Code: *measure event scan*): ein Durchlauf des Commands über ein
  Projekt und einen Zeitraum mit einer bestimmten Erkennungs-Version.
- **Bewertung** (Code: *measure event review*): das Urteil eines Staff-Users zu einem
  Ereignis.
- **Wert eines Sensors**: `|WP-EP|` (`get_pairs`), dazu EP und WP einzeln.

## Klassen

Gleiche Liste für Punktzahlen des Suchlaufs und Urteile im Review (mit dem
Nutzer abgestimmt):

| Schlüssel | Klasse | Typisches Bild |
| --- | --- | --- |
| `leak` | Leckage | gemeinsamer, steiler Anstieg mehrerer (benachbarter) Sensoren, danach **gleichmäßiger Abfall über Tage** |
| `step` | Stufe / Mittelwertsprung | ein oder mehrere Sensoren springen auf ein neues Niveau und **bleiben** dort |
| `box` | Rechteck-Störung | **scharfer** Anstieg und **scharfer** Abfall, oft bei mehreren Sensoren gleichzeitig |
| `spike` | Ausreißer | einzelne Messwerte springen weg und sind sofort zurück |
| `overlay` | Überlagerung | Leckage-Form, auf der zusätzlich Störungen liegen |
| `none` | Unauffällig / sonstiges | Fehlalarm des Suchlaufs oder passt in keine Klasse |

Punktzahlen sind je Klasse 0..1 und müssen sich **nicht** zu 1 summieren
(eine Überlagerung ist Leckage *und* Störung).

Reviewer bewerten genauso abgestuft (mit dem Nutzer abgestimmt): je Klasse
ein Knopf mit Unterknöpfen **0 %, 25 %, 50 %, 75 %, 100 %** ("Ist Leckage -
75 %"). Das ergibt weichere, bessere Trainingsziele als ein einzelnes Label.

## Ziele (dieser Branch)

1. Neue Modelle für Suchlauf, Ereignis und Bewertung.
2. Management-Command `detect_measure_events <project_id>`, regelbasiert:
   findet Ereignisse, berechnet Merkmale und eine Punktzahl je Klasse.
3. Staff-Seite zum Reviewen: Liste aller Ereignisse, Detailansicht mit
   Kurven, Urteil + Kommentar setzen.
4. Export der bewerteten Ereignisse als Trainingsdaten (feste Fensterform).

## Nicht-Ziele (jetzt)

- Das neuronale Netz selbst (Training, Inferenz) - eigener Branch.
- Regelmäßige Celery-Läufe. Später als Hintergrund-Task ähnlich
  `evaluate_measurements`; der Aufbau hier muss das nur ermöglichen.
- Anzeige für Kunden. Alles ist Staff-only.
- Geräte ohne EP/WP-Paare (IMEI-Widerstände in `raw_data["samples"]`) und
  Klimageräte (`smartex io`) - werden übersprungen. *(meine Entscheidung)*

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- **Die Alarmlogik ändert sich** - Alarme, Schwellwerte, Störungsprofil,
  `ProgeoAlarm`-Status bleiben exakt wie heute (mit dem Nutzer abgestimmt).
- **Messdaten werden verändert** - der Suchlauf liest nur; er schreibt nur in
  die neuen Tabellen.
- **Bewertungen gehen verloren**, weil ein Suchlauf neu gerechnet wird.
- **Reviewer ertrinken in Ereignissen** - tausende Mini-Ausschläge pro
  Projekt machen das Review unbenutzbar. *(meine Vermutung, bitte prüfen)*
- Kunden sehen irgendetwas davon.
- Schwere Abhängigkeiten in der Produktion (torch, pandas, scipy) in diesem
  Branch. Heute ist nur numpy installiert, und das reicht.

## Was die Daten zeigen (Recon auf den lokalen Kopien)

Lokal ausgewertet, `|WP-EP|` ohne Störungsprofil:

- **5968** (1 Gerät, 163 Sensoren, 5.968 Messungen 07.08.-20.11.,
  Takt meist 30 min, einige Doppelmessungen im Abstand < 1 min):
  - 23.10.: ~25 Sensoren steigen in wenigen Stunden, nach 4-5 Tagen sind
    nur noch ~17 % des Anstiegs übrig, Abfall gleichmäßig über ~1 Woche →
    Leckage-Form.
  - 09.08.: ähnlich steiler Anstieg, ähnlich viele Sensoren, nach 4-5 Tagen
    noch ~80 % übrig → eher Stufe.
  - 18.11.: steiler Anstieg; lokal endet die Kopie am 20.11., der Abfall ist
    nur auf Staging sichtbar. Ein Ereignis kurz vor Datenende ist also noch
    **nicht beurteilbar** - das muss das System abbilden.
  - Ende Aug. bis Mitte Sep.: wiederkehrendes Sägezahnmuster (Anstieg alle
    2-4 Tage, danach Abfall). Ursache unklar; ein guter Testfall für `none`
    oder `step`.
- **5838** (1 Gerät, 446 Sensoren, 24.790 Messungen 10.08.-19.11.,
  Takt ~1 min):
  - Sensor 31 springt mehrfach zwischen ~0 und ~270, scharfe Kanten in
    beide Richtungen, **nur WP springt, EP bleibt ruhig** → Rechteck-Störung
    wie aus dem Lehrbuch.
  - Mehrere Sensoren dauerhaft bei ~230-283 (nahe Anschlag), andere flackern
    nur um ±1 Zähler (ganzzahlige Werte).
  - Der Mittelwert sinkt in Stufen (u. a. 07.10., 20.10.).

Folgerungen für die Erkennung:

- Der **Anstieg allein trennt nicht** - Leckage und Störung steigen beide
  steil. Entscheidend ist, **was danach passiert**: Restniveau nach einigen
  Tagen und Form/Schärfe des Abfalls.
- Takte reichen von 1 min bis 30 min (und das Datenintervall eines Geräts
  ist 3600 s Standard) → vor der Auswertung auf ein **einheitliches
  Zeitraster** bringen.
- Werte sind ganzzahlig und oft über lange Strecken konstant: eine robuste
  Streuung (MAD der Differenzen) wird oft 0. Die Rauschschätzung braucht eine
  **Untergrenze** (z. B. 1 Zähler).
- Ob EP, WP oder beide springen, ist ein starkes Merkmal.

## Datenmodell

Alle drei Modelle liegen in der **Projektdatenbank** (in `project_models()`
aufnehmen, Reihenfolge Eltern vor Kindern), weil sie an Geräten und Messungen
des Projekts hängen und es keine Links über Datenbanken hinweg gibt. *(meine
Entscheidung)* User ist in die Projektdatenbanken gespiegelt
(`mirrored_models`), der FK auf den Reviewer funktioniert also.

Die Migration legt der Nutzer selbst an und spielt sie ein
(`makemigrations`/`migrate` nicht vom Builder ausführen).

### `ProgeoMeasureEventScan` (Suchlauf)

| Feld | Bedeutung |
| --- | --- |
| `project_id` | Projekt |
| `device` (FK, null) | nur dieses Gerät, sonst alle des Projekts |
| `period_from`, `period_to` | ausgewerteter Zeitraum (`last_fetched`) |
| `detector_version` | Version der Regeln/Parameter, z. B. `"rules-1"` |
| `params` (JSON) | alle wirksamen Parameter (Raster, Schwellen, Fenster) - macht den Lauf reproduzierbar |
| `started_at`, `finished_at`, `status` | `running` / `done` / `failed` |
| `stats` (JSON) | Anzahl Messungen, Geräte, Ereignisse je Klasse, Laufzeit |
| `created_by` (FK User, null) | wer ihn gestartet hat (Command: null oder `--user`) |

### `ProgeoMeasureEvent` (Ereignis)

| Feld | Bedeutung |
| --- | --- |
| `scan` (FK) | Suchlauf, der es zuletzt gefunden oder aktualisiert hat |
| `device` (FK) | Gerät |
| `onset_at` | Beginn (erster Rasterpunkt des Anstiegs) |
| `peak_at` | Zeitpunkt des Maximums |
| `end_at` (null) | Rückkehr zur Grundlinie; null = noch nicht zurück |
| `complete` | genug Nachlauf vorhanden, um den Abfall zu beurteilen (siehe unten) |
| `sensor_orders` (Array int) | betroffene Sensoren (`sensor_order`, nicht Pair-Index; über `device.sensor_order_of(idx, ts)`) |
| `features` (JSON) | Merkmale (siehe unten), mit Version |
| `scores` (JSON) | `{klasse: 0..1}` für alle sechs Klassen |
| `predicted` | Klasse mit höchster Punktzahl (für Filter/Sortierung) |
| `magnitude` | Stärke für die Sortierung (z. B. Summe der Anstiege) |
| `review_count` | Anzahl Bewertungen (abgeleitet; > 0 friert das Ereignis ein) |

Index auf (`device`, `onset_at`).

### `ProgeoMeasureEventReview` (Bewertung)

| Feld | Bedeutung |
| --- | --- |
| `event` (FK) | Ereignis |
| `user` (FK User) | Reviewer |
| `ratings` (JSON) | `{klasse: 0/25/50/75/100}` - nur die Klassen, die der Reviewer bewertet hat; mindestens eine |
| `comment` | Freitext |
| `created_at`, `updated_at` | Zeitpunkte |

**Jeder Staff-User** kann bewerten, und mehrere Bewertungen desselben
Ereignisses durch verschiedene Reviewer sind ausdrücklich erwünscht: sie
erhöhen die Genauigkeit (mit dem Nutzer abgestimmt). Pro Reviewer und
Ereignis gibt es eine Bewertung; bewertet er erneut, wird seine ersetzt.
*(meine Entscheidung)* Abweichungen zwischen Reviewern werden im Export
sichtbar gemacht, nicht aufgelöst; zusätzlich wird je Klasse der Mittelwert
über alle Reviewer berechnet.

### `ProgeoMeasureEventIndex` (Übersicht, in `default`)

Die Review-Liste zeigt **alle Projekte** auf einmal (mit dem Nutzer
abgestimmt), mit schnellem Filter. Bei ~1000 Projektdatenbanken wäre eine
Abfrage pro Datenbank je Seitenaufruf zu langsam für Sortieren und Blättern.
Deshalb gibt es eine schmale Übersichtstabelle in `default`, eine Zeile je
Ereignis. *(meine Entscheidung)*

| Feld | Bedeutung |
| --- | --- |
| `project_id`, `event_id` | wo das Ereignis liegt (eindeutig zusammen; kein FK über Datenbanken) |
| `device_id`, `device_label` | Gerät und Modell-Bezeichnung für die Liste |
| `location` (FK, null) | Objekt (liegt in `default`), für Name und Filter |
| `onset_at`, `sensor_count`, `predicted`, `predicted_score`, `magnitude`, `complete` | Spalten, nach denen die Liste filtert und sortiert |
| `review_count`, `reviewer_ids` (Array int), `mean_ratings` (JSON) | Anzahl Bewertungen, wer schon bewertet hat (für "von mir noch nicht bewertet"), Mittelwert je Klasse |

- Geschrieben vom Suchlauf (anlegen, aktualisieren, löschen zusammen mit dem
  Ereignis) und beim Speichern einer Bewertung (`review_count`,
  `reviewer_ids`, `mean_ratings`).
- Die Projektdatenbank bleibt die Quelle der Wahrheit. Ein Command
  `rebuild_measure_event_index [<project_id> ...]` baut die Übersicht aus den
  Projektdatenbanken neu auf, falls sie auseinanderläuft.
- Detail, Kurven und Bewertungen werden immer aus der Projektdatenbank
  gelesen.

### Geräte verschieben, Projekte zusammenführen

Wird ein Gerät verschoben oder ein Projekt in ein Hauptprojekt
zusammengeführt (`progeo/helper/project_db_move.py`), wandern seine
Ereignisse, Bewertungen und die zugehörigen Suchläufe **mit**, wie die übrige
Historie. `sensor_orders` werden dabei um `sensor_shift` verschoben, die
Übersicht in `default` bekommt das neue `project_id`/`event_id`. Ein
Cascade-Delete von Bewertungen darf dabei nie passieren; die Move-Tests
werden um diesen Fall ergänzt. *(meine Entscheidung, folgt dem Umgang mit
der Messhistorie)*

## Der Suchlauf

```text
manage.py detect_measure_events <project_id>
    [--device <id>] [--from YYYY-MM-DD] [--to YYYY-MM-DD]
    [--include-archived] [--dry-run] [--user <username>]
```

- Läuft auf der Projektdatenbank (`project_db_for(project_id)`), Gerät für
  Gerät, mit `release_connection` danach (siehe `project_dbs.py`).
- `--dry-run`: rechnet und gibt eine Zusammenfassung aus, schreibt nichts.
- Archivierte Messungen (`archived=True`, Test-/Fehldaten) bleiben
  standardmäßig draußen. *(meine Entscheidung)*
- Es werden die gespeicherten EP/WP-Werte **ohne** Störungsprofil
  ausgewertet: das Profil ist ein statischer Sockel für die Anzeige und würde
  genau die Formen verfälschen, um die es geht. *(meine Entscheidung)*
- Die Logik steckt in einem Modul ohne Django-Abhängigkeit (z. B.
  `progeo/helper/measure_events/`): Eingabe Zeitstempel + EP/WP-Matrizen
  (+ Sensorpositionen, Regenereignisse), Ausgabe Ereignisse mit Merkmalen und
  Punktzahlen. Command und späterer Celery-Task sind nur dünne Hüllen darum;
  das spätere Netz bekommt dieselbe Eingabe und liefert dieselbe Ausgabe.

### Schritte

1. **Laden** pro Gerät: `last_fetched`, EP, WP für den Zeitraum plus
   Vorlauf (für die Grundlinie) und Nachlauf. Als `float32`-Matrizen
   Zeit × Sensor (5838: ~25k × 446 - passt problemlos in den Speicher; bei
   sehr langen Zeiträumen in Jahresblöcken mit Überlappung).
2. **Raster**: auf ein festes Zeitraster bringen (Vorschlag 30 min, Median je
   Zelle, dazu Min/Max je Zelle, damit scharfe Kanten und Ausreißer bei
   Minuten-Takt nicht verloren gehen). Lücken > 24 h (wie `_offline_spans`)
   markieren; über eine Lücke hinweg wird keine Flanke erkannt, aber ein
   Niveauwechsel über eine Lücke (Neustart) ist ein Merkmal.
3. **Grundlinie und Rauschen** je Sensor: gleitender Median des Vorlaufs
   (z. B. 3 Tage), Rauschen = robuste Streuung der Rasterdifferenzen mit
   Untergrenze 1 Zähler.
4. **Kandidaten** je Sensor: Zeitpunkte, an denen der Median eines kurzen
   Fensters danach um mehr als *k* × Rauschen **und** mehr als eine absolute
   Mindesthöhe über dem davor liegt (steigend und fallend). Ausreißer
   (`spike`) separat: einzelne Rasterzellen, deren Min/Max weit vom
   Nachbar-Median abweicht.
5. **Gruppieren** zu Ereignissen: Kandidaten desselben Geräts, deren Beginn
   innerhalb weniger Rasterschritte liegt, werden ein Ereignis (gleichzeitige
   Anstiege mehrerer Sensoren). Ein einzelner Sensor kann auch ein Ereignis
   sein.
6. **Merkmale** berechnen (unten).
7. **Punktzahlen** je Klasse aus den Merkmalen (unten).
8. **Speichern** mit Abgleich gegen vorhandene Ereignisse (unten).

### Merkmale (`features`)

Pro Ereignis; wo sinnvoll als Median/Spanne über die betroffenen Sensoren.

- **Umfang**: Anzahl betroffener Sensoren, Anteil an allen Sensoren des
  Geräts, räumliche Nähe (mittlerer Abstand über `ProgeoMeasurePoint.x/y`,
  falls vorhanden; Leckagen sind eher benachbart, Störungen des ganzen
  Geräts betreffen eher alle).
- **Gleichzeitigkeit**: Streuung der Anstiegszeitpunkte, Ähnlichkeit der
  Kurvenformen (Korrelation).
- **Anstieg**: Höhe (absolut und in Rauschen-Einheiten), Anstiegsdauer
  10 → 90 %, größter Einzelschritt / Höhe.
- **Verlauf danach**: Restniveau nach 1 / 3 / 5 Tagen als Anteil der Höhe;
  Güte einer exponentiellen Abklingkurve (R², Zeitkonstante); Glätte des
  Abfalls.
- **Rückkehr**: Schärfe der fallenden Flanke (größter Einzelschritt nach
  unten / Höhe), Dauer bis zur Grundlinie, Gesamtdauer.
- **EP/WP**: Anteil der Änderung, der aus EP bzw. WP kommt.
- **Umfeld**: Regenereignis in den 48 h davor (`ProgeoRainEvent`), Lücke
  oder Neustart direkt davor, Werte nahe Anschlag (Sättigung), Schwellwert
  gerissen ja/nein (nur als Merkmal - die Alarmlogik bleibt unberührt).
- **Vollständigkeit**: wie viel Nachlauf existiert.

### Punktzahlen (`scores`)

- Erste Version: nachvollziehbare Regeln je Klasse, z. B. `leak` hoch bei
  steilem gemeinsamem Anstieg + Restniveau nach 5 Tagen klein + gute
  Abklingkurve + weiche fallende Flanke; `box` hoch bei scharfer fallender
  Flanke + Rückkehr auf die Grundlinie; `step` hoch bei Restniveau ≈ 1;
  `spike` bei Dauer ≤ 1-2 Rasterzellen. Jede Regel als logistische Funktion
  über wenige Merkmale → Werte 0..1.
- Diese Werte sind anfangs **Punktzahlen, keine geeichten
  Wahrscheinlichkeiten**. Die Oberfläche zeigt sie als Prozent, kennzeichnet
  aber, dass die Erkennung noch nicht geeicht ist (Hinweis + Version).
  Eichen (z. B. isotonisch je Klasse, numpy) wird möglich, sobald genug
  Bewertungen existieren - das ist der Weg zu echten "90 %".
- Ein Ereignis, das noch nicht `complete` ist, bekommt höchstens eine
  vorläufige Bewertung (`leak`/`step`/`box` sind ohne Nachlauf nicht
  unterscheidbar) und wird beim nächsten Lauf neu bewertet.

### Vollständigkeit

`complete = True`, sobald nach `peak_at` ein Nachlauf von mindestens *N*
Tagen (Vorschlag 5) vorliegt oder das Ereignis vorher zur Grundlinie
zurückgekehrt ist. Ereignisse kurz vor Datenende (5968, 18.11. auf der
lokalen Kopie) sind `complete = False`.

### Wiederholte Läufe, Bewertungen bleiben

- Ein neuer Lauf über denselben Zeitraum gleicht jedes gefundene Ereignis
  mit den vorhandenen desselben Geräts ab (Zeiträume überlappen und
  Sensoren überschneiden sich deutlich). Treffer: Merkmale, Punktzahlen,
  `complete`, `scan` werden aktualisiert; die Bewertungen bleiben am
  Ereignis.
- **Bewertete Ereignisse sind eingefroren**: `onset_at`, `peak_at`,
  `end_at` und `sensor_orders` ändern sich nach der ersten Bewertung nicht
  mehr, damit das Trainingsfenster genau dem entspricht, was der Reviewer
  gesehen hat. Ein neuer Lauf darf nur Merkmale, Punktzahlen und
  `complete` aktualisieren. Findet er ein Ereignis, das ein bewertetes
  überlappt, gilt es als Treffer für das bewertete; es entsteht kein
  Duplikat daneben. *(meine Entscheidung)*
- Unvollständige Ereignisse dürfen bewertet werden (der Reviewer kennt den
  weiteren Verlauf vielleicht von Staging); der Export trägt `complete` mit.
- Ein vorhandenes Ereignis, das der neue Lauf nicht mehr findet, wird
  gelöscht **nur wenn es keine Bewertung hat**. Bewertete Ereignisse
  werden nie gelöscht (sie sind Trainingsdaten).
- Läufe mit neuer `detector_version` funktionieren genauso; die Version am
  Ereignis zeigt, mit welchen Regeln es zuletzt gerechnet wurde.

### Menge begrenzen

Ein Ereignis wird nur angelegt, wenn es eine Mindesthöhe (absolut und
relativ zum Rauschen) erreicht; Ausreißer-Ereignisse eines Sensors werden
pro Tag zusammengefasst. Der Lauf gibt am Ende die Anzahl je Klasse aus.
Zielgröße: wenige Dutzend bis wenige Hundert Ereignisse pro Gerät und Jahr,
nicht Tausende - die Parameter sind daran auszurichten (5838 und 5968 als
Prüfstein).

## Review-Seite (Staff)

Rechte (mit dem Nutzer abgestimmt):

- **Staff und Superuser**: Ereignisse sehen und bewerten.
- **Nur Superuser**: Suchlauf über die Oberfläche starten, Trainingsdaten
  exportieren.
- Alle anderen: 403.

Im Code wie überall Staff und Superuser getrennt prüfen (nicht über eine
gemeinsame Abkürzung für beides). Bootstrap/react-bootstrap, Styles in CSS-Dateien neben den
Komponenten, Tabellen über SearchableDataTable, Zoom nur mit
Strg+Mausrad (`wheelZoom.tsx`), Handy-Layout wie üblich
(`useMobileColumns`, `FullscreenFrame`).

### Liste

Eigene Seite (z. B. `/staff/measure-events`) über **alle Projekte**, gelesen
aus der Übersicht in `default`; von der Analyse-Seite eines Projekts mit
gesetztem Projektfilter verlinkt. Spalten: Projekt/Objekt, Gerät (Modell,
`device_model()`), **Beginn**, Anzahl Sensoren, vorhergesagte Klasse mit
**Punktzahl**, vollständig ja/nein, Anzahl Bewertungen, Mittelwert der
Bewertungen (stärkste Klasse). Schneller Filter wie auf den übrigen Listen:
Suchfeld (Projekt, Objekt, Gerät) plus Klasse, "von mir noch nicht bewertet"
(Standard) / alle, vollständig.

**Reihenfolge zufällig je Staff-User** (mit dem Nutzer abgestimmt): so
verteilen sich die Reviewer über viele Ereignisse statt alle dieselben
ersten zu bewerten. Die Reihenfolge ist pro User fest (Hash aus User-ID und
Ereignis), damit Blättern und "nächstes" stabil bleiben, aber für jeden User
anders. Ereignisse mit weniger Bewertungen kommen zuerst; innerhalb gleicher
Anzahl entscheidet die Zufallsreihenfolge. *(meine Entscheidung, für breite
Abdeckung)* Sortieren nach Spalten bleibt per Klick möglich. "Nächstes
Ereignis" nach dem Speichern folgt der aktuellen Liste.

### Detail

- Kurven der betroffenen Sensoren mit Vor- und Nachlauf (Vorschlag: 3 Tage
  davor bis 7 Tage danach), Beginn/Peak/Ende markiert. Umschalter
  `|WP-EP|` / EP / WP. Daneben der Gerätemittelwert und optional die
  übrigen Sensoren blass im Hintergrund. Wiederverwendung der Bausteine aus
  `MeasurementSamplesCompareChart` ist erwünscht, wo es passt.
- Lage der betroffenen Sensoren auf dem Lageplan, falls Positionen
  vorhanden. *(optional, Builder entscheidet nach Aufwand)*
- Merkmale als kompakte Tabelle, Punktzahlen aller Klassen als Balken.
- Bewertung, auf Tempo ausgelegt: sechs Zeilen (eine je Klasse), jede mit
  den Unterknöpfen 0 / 25 / 50 / 75 / 100 %. Ein Klick setzt den Wert, ein
  zweiter Klick auf denselben nimmt ihn zurück. Kommentar optional.
  Speichern springt direkt zum nächsten Ereignis. Tastatur *(meine
  Entscheidung)*: 1-6 wählt die Klassenzeile, 0-4 setzt darin 0-100 %
  (zweistufig: erst Zeile, dann Stufe), Enter speichert.
- Bisherige Bewertungen anderer Reviewer erst **nach** dem eigenen Speichern
  sichtbar, damit sie das eigene Urteil nicht beeinflussen *(meine
  Entscheidung)*; Anzahl der Bewertungen ist immer sichtbar.
- Wichtige Daten (Namen, Zeitpunkte, Werte) fett.

### API

DRF-Endpunkte, Rechte wie oben, 403 sonst:

- Liste der Ereignisse über alle Projekte (aus der Übersicht; gefiltert,
  sortiert, paginiert serverseitig).
- Detail eines Ereignisses (`project_id` + `event_id`) inkl. Rasterdaten des
  Fensters (die Kurven werden serverseitig aus den Messungen gelesen, nicht
  im Ereignis gespeichert).
- Bewertung anlegen.
- Optional, nur Superuser: Suchlauf für ein Projekt über die Oberfläche
  starten (als Celery-Task). *(Builder entscheidet; Command reicht für
  diesen Branch)*

## Export für das spätere Netz

```text
manage.py export_measure_events [<project_id> ...] --out <dir>
    [--include-unreviewed]
```

- Standard: nur bewertete Ereignisse.
- Jedes Ereignis wird als **Fenster fester Form** geschrieben: Raster 30 min,
  3 Tage vor `onset_at` bis 7 Tage danach (= 480 Zeitschritte). Kanäle je
  betroffenem Sensor: EP, WP, `|WP-EP|`, alle bezogen auf die Grundlinie des
  Sensors und in Rauschen-Einheiten skaliert; dazu eine Maske für fehlende
  Werte und ein Kanal Gerätemittelwert. *(meine Entscheidung zur Form; die
  genauen Werte stehen in den Parametern des Exports und sind dort
  festgehalten)*
- Ausgabe: eine `.npz` mit den Fenstern plus eine `labels.csv` (Ereignis-ID,
  Projekt, Gerät, Sensoren, Beginn, Bewertungen je Reviewer als
  `{klasse: 0..100}`, Mittelwert je Klasse, Anzahl Reviewer, Merkmale,
  Punktzahlen, Erkennungs-Version, Export-Parameter). Die Mittelwerte sind
  die weichen Trainingsziele für das Netz.
- Dieselbe Funktion, die das Fenster baut, nutzt später der Inferenz-Task -
  Training und Betrieb sehen exakt dieselbe Eingabe.

## Spätere Schritte (nicht in diesem Branch, nur damit der Aufbau passt)

- **Netz**: kompakt (z. B. kleines 1D-CNN über die Fenster pro Sensor plus
  Aggregation über die Sensoren eines Ereignisses), trainiert offline auf dem
  Export; Inferenz auf dem Server als Celery-Task ähnlich
  `evaluate_measurements`. Für die Inferenz ohne schwere Abhängigkeit z. B.
  ONNX-Runtime - zu entscheiden im Netz-Branch.
- **Regelmäßige Läufe**: Celery-Task über neue Messungen, aktualisiert
  unvollständige Ereignisse.
- **Eichung** der Punktzahlen auf die Bewertungen.
- Eventuell Anzeige für Kunden - erst wenn man der Bewertung traut.

## Prüfen

- Unit-Tests des Erkennungsmoduls mit synthetischen Kurven (Leckage mit
  exponentiellem Abfall - Vorlage: `demo_account.py`; Stufe; Rechteck;
  Ausreißer; Überlagerung; Minuten- und 30-Minuten-Takt; ganzzahliges
  Flackern), jeweils erwartete Klasse vorn.
- Tests für Command (Abgleich bei Wiederholung, bewertete Ereignisse bleiben
  und sind eingefroren, `--dry-run` schreibt nichts, Übersicht in `default`
  stimmt), Move/Merge (Ereignisse und Bewertungen wandern mit,
  `sensor_shift` angewandt) und API (Staff bewertet, nur Superuser
  startet/exportiert, alle anderen 403).
  Test-Daten mit erfundenen Namen und `@progeo.com`-Adressen.
- Lauf auf den lokalen Kopien von **5968** und **5838** als Plausibilitätsprüfung:
  - 5968, 23.10.: Ereignis mit vielen Sensoren, `leak` vorn.
  - 5968, 09.08.: `step` vor `leak`.
  - 5838, Sensor 31: mehrere `box`-Ereignisse.
  - Anzahl Ereignisse je Gerät in der Zielgröße.
- Alarm-Tests laufen unverändert grün (Alarmlogik unberührt).

## Entschieden (mit dem Nutzer)

- Ziel: Ereignisse finden und mit Wahrscheinlichkeiten je Klasse bewerten;
  Staff reviewt im Detail; dafür neue Django-Modelle.
- Suchlauf als Django-Command auf einem bestimmten Projekt, über historische
  Daten.
- Netz später, auf dem Server als Hintergrund-Task ähnlich den
  Alarm-Auswertungen - nicht auf den Controllern.
- Umfang dieses Branches: Modelle, Command (Regeln), Review-Seite, Export.
  Kein Netz, keine regelmäßigen Läufe, nichts für Kunden.
- Die sechs Klassen oben.
- Alarmlogik bleibt unverändert.
- Review-Liste über alle Projekte, mit schnellem Filter.
- Bewerten mit Knöpfen je Klasse und Unterknöpfen 0/25/50/75/100 %.
- Jeder Staff-User darf bewerten; mehrere Bewertungen je Ereignis sind
  erwünscht.
- Reihenfolge der Ereignisse zufällig je Staff-User, für breite Abdeckung.
- Staff und Superuser bewerten; Suchlauf über die Oberfläche und Export nur
  Superuser.

## Dem Builder überlassen

- Genaue Parameter (Raster, Fensterlängen, *k*, Mindesthöhen,
  Regelgewichte) - an 5968/5838 und den synthetischen Fällen ausrichten und in
  `params` des Suchlaufs festhalten.
- Wie die Kandidatensuche im Detail funktioniert (Fenster-Median-Differenz,
  CUSUM o. ä.), solange numpy-only.
- Aufteilung der Frontend-Komponenten und Wiederverwendung vorhandener
  Diagramm-Bausteine.
- Ob der Lageplan im Detail erscheint und ob der Suchlauf auch über die
  Oberfläche startbar ist.
