# Messereignisse bewerten – Richtlinie

Für alle, die unter `/staff/measure-events/` (oder im Fenster nach dem Login) Ereignisse bewerten.
Die Bewertungen sind die Trainingsdaten des Leckage-Modells
([measure_events_nn.md](measure_events_nn.md)). Einheitliche Bewertungen sind wichtiger als
viele.

## Die Stufen

| Stufe | Bedeutung | wann |
|---|---|---|
| **Definitiv** | sicher diese Klasse | du würdest es einem Kunden so sagen |
| 75 % | wahrscheinlich | spricht klar dafür, ein Rest Zweifel |
| 50 % | unentschieden | zählt im Training kaum – lieber weglassen |
| 25 % | eher nicht | spricht mehr dagegen als dafür |
| **Ausgeschlossen** | sicher nicht diese Klasse | genauso wertvoll wie „Definitiv" |

- **Nur bewerten, was du beurteilen kannst.** Eine Klasse ohne Stufe zählt als „unbekannt",
  nicht als „nein". Raten verschlechtert das Modell.
- **„Ausgeschlossen" bei einer Leckage** auf einem Ereignis, das die Regeln für ein Leck halten,
  ist eines der wertvollsten Signale: Genau diese Verwechslungen soll das Modell lernen.
- Mehrere Klassen dürfen hoch sein (z. B. Leck 75 % und Überlagerung 75 %).
- Bewertet wird **pro Sensor**. Sensoren, die nicht zum Ereignis passen, ruhig anders bewerten
  als die übrigen.

## Woran man die Klassen erkennt

- **Leck**: rascher Anstieg, langsames, exponentiell wirkendes Abklingen über Tage; die
  Nachbarsensoren steigen weniger stark mit (Potentialtrichter), weiter entfernte gar nicht.
- **Stufe**: Sprung auf ein neues Niveau, das bleibt.
- **Box**: Sprung hoch und nach Stunden wieder herunter, oft zur selben Uhrzeit (Tagesgang).
- **Spike**: einzelne Zellen, sofort zurück.
- **Überlagerung**: eine ganze Fläche hebt sich gleichmäßig (Regen, Versorgung).
- **Nichts**: Rauschen, Tagesgang ohne Ereignis.
- **Daten beschädigt**: eingefrorene Werte, Sprünge auf 0 oder an den Anschlag, unmögliche
  Werte, gleiche Werte auf vielen Sensoren.

## Tastatur

`1`–`7` wählt die Klasse, danach `0`–`4` die Stufe (`0` Ausgeschlossen, `4` Definitiv). Der
Ziffernblock geht auch, mit NumLock an und aus. `Enter` speichert, `N` springt zum nächsten
Ereignis, `←`/`→` wechselt den Sensor.

## Der Evaluationssatz

Ein fester, zufälliger Teil der Ereignisse (etwa 10 %) wird nie trainiert; an ihm wird das Modell
gemessen. Diese Ereignisse sollen von **zwei** Personen unabhängig bewertet werden: Das Fenster
nach dem Login bietet sie bevorzugt an, bis zwei Bewertungen vorliegen. Hier besonders sorgfältig
sein – und nicht vorher nachsehen, wie andere bewertet haben (die fremden Bewertungen erscheinen
ohnehin erst nach der eigenen).
