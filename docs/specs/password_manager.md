# SPEC: Passwort-Manager (`progeo/vault`, `frontend/src/main/vault`)

Stand: 08.12.2026 · Backend-Modul `progeo/vault`, Schalter `VAULT_ENABLED`, Pfad `/v1/vault/` ·
Seiten `/vault/` und `/vault/admin/` im Portal.

> **Umgesetzt:** das Backend (Modelle, alle Endpunkte unten, Audit-Log, Verwaltung) mit einem
> Referenz-Client in Python, mit dem die Tests das Protokoll von Ende zu Ende fahren
> (`progeo/vault/tests/reference_client.py`), der Client im Browser: die Seiten des Portals,
> in denen alles ver- und entschlüsselt wird (Abschnitt 8), und eine Browser-Erweiterung für
> Chrome, Edge und Firefox, die Zugangsdaten in das Anmeldeformular einer fremden Seite einfügt
> (Abschnitt 11). Dazu, was einen Nutzer merken lässt, dass jemand anderes seinen Tresor benutzt:
> bekannte Geräte, die eigene Aktivität, Alarme und Köder-Einträge (Abschnitt 12).

## 1. Sicherheitsmodell

**Zero Knowledge / Ende-zu-Ende.** Der Server speichert nur Chiffrate, öffentliche Schlüssel und
Hashes. Verschlüsselt und entschlüsselt wird ausschließlich im Client. Das Hauptpasswort verlässt
den Client nie, auch nicht als Hash, aus dem es sich direkt prüfen ließe.

Was das bedeutet:

| Wer | kann | kann nicht |
|---|---|---|
| Angreifer mit Kopie der Datenbank oder eines Backups | Metadaten sehen: wer ist in welchem Tresor, wie viele Einträge, wann geändert | Namen, Adressen, Benutzernamen, Passwörter, Notizen lesen |
| Server-Betreiber, Django-Admin, Superuser | Mitgliedschaften entziehen, verwaiste Tresore löschen, Schlüssel eines Nutzers zurücksetzen | Inhalte lesen; sich selbst Zugriff geben (dazu fehlt der Tresorschlüssel) |
| Staff mit „Anmelden als“ | – | den Passwort-Manager überhaupt aufrufen (403 `impersonation`) |
| Passwort-Manager-Administrator (`module_vault_admin`) | Mitglieder, Rollen, Audit-Log aller Tresore | Inhalte lesen, Zugriff vergeben |
| Mitglied eines Tresors | je nach Rolle lesen, schreiben, verwalten | über seine Rolle hinaus; fremde Tresore sehen (404) |

**Folge: Das Hauptpasswort ist nicht wiederherstellbar.** Wer es vergisst, verliert den persönlichen
Tresor. Geteilte Tresore bleiben erhalten, solange ein anderes Mitglied den Schlüssel hält
(Abschnitt 3, „Zurücksetzen“). Die Verwaltung zeigt Tresore mit nur einem Schlüsselhalter
(`single_keyholder`) – dort sollte ein zweiter Verwalter eingetragen werden.

**Der Client vertraut dem Server nicht.** Auch ein manipulierter Server soll keine Inhalte bekommen.
Der Client prüft deshalb selbst (und der Referenz-Client tut es in den Tests):
- Parameter der Schlüsselableitung unter dem Minimum → Abbruch (ein Server, der schwache Parameter
  liefert, will das Hauptpasswort erraten);
- die entschlüsselten privaten Schlüssel passen zu den öffentlichen, die der Server zeigt;
- ein Tresorschlüssel wird nur mit gültiger Signatur dessen angenommen, der ihn vergeben hat, und
  nur von Schlüsseln, deren Fingerabdruck der Client schon kennt (Trust on first use; Nutzer können
  Fingerabdrücke zusätzlich mündlich vergleichen);
- jedes Chiffrat ist an seinen Ort gebunden (AAD): vertauscht, verschoben oder auf eine alte Fassung
  zurückgesetzt entschlüsselt es nicht.

**Bekannte Grenzen** (bewusst, nicht behoben):
- Der Server verwaltet die Mitgliederliste. Er kann Mitglieder entfernen oder verschweigen, aber
  niemandem einen Schlüssel geben.
- Setzt der Server einen ganzen Eintrag samt Versionsnummer auf einen alten Stand zurück, merkt der
  Client das nicht (er merkt es, wenn nur das Chiffrat getauscht wird).
- Wer einem Tresor entzogen wurde, kann einen Schlüssel behalten haben, den er früher geladen hat.
  Deshalb markiert das Entfernen den Tresor mit `rotation_required`: Schlüssel rotieren **und** die
  betroffenen Passwörter ändern.
- Lookup-Tags (Abschnitt 5) zeigen dem Server, dass zwei Einträge desselben Tresors zur selben
  Adresse gehören – nicht, zu welcher.
- Das Audit-Log erkennt Änderungen und Lücken, aber kein abgeschnittenes Ende. Dagegen hilft nur,
  den Kopf-Hash regelmäßig außerhalb des Servers zu notieren (Abschnitt 6).
- Schadcode im Client (XSS im Frontend, manipulierte Erweiterung) liest alles, was der Nutzer
  entsperrt hat. Das begrenzt kein Server.
- Ein mitgelesenes Hauptpasswort (Keylogger, Blick über die Schulter) hinterlässt keine Spur. Erst
  seine **Benutzung** fällt auf – wenn sie von einem anderen Browser kommt oder auffällig viel
  abruft (Abschnitt 12). Wer im Browser des Nutzers selbst sitzt, sieht aus wie der Nutzer.

## 2. Kryptographie

Protokollkennung `progeo-vault/v1`. Formate und Signaturtexte stehen in `progeo/vault/protocol.py`;
Server und Clients benutzen dieselben Funktionen bzw. dieselben Bytes.

| Zweck | Verfahren |
|---|---|
| Hauptpasswort → Hauptschlüssel | Argon2id (Passwort NFKC-normalisiert, UTF-8; Salt 16–64 Byte; 32 Byte Ausgabe) |
| Hauptschlüssel → Teilschlüssel | HKDF-SHA256 ohne Salt, `info` = `progeo-vault/v1/auth` bzw. `…/kek` |
| Symmetrisch (alles Gespeicherte) | AES-256-GCM, 12 Byte Zufalls-Nonce, AAD siehe unten |
| Signaturen | Ed25519 |
| Tresorschlüssel für ein Mitglied | HPKE (RFC 9180, Base Mode), HKDF-SHA256, AES-256-GCM |
| KEM, Standard | ML-KEM-768 + X25519 (hybrid, post-quanten-sicher): Suite `mlkem768x25519-hkdf-sha256-aes256gcm` |
| KEM, Ausweich | X25519: Suite `x25519-hkdf-sha256-aes256gcm` |
| Lookup-Tag | HMAC-SHA256 mit HKDF(Tresorschlüssel, `…/lookup`) über den Hostnamen (IDNA) |

Der hybride KEM ist Standard, weil ein versiegelter Tresorschlüssel jahrelang gespeichert bleibt
(„jetzt mitschneiden, später entschlüsseln“). Die Suite steht in jedem Schlüssel und jedem
versiegelten Wert; neue Suiten lassen sich ergänzen (`policy.KEM_SUITES`), `VAULT_KEM_SUITES`
schränkt ein, was neue Schlüssel benutzen dürfen.

**Minimum der Schlüsselableitung** (der Server lehnt Schwächeres mit 400 `weak_kdf` ab, der Client
ebenfalls): 19 456 KiB, 2 Durchläufe (OWASP-Untergrenze; `VAULT_KDF_MIN_*`). Empfohlen und vom
Referenz-Client benutzt: 65 536 KiB, 3 Durchläufe, Parallelität 4.

**Schlüsselhierarchie**

```
Hauptpasswort ──Argon2id──► Hauptschlüssel ──HKDF──► auth_key  → an den Server (nur dessen gesalzener Hash wird gespeichert)
                                           └─HKDF──► kek       → verschlüsselt die privaten Schlüssel (bleibt im Client)

private Schlüssel (Ed25519 + KEM) ──öffnen──► Tresorschlüssel (32 Byte, je Tresor und Schlüsselversion)
Tresorschlüssel ──► Tresorname, Eintragsschlüssel (32 Byte, je Eintrag), Lookup-Tags
Eintragsschlüssel ──► meta (Name, Adresse, Benutzername …) und secret (Passwort, TOTP, Notiz …)
```

**Formate**
- verschlüsselter Wert: `pgv1.a256gcm.<nonce>.<chiffrat>`
- versiegelter Tresorschlüssel: `pgv1.<suite>.<kapselung + chiffrat>`
- Schlüssel, Signaturen, Salts, Tags: base64url ohne Padding, nur in kanonischer Schreibweise
- IDs von Tresoren und Einträgen: UUID v4, klein geschrieben, **vom Client gewählt** (sie sind Teil
  der AAD)

Alles andere lehnt der Server mit 400 `invalid_format` ab. Ein Klartext-Passwort in einem Feld für
verschlüsselte Werte erreicht die Datenbank nicht.

**Bindungen**

| Wert | AAD bzw. signierter Text |
|---|---|
| private Schlüssel | `progeo-vault/v1\|private-keys\|u<User-ID>` |
| Tresorname | `…\|vault-name\|<Tresor-ID>\|kv<Schlüsselversion>` |
| Eintragsschlüssel | `…\|item-key\|<Tresor-ID>\|<Eintrags-ID>\|kv<Schlüsselversion>` |
| meta / secret | `…\|item-meta\|<Eintrags-ID>\|v<Version>` bzw. `…\|item-secret\|…` |
| HPKE-`info` | `…\|vault-key\|<Tresor-ID>\|kv<Schlüsselversion>\|u<Empfänger-ID>` |
| Schlüsselbindung (Signatur) | `protocol.key_binding_message`: „dieser KEM-Schlüssel gehört zu meinem Signaturschlüssel“ |
| Freigabe (Signatur) | `protocol.grant_message`: Tresor, Schlüsselversion, Geber, Empfänger, Fingerabdruck des Empfängers, SHA-256 des versiegelten Schlüssels |
| Fingerabdruck | SHA-256 über Suite und beide öffentlichen Schlüssel (`protocol.fingerprint`) |

Der Server prüft die Schlüsselbindung beim Anlegen und jede Freigabe-Signatur beim Speichern
(400 `invalid_signature`). Er kann selbst keine erzeugen – er hat keinen Signaturschlüssel.

## 3. Schlüssel und Entsperren

**Einrichten** – `POST keys/enroll/`: Der Client erzeugt Salt und Schlüssel und sendet
`kdf`, `auth_key`, `suite`, `enc_public_key`, `sig_public_key`, `key_signature`,
`protected_private_keys` und den persönlichen Tresor (`personal_vault`: `id`, `name`, `wrapped_key`,
`grant_signature`, `recipient_fingerprint`). Einmal je Nutzer (409 `already_enrolled`).

**Entsperren** – `GET keys/kdf/` liefert die Ableitungsparameter, `POST keys/unlock/ {auth_key}`
prüft den `auth_key` und liefert die verschlüsselten privaten Schlüssel, die öffentlichen Schlüssel
und ein Sitzungs-Token (`session`). Das Token wird einmal gezeigt und nur als SHA-256-Hash
gespeichert. Der Client sendet es in jedem weiteren Aufruf im Header **`X-Vault-Session`**.

Beim Einrichten und Entsperren nennt der Client außerdem sein Gerät (`device`, `client`), und die
Antwort auf das Entsperren sagt, was seit dem letzten Mal war (`activity`) – Abschnitt 12.

Eine entsperrte Sitzung endet nach 15 Minuten ohne Aufruf (`VAULT_SESSION_IDLE_SECONDS`), spätestens
nach 8 Stunden (`VAULT_SESSION_MAX_SECONDS`), bei `POST keys/lock/` (`{"all": true}` beendet alle
Sitzungen des Nutzers), bei einem neuen Hauptpasswort, beim Zurücksetzen und wenn der Nutzer
deaktiviert wird. Danach antworten die Endpunkte mit 403 `vault_locked`.

**Falsche Hauptpasswörter** werden je Nutzer in der Datenbank gezählt (nicht im Cache – ein
geleerter Redis hebt die Sperre nicht auf): 3 Versuche frei, dann 2, 4, 8 … höchstens 300 Sekunden
Wartezeit, nach 10 Fehlversuchen 15 Minuten Sperre (429 `unlock_throttled`, Header `Retry-After`).
Der Zähler eines Nutzers betrifft keinen anderen.

**Neues Hauptpasswort** – `POST keys/password/`: aktueller `auth_key`, neue `kdf` (neues Salt
Pflicht), `new_auth_key`, neu verschlüsselte `protected_private_keys`. Die Schlüssel selbst bleiben,
alle anderen Sitzungen enden.

**Zurücksetzen** (Hauptpasswort vergessen oder Schlüssel kompromittiert):
- selbst: `POST keys/reset/ {password}` mit dem **Login-Passwort** (gedrosselt wie der Login);
- durch den Administrator: `POST admin/users/<id>/reset/`.

Dabei werden die Schlüssel verworfen. Der persönliche Tresor ist verloren. Mitgliedschaften in
geteilten Tresoren bleiben „ausstehend“, bis ein Verwalter den Tresorschlüssel für die neuen
Schlüssel versiegelt. Hält sonst niemand den Schlüssel eines geteilten Tresors, verweigert der Server
(409 `sole_keyholder`), außer mit `"confirm_lost_vaults": true`. Tresore, die die alten Schlüssel
öffnen konnten, werden mit `rotation_required` markiert.

## 4. Tresore und Freigaben

**Drei Ebenen**

1. **Modulrechte** (Staff-Seite, Gruppe „Weitere Funktionen“; auch Staff braucht sie, Superuser haben sie):

   | Recht | erlaubt |
   |---|---|
   | `module_vault_enabled` | den Passwort-Manager benutzen: persönlicher Tresor und geteilte Tresore, in denen man Mitglied ist |
   | `module_vault_share` | geteilte Tresore anlegen und das Nutzerverzeichnis abfragen |
   | `module_vault_admin` | Verwaltung: Mitglieder und Rollen aller Tresore, Sitzungen und Schlüssel von Nutzern, Audit-Log – nie Inhalte |

2. **Tresorart:** *persönlich* (genau einer je Nutzer, nicht teilbar, nicht löschbar) und *geteilt*.

3. **Rolle im geteilten Tresor:**

   | Rolle | Einträge lesen | Einträge anlegen/ändern/löschen | Mitglieder, Rollen, Umbenennen, Rotieren, Löschen, Audit-Log des Tresors |
   |---|---|---|---|
   | `reader` | ja | – | – |
   | `editor` | ja | ja | – |
   | `manager` | ja | ja | ja |

Ein Tresor hat immer mindestens einen Verwalter (409 `last_manager`). Mitglied werden kann nur, wer
aktiv ist und `module_vault_enabled` hält (400 `user_not_eligible`).

**Vor jedem Aufruf** prüft der Server in dieser Reihenfolge (`views._VaultView.initial`):
Anmeldung per Header (JWT oder Token – kein Session-Cookie, also nichts, was eine fremde Seite im
Browser auslösen könnte) → kein „Anmelden als“ → Modulrecht → bestätigter zweiter Faktor
(`VAULT_REQUIRE_2FA`, 403 `two_factor_required`) → entsperrte Sitzung → Mitgliedschaft → Rolle →
Schlüssel. Nichtmitglieder bekommen 404 `not_found`, auch für Tresore, die es gibt.

**Mitglied hinzufügen** – `POST vaults/<id>/members/ {user_id, role, …}`: Der Client des Verwalters
holt die öffentlichen Schlüssel des Empfängers (`GET users/`), prüft sie (Schlüsselbindung,
bekannter Fingerabdruck), versiegelt den Tresorschlüssel für ihn und signiert die Freigabe
(`wrapped_key`, `grant_signature`, `recipient_fingerprint`). Hat der Empfänger noch keine Schlüssel,
wird er ohne `wrapped_key` als **ausstehend** eingetragen und bekommt den Schlüssel später per
`PATCH vaults/<id>/members/<user>/`. Haben sich seine Schlüssel inzwischen geändert:
409 `recipient_keys_changed`.

**Entfernen und Rotieren** – `DELETE vaults/<id>/members/<user>/` entzieht den Zugriff sofort und
markiert den Tresor mit `rotation_required`. `POST vaults/<id>/rotate/` setzt einen neuen
Tresorschlüssel, ganz oder gar nicht: nächste `key_version`, neu verschlüsselter Name, jeder
Eintragsschlüssel unter dem neuen Schlüssel, neue Lookup-Tags und der neue Schlüssel versiegelt und
signiert für jedes Mitglied, das Zugriff behält. Wer fehlt, wird ausstehend. Fehlt ein Eintrag oder
wurde einer inzwischen geändert: 409 `items_changed`. Die Inhalte (`meta`, `secret`) werden dabei
nicht neu verschlüsselt, nur ihre Schlüssel neu verpackt.

**Verwaltung** (`module_vault_admin`, zweiter Faktor, kein entsperrter Tresor nötig):
`GET admin/vaults/` zeigt je geteiltem Tresor Mitglieder, Rollen, Schlüsselhalter, Anzahl Einträge
und die Warnungen `single_keyholder` / `orphaned` – ohne Namen, der ist verschlüsselt. Der
Administrator kann Mitglieder entfernen, Rollen ändern, Sitzungen eines Nutzers beenden, Schlüssel
zurücksetzen und Tresore löschen, deren Schlüssel niemand mehr hält (sonst 409 `not_orphaned`).

## 5. Einträge

Ein Eintrag hat zwei verschlüsselte Teile:
- `meta` (bis 16 KiB Klartext): was Listen und Formular-Suche brauchen – Name, Adressen,
  Benutzername, Ordner;
- `secret` (bis 64 KiB): Passwort, TOTP-Geheimnis, Notizen, eigene Felder.

Listen (`GET vaults/<id>/items/`) und die Formular-Suche liefern **nie** das `secret`. Es kommt nur
einzeln über `GET items/<id>/`, und jeder dieser Abrufe steht im Audit-Log (`item_secret_read`).
Viele Abrufe in kurzer Zeit und der Abruf eines Köder-Eintrags (`"decoy": true` beim Anlegen) lösen
einen Alarm aus – Abschnitt 12.

**Ändern** – `PUT items/<id>/` mit `version` = aktuelle Version + 1 und allen Feldern neu
verschlüsselt (die Version steckt in der AAD). Hat inzwischen jemand anderes gespeichert:
409 `version_conflict`. Wurde der Tresorschlüssel rotiert: 409 `key_version_mismatch`.

**Formulare im Browser** – `POST lookup/ {"tags": [...]}`:

1. Beim Speichern berechnet der Client für jeden Hostnamen des Eintrags ein Tag
   (HMAC mit einem Schlüssel aus dem Tresorschlüssel) und sendet die Tags mit (`lookup_tags`,
   höchstens 24 je Eintrag).
2. Auf einer Seite mit Login-Formular berechnet der Client die Tags des aktuellen Hosts für jeden
   seiner Tresore und fragt damit an (höchstens 256 Tags je Anfrage).
3. Der Server liefert die passenden Einträge mit `meta`, ohne `secret`.
4. Der Client entschlüsselt `meta`, **vergleicht die gespeicherte Adresse selbst mit der Seite**
   (der gespeicherte Host ist der Host der Seite oder eine übergeordnete Domain, Abschnitt 8) und
   holt erst für den Eintrag, den der Nutzer auswählt, das `secret`.

Der Server erfährt so weder die besuchte Adresse noch die gespeicherten. Der Abgleich in Schritt 4
ist der eigentliche Phishing-Schutz – ein Tag-Treffer allein reicht nicht.

Grenzen: `MAX_TAGS_PER_ITEM` 24, `MAX_TAGS_PER_LOOKUP` 256, 5000 Einträge je Tresor
(`VAULT_MAX_ITEMS_PER_VAULT`, 400 `vault_full`).

## 6. Audit-Log

`VaultAudit` hält fest, wer was getan hat: Schlüssel angelegt/zurückgesetzt, entsperrt, falsches
Hauptpasswort, gesperrt, Tresor angelegt/umbenannt/gelöscht/rotiert, Mitglied
hinzugefügt/Rolle geändert/entfernt, Eintrag angelegt/geändert/gelöscht, **Geheimnis abgerufen**,
abgelehnte Versuche (`denied`: fehlendes Recht, fehlende Rolle, „Anmelden als“) und die Alarme
(`alert_bulk_read`, `alert_decoy_read`, Abschnitt 12). Einrichten, Entsperren und falsche
Hauptpasswörter tragen in `detail` das Gerät, von dem sie kamen (`device`: die ersten 16 Hex-Zeichen
seines Hashes, `client`).

- Der Eintrag wird in derselben Transaktion geschrieben wie die Änderung: keine Änderung ohne
  Eintrag, kein Eintrag ohne Änderung.
- Er enthält nie einen Wert, auch keinen verschlüsselten – `detail` nimmt nur Zahlen, Schalter und
  kurze Kennungen an.
- Er hat keine Fremdschlüssel und überlebt gelöschte Nutzer, Tresore und Einträge.
- **Nur anhängen:** Modell und Manager verweigern Ändern und Löschen; in PostgreSQL verweigert es
  zusätzlich ein Trigger (Migration `vault.0002`), auch für rohes SQL.
- **Hash-Kette:** Jeder Eintrag trägt einen HMAC-SHA256 über seinen Inhalt und den Hash des
  Vorgängers, mit dem Schlüssel `VAULT_AUDIT_KEY` (leer: aus `SECRET_KEY`). Wer die Tabelle ohne
  diesen Schlüssel umschreibt, bricht die Kette.

Prüfen: `manage.py vault_audit_verify` (Exit-Code ≠ 0 bei Bruch, nennt den ersten defekten
Eintrag) oder `GET admin/audit/verify/`. Beide geben den Kopf-Hash aus. **Den Kopf-Hash regelmäßig
außerhalb des Servers ablegen** (z. B. per Cron in ein anderes System) – nur so fällt ein
abgeschnittenes Ende auf.

Lesen: `GET admin/audit/?vault=&user=&action=&before=&limit=` (Administrator),
`GET vaults/<id>/audit/` (Verwalter des Tresors), `GET activity/` (jeder Nutzer: die Einträge über
ihn selbst, Abschnitt 12). Neueste zuerst, `next_before` blättert weiter.

## 7. Endpunkte

Alle unter `/v1/vault/`, JSON, `Cache-Control: no-store`. Fehler:
`{"success": false, "code": "…", "reason": "…"}` – Clients werten `code` aus.

| Methode | Pfad | Zweck | Voraussetzung |
|---|---|---|---|
| GET | `status/` | eingerichtet? entsperrt? Rechte, Fingerabdruck, Richtlinie | Recht |
| POST | `keys/enroll/` | Schlüssel und persönlichen Tresor anlegen | Recht, 2FA |
| GET | `keys/kdf/` | Ableitungsparameter des eigenen Hauptschlüssels | Recht, 2FA |
| POST | `keys/unlock/` | entsperren, liefert `session` | Recht, 2FA |
| POST | `keys/lock/` | sperren (`all`: überall) | Recht, 2FA |
| POST | `keys/password/` | Hauptpasswort ändern | entsperrt |
| POST | `keys/reset/` | Schlüssel verwerfen (Login-Passwort) | Recht, 2FA |
| GET | `activity/` | eigene Aktivität: entsperrte Sitzungen und die Audit-Einträge über den Nutzer | entsperrt |
| GET | `users/` | Verzeichnis mit öffentlichen Schlüsseln | entsperrt; `module_vault_share` oder Verwalter eines Tresors |
| GET | `vaults/` | eigene Tresore mit versiegeltem Schlüssel | entsperrt |
| POST | `vaults/` | geteilten Tresor anlegen | entsperrt, `module_vault_share` |
| GET | `vaults/<id>/` | Tresor mit Mitgliederliste | Mitglied |
| PATCH | `vaults/<id>/` | umbenennen | Verwalter |
| DELETE | `vaults/<id>/` | löschen (nicht den persönlichen) | Verwalter |
| POST | `vaults/<id>/members/` | Mitglied hinzufügen | Verwalter |
| PATCH | `vaults/<id>/members/<user>/` | Rolle ändern, Schlüssel übergeben | Verwalter |
| DELETE | `vaults/<id>/members/<user>/` | entfernen (auch sich selbst) | Verwalter bzw. das Mitglied selbst |
| POST | `vaults/<id>/rotate/` | neuer Tresorschlüssel | Verwalter |
| GET | `vaults/<id>/audit/` | Audit-Log des Tresors | Verwalter |
| GET | `vaults/<id>/items/` | Einträge ohne `secret` | Mitglied mit Schlüssel |
| POST | `vaults/<id>/items/` | Eintrag anlegen | `editor` |
| GET | `items/<id>/` | Eintrag mit `secret` (wird protokolliert) | Mitglied mit Schlüssel |
| PUT | `items/<id>/` | Eintrag ändern | `editor` |
| DELETE | `items/<id>/` | Eintrag löschen | `editor` |
| POST | `lookup/` | Einträge zu Lookup-Tags (Formulare) | entsperrt |
| GET | `admin/vaults/` | Übersicht aller geteilten Tresore | `module_vault_admin`, 2FA |
| DELETE | `admin/vaults/<id>/` | verwaisten Tresor löschen | wie oben |
| PATCH / DELETE | `admin/vaults/<id>/members/<user>/` | Rolle ändern / entfernen | wie oben |
| POST | `admin/users/<user>/reset/` | Schlüssel eines Nutzers verwerfen | wie oben |
| DELETE | `admin/users/<user>/sessions/` | Tresor eines Nutzers überall sperren | wie oben |
| GET | `admin/audit/`, `admin/audit/verify/` | Audit-Log lesen, Kette prüfen | wie oben |

Die genauen Felder jeder Anfrage baut der Referenz-Client (`enroll_body`, `new_vault_body`,
`grant_body`, `item_body`, `rotate_body`); die Antworten stehen in `keys.py`, `vaults.py`,
`items.py`.

## 8. Der Client im Browser

`frontend/src/main/vault/` – zwei Seiten des Portals:

| Seite | Recht | Inhalt |
|---|---|---|
| `/vault/` | `module_vault_enabled` | Einrichten, Entsperren, Tresore, Einträge, Freigaben, eigene Schlüssel |
| `/vault/admin/` | `module_vault_admin` | geteilte Tresore und ihre Mitglieder (ohne Namen und Inhalt), Schlüssel und Sitzungen von Nutzern, Audit-Log mit Kettenprüfung |

Geteilte Tresore anlegen kann, wer zusätzlich `module_vault_share` hat. In der Seitenleiste stehen
beide unter „Betrieb“ (`sidebarHubs.ts`), die Zugriffsregeln in `access.ts`.

**Aufbau**

| Datei | Aufgabe |
|---|---|
| `protocol.ts`, `vaultCrypto.ts`, `hpke.ts`, `bytes.ts` | das Protokoll aus Abschnitt 2: Formate, AAD, Argon2id, AES-GCM, Ed25519, HPKE mit beiden Suiten |
| `vaultClient.ts` | der Client – Gegenstück zum Referenz-Client: Schlüssel, Tresore, Freigaben, Rotation, Einträge, Formular-Suche |
| `vaultApi.ts`, `vaultHttp.ts` | Endpunkte und Antworttypen; Transport über die axios-Instanz des Portals |
| `pins.ts` | bekannte Fingerabdrücke je Nutzer (`localStorage`, Schlüssel `vaultKeyPins:<eigene Nutzer-ID>`) |
| `device.ts` | die Kennung, an der der Server diesen Browser wiedererkennt (`localStorage`, Schlüssel `vaultDevice`; Abschnitt 12) |
| `VaultActivityModal.tsx` | „Aktivität“: wo der Tresor entsperrt ist und was mit dem eigenen Konto geschah; der Hinweis nach dem Entsperren |
| `hosts.ts`, `passwords.ts`, `totp.ts`, `clipboard.ts` | Adressabgleich, Passwortgenerator und Stärke des Hauptpassworts, Einmalcodes (RFC 6238), Zwischenablage |
| `vaultSession.ts`, `vaultExit.ts`, `useVaultSession.ts` | der entsperrte Tresor im Tab und wann er sich sperrt |
| `browserImport.ts`, `VaultImportModal.tsx` | Import der im Browser gespeicherten Passwörter aus dessen Exportdatei |
| `VaultView.tsx` und `Vault*.tsx` | die Oberfläche; `VaultAdminView.tsx` die Verwaltung |

**Kryptographie.** Reines JavaScript aus der `@noble`-Familie (`hashes`, `curves`, `ciphers`,
`post-quantum`) – kein WebAssembly, die Content-Security-Policy braucht keine Ausnahme. Die
Bibliotheken werden erst mit den beiden Seiten geladen (eigener Chunk). Die Hybrid-Suite ist
geprüft: `hpke.KEM.MLKEM768_X25519` aus `cryptography` 50 ist X-Wing (KEM-ID `0x647a`, gemeinsames
Geheimnis `SHA3-256(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ Label)`); `hpke.ts` setzt den HPKE-Schlüsselplan
(RFC 9180, Base-Modus) selbst darauf. Beide Richtungen sind durch Tests belegt (Abschnitt 10).

**Was der Client dem Server nicht glaubt** (wie der Referenz-Client, Abschnitt 1):
- Parameter der Schlüsselableitung unter der eigenen Untergrenze (19 MiB, 2 Durchläufe) lehnt er
  ab, über der Obergrenze ebenfalls; neue Hauptpasswörter leitet er mit mindestens 64 MiB,
  3 Durchläufen ab, auch wenn die Richtlinie weniger empfiehlt.
- Die entschlüsselten privaten Schlüssel müssen zu den öffentlichen passen, die der Server zeigt.
- Einen Tresorschlüssel benutzt er nur mit gültiger Signatur der übergebenden Person, geprüft mit
  Schlüsseln, deren Fingerabdruck dieser Browser kennt. Zeigt der Server für jemanden andere
  Schlüssel als bekannt, hält er an (`KeysChanged`): Die Oberfläche zeigt den bekannten und den neuen
  Fingerabdruck, und erst nach „Verglichen – übernehmen“ gilt der neue.
- Jedes Chiffrat ist an seinen Ort gebunden (AAD); was nicht entschlüsselt, wird als „nicht lesbar“
  gezeigt und nie stillschweigend übergangen.

**Schlüssel und Sitzung.** Hauptschlüssel, private Schlüssel, Tresorschlüssel und das Sitzungstoken
liegen nur im Arbeitsspeicher des Tabs, als gewöhnliche Byte-Felder (WebCrypto kennt weder Argon2id
noch ML-KEM oder HPKE; „nicht exportierbar“ ist deshalb nicht möglich). Nichts davon steht in
`localStorage`, `sessionStorage` oder Cookies – dort liegen nur die Fingerabdrücke anderer und die
Gerätekennung, beides kein Geheimnis. Der Tresor sperrt sich und verwirft die Schlüssel
- nach der Leerlaufzeit der Richtlinie ohne Eingabe im Passwort-Manager,
- wenn der Server die Sitzung beendet hat (403 `vault_locked`),
- beim Abmelden (`vaultExit.leaveVault` in `CoreAuthProvider`), bei einem anderen Nutzer im selben
  Tab und mit jedem Neuladen der Seite.

Innerhalb der Leerlaufzeit bleibt er offen, auch wenn der Nutzer andere Seiten des Portals besucht.
Grenze: Ein getipptes Passwort ist in JavaScript eine Zeichenkette und lässt sich nicht gezielt
überschreiben; Byte-Felder werden beim Sperren genullt.

**Hauptpasswort.** Mindestens 12 Zeichen und eine grobe Schätzung gegen Wiederholungen und Folgen
(`passwords.masterPasswordProblem`) – keine Wörterbuchprüfung. Die Felder bitten den Browser, sie
nicht in seinen Passwortspeicher zu nehmen (`autocomplete="off"`). Das ist eine Bitte: Firefox und
Chrome bieten das Speichern bei Passwortfeldern trotzdem an. Wer annimmt, legt das Hauptpasswort in
den Passwortspeicher des Browsers – ohne dessen eigenes Hauptpasswort (Firefox: „Hauptpasswort
verwenden“) für jeden lesbar, der an das Profil kommt. Auf verwalteten Rechnern das Angebot per
Richtlinie abschalten (siehe „Import aus dem Browser“).

**Einträge.** Das Passwort eines Eintrags wird erst geholt, wenn der Nutzer ihn öffnet oder
„Passwort kopieren“ wählt, und bleibt verdeckt, bis er es anzeigt. Kopiertes wird nach 30 Sekunden
und beim Sperren aus der Zwischenablage entfernt (ohne sie vorher zu lesen – das verlangte ein
eigenes Browser-Recht). Adressen werden nur als Link angeboten, wenn sie `http(s)` sind. Neue
Passwörter erzeugt der Browser-Zufallsgenerator ohne Modulo-Verzerrung; aus einem gespeicherten
TOTP-Geheimnis berechnet die Seite den aktuellen Einmalcode.

**Zugangsdaten für eine Webseite.** Die Suche „Zugangsdaten für eine Webseite“ fragt mit
Lookup-Tags (Abschnitt 5) und vergleicht danach selbst: Ein Eintrag wird angeboten, wenn sein
gespeicherter Host der Host der Seite oder eine übergeordnete Domain ist (gespeichert für
`example.com`, angeboten auf `login.example.com`) – nie umgekehrt, nie für Geschwister, nie über
eine bloße Endung (`evil-example.com`), IP-Adressen nur exakt. Übergeordnete Domains werden bis zu
zwei Namensteilen gebildet; eine Public-Suffix-Liste gibt es nicht, ein ausdrücklich für `co.uk`
gespeicherter Eintrag erschiene also auf allen Seiten darunter. Da nichts von selbst ausgefüllt
wird und der Nutzer den Eintrag mit Namen sieht, ist das hier vertretbar – eine Erweiterung, die
Formulare ausfüllt, braucht die Liste.

**Import aus dem Browser.** „Importieren“ über der Liste eines Tresors (ab Rolle `editor`) holt
die Passwörter, die der Browser gespeichert hat. Direkt lesen kann sie weder eine Seite noch eine
Erweiterung – die Browser bieten dafür keine Schnittstelle. Der Weg ist ihr eigener Export: Der
Nutzer exportiert im Passwort-Manager des Browsers eine CSV-Datei (Chrome
`chrome://password-manager/settings`, Edge Einstellungen → Kennwörter, Firefox `about:logins`) und
wählt sie im Dialog aus.

- Die Datei wird **nur in der Seite gelesen**, nie hochgeladen. Jede Zeile wird ein Eintrag wie
  ein von Hand angelegter (`vaultClient.createItem`): verschlüsselt, mit Lookup-Tag, ein Eintrag
  im Audit-Log je Zeile.
- Erkannt werden die Spalten von Chrome und Edge (`name,url,username,password,note`), Firefox
  (`url,username,password,…` – der Host steht für den fehlenden Namen) und Safari
  (`Title,URL,Username,Password,Notes,OTPAuth`), dazu die Spaltennamen gängiger Passwort-Manager
  (`login_uri`, `login_username`, `login_password`, `login_totp`, `folder`). Ohne Passwort-Spalte
  oder ohne Adress- und Namens-Spalte wird die Datei abgelehnt; mehr als 5 MiB ebenfalls.
- Ausgelassen werden Zeilen ohne Passwort und Zeilen, die eine frühere wiederholen (gleicher
  Host, Benutzername, Passwort). Adressen, die keine Webseite sind (Chromes `android://…` für
  Apps), werden nicht übernommen – der Eintrag kommt ohne Adresse.
- Vor dem Import zeigt eine Liste Name, Host und Benutzername – **nie ein Passwort**. Was mit
  demselben Benutzernamen für denselben Host schon im Tresor steht, ist markiert und nicht
  angehakt (verglichen wird nur, was die Liste kennt; ein Passwortvergleich hieße, jedes `secret`
  zu holen).
- Lehnt der Server einen einzelnen Eintrag ab, wird er genannt und der nächste versucht. Eine
  Ablehnung, die alle träfe (Tresor voll oder gesperrt, Recht entzogen, Server nicht erreichbar),
  beendet den Import; der Dialog sagt, wie viele fehlen.
- Danach nennt der Dialog, was der Nutzer selbst tun muss: **die Exportdatei löschen** (sie
  enthält alle Passwörter im Klartext, auch im Download-Ordner und Papierkorb), die Passwörter im
  Browser löschen und dessen Angebot zum Speichern ausschalten. Für verwaltete Rechner geht das
  zentral per Richtlinie (`PasswordManagerEnabled` in Chrome und Edge, `PasswordManagerEnabled`
  bzw. `OfferToSaveLogins` in Firefox).

**Nicht umgesetzt**
- **Ausfüllen fremder Formulare** im Portal selbst: Eine Webseite kann keine Felder anderer Seiten
  füllen. Das übernimmt die Browser-Erweiterung (Abschnitt 11).
- **Einträge zwischen Tresoren verschieben**, Anhänge, Passwort-Historie, Export.

**Grenze jeder Web-Anwendung:** Der Code, der entschlüsselt, kommt vom selben Server. Wer den
Auslieferungsweg des Frontends beherrscht, kann dem Browser anderen Code geben. Dagegen stehen die
strenge Content-Security-Policy (keine Inline-Skripte, keine fremden Skriptquellen) und die
Kontrolle über Build und Deployment – nicht die Kryptographie. Eine Erweiterung mit signiertem,
fest installiertem Code hebt diese Grenze auf.

## 9. Betrieb

**Einschalten**
1. `VAULT_ENABLED=1` in `django.env`, dazu einmalig einen zufälligen `VAULT_AUDIT_KEY` setzen und
   eine Kopie außerhalb des Servers aufbewahren.
2. `manage.py migrate` (Tabellen `vault_*` nur in der Datenbank „default“, Trigger des Audit-Logs,
   die drei Modulrechte).
3. Rechte auf der Staff-Seite vergeben. Nutzer brauchen einen bestätigten zweiten Faktor.

**Nach dem Update auf bekannte Geräte und Alarme** (Migration `vault.0003`, Abschnitt 12): Der
Server kennt noch kein Gerät. Jeder Nutzer bekommt deshalb beim ersten Entsperren je Browser – und
einmal für die Erweiterung – eine Mail „neues Gerät“. Die Erweiterung muss neu gebaut und verteilt
werden (Abschnitt 11); eine ältere nennt kein Gerät und gilt bei **jedem** Entsperren als neu.

**Einstellungen** (`django.env.template`): `VAULT_REQUIRE_2FA`, `VAULT_SESSION_IDLE_SECONDS`,
`VAULT_SESSION_MAX_SECONDS`, `VAULT_UNLOCK_FREE_FAILURES`, `VAULT_UNLOCK_MAX_FAILURES`,
`VAULT_UNLOCK_LOCK_SECONDS`, `VAULT_KDF_MIN_MEMORY_KIB`, `VAULT_KDF_MIN_ITERATIONS`,
`VAULT_MAX_ITEMS_PER_VAULT`, `VAULT_BULK_READ_ITEMS`, `VAULT_BULK_READ_SECONDS`,
`VAULT_ALARM_LOCKS` (Abschnitt 12), `VAULT_AUDIT_KEY`.

**Schlüsselwechsel:** `scripts/rotate_secrets.sh` wechselt `SECRET_KEY`. Ohne eigenen
`VAULT_AUDIT_KEY` hängt die Kette des Audit-Logs daran: Ältere Einträge prüfen danach nur noch mit
dem alten Wert (`manage.py vault_audit_verify --old-keys-file <Datei mit einem alten Schlüssel je
Zeile>`). Das Skript kennt `VAULT_AUDIT_KEY` nicht und lässt ihn unverändert. Die Tresorinhalte
hängen an keinem Server-Schlüssel und sind von keiner Rotation betroffen.

**Backups** enthalten nur Chiffrate. Ein Backup zurückzuspielen setzt aber auch Mitgliedschaften und
Schlüsselversionen zurück: danach `vault_audit_verify` laufen lassen und den Kopf-Hash mit dem
extern notierten vergleichen.

**Sentry und Logs:** Anfragekörper unter `/v1/vault/` werden nicht an Sentry gesendet
(`sentry.SECRET_BODY_PATHS`); das Modul loggt keine Werte.

**Django-Admin:** Schlüsselsätze, Tresore, bekannte Geräte und Audit-Log nur lesend, ohne
Chiffrat-Felder, ohne den Hash einer Gerätekennung und ohne die Markierung der Köder.

## 10. Tests

`progeo/vault/tests/` (Bereich „access“ in `progeo/tests/pytest_selection.py`), gegen PostgreSQL:

| Datei | prüft |
|---|---|
| `test_vault_protocol.py` | Formate und Ablehnung alles anderen (Klartext, falsche Längen, nicht kanonisches base64), Signaturen, feste Testvektoren |
| `test_vault_keys.py` | die Schranken (Anmeldung, „Anmelden als“, Rechte, 2FA, Modul aus), Einrichten, Entsperren, Drosselung und Sperre, Sitzungen und ihre Fristen, CORS-Freigabe des Headers, neues Hauptpasswort, Zurücksetzen |
| `test_vault_sharing.py` | Rollen-Matrix, Freigaben und ihre Signaturen, ausstehende Mitglieder, Entfernen, Rotation (ganz oder gar nicht), letzter Verwalter, Verwaltung ohne Inhaltszugriff |
| `test_vault_items.py` | Einträge je Rolle, Versionskonflikte, Grenzen, Formular-Suche ohne `secret`, keine Auskunft über fremde Tresore |
| `test_vault_zero_knowledge.py` | kein Klartext in Datenbank, Antworten und Logs; ein manipulierter Server (untergeschobener Schlüssel, getauschte öffentliche Schlüssel, schwache Ableitung, vertauschte oder zurückgesetzte Chiffrate) scheitert am Client |
| `test_vault_audit.py` | Vollständigkeit, Nur-Anhängen in Modell und Datenbank, Hash-Kette erkennt Ändern/Entfernen/Einfügen, Schlüsselwechsel, Prüfkommando, Lesezugriff |
| `test_vault_activity.py` | bekannte Geräte (neu, wiedererkannt, ohne Kennung, vergessen nach neuem Hauptpasswort und Zurücksetzen), die Mails und ihre Empfänger in drei Sprachen, die eigene Aktivität ohne fremde Einträge, Alarm bei Massenabruf (Schwelle, Fenster, einmal je Fenster, abschaltbar), Köder (nirgends erkennbar, Alarm, Sperre, Löschen) |
| `test_vault_browser_client.py` | der Browser-Client gegen dieses Backend: startet `liveBackend.spec.ts` des Frontends gegen die echten Views (Einrichten, Teilen, Einträge, Suche, Rotation, neues Hauptpasswort), liest das Ergebnis mit dem Referenz-Client und lässt umgekehrt den Browser-Client lesen, was der Referenz-Client geteilt hat; kein Klartext in der Datenbank. Braucht Node und `frontend/node_modules`, sonst übersprungen |

Aufruf: `pytest progeo/vault/tests`.

**Testvektoren in beide Richtungen:** `vectors.json` schreibt der Referenz-Client
(`make_vectors.py`), `browser_vectors.json` der Browser-Client
(`VAULT_WRITE_VECTORS=1 npx vitest run src/main/vault/browserVectors.spec.ts`). Jede Seite prüft
beide Dateien: `test_vault_protocol.py` hier, `vaultCrypto.spec.ts` und `browserVectors.spec.ts`
im Frontend – für beide Suiten.

`frontend/src/main/vault/*.spec.ts(x)` (vitest), mit der echten Kryptographie gegen einen
Stellvertreter-Server (`vaultServer.fixtures.ts`), der die Prüfungen des Backends nachbildet und
sich in den Tests auch falsch verhalten darf:

| Datei | prüft |
|---|---|
| `vaultCrypto.spec.ts`, `browserVectors.spec.ts` | Formate, Schlüsselableitung und ihre Untergrenze, Signaturen, HPKE beider Suiten, AAD-Bindung, Lookup-Tags; die Testvektoren beider Seiten |
| `vaultClient.spec.ts` | Einrichten, Entsperren, Vergessen der Schlüssel, Teilen, Rotation, Gerätekennung (nur beim Einrichten und Entsperren gesendet, einmal erzeugt, neu ohne Speicher), Hinweis des Entsperrens, eigene Aktivität, Köder – und ein Server, der lügt: schwache Ableitung, getauschte oder untergeschobene Schlüssel, gefälschte Freigabe, vertauschte, verschobene oder zurückgesetzte Chiffrate, erfundene Suchtreffer |
| `vaultSession.spec.ts` | wann der Tresor sich sperrt: Leerlauf, vom Server beendet, Abmelden, anderer Nutzer |
| `vaultTools.spec.ts` | Adressabgleich (keine Geschwister, keine Endungen, kein `javascript:`), Zufall ohne Verzerrung und ohne `Math.random`, Hauptpasswort-Regeln, TOTP nach RFC 6238, Leeren der Zwischenablage |
| `VaultView.spec.tsx` | die Seite: kein Passwort ungefragt sichtbar oder nach dem Sperren im Dokument, nichts Geheimes in Anfragen und Browser-Speichern, kein Schlüssel an ungeprüfte Schlüssel, Rollen in der Oberfläche; die Gerätekennung, der Hinweis nach dem Entsperren (falsche Versuche, anderer Browser, neues Gerät), die Aktivität, ein Köder, der wie jeder Eintrag aussieht und beim Öffnen sperrt |
| `VaultAdminView.spec.tsx` | die Verwaltung: was ohne Schlüssel möglich ist, Rückfragen vor Unumkehrbarem, Protokoll und Kettenprüfung |
| `browserImport.spec.ts` | der Import: CSV mit Anführungszeichen und Zeilenumbrüchen, die Exportformate von Chrome/Edge, Firefox und Safari, ausgelassene Zeilen, fremde Dateien, was schon im Tresor steht, Weitermachen und Abbrechen bei Ablehnungen. In der Seite (`VaultView.spec.tsx`): kein Passwort in der Liste, nichts aus der Datei im Klartext am Server, kein Import für Leser |

Aufruf: `cd frontend && npx vitest run src/main/vault`.

## 11. Browser-Erweiterung

`frontend/extension/` – Chrome, Edge und Firefox (Manifest V3). Der Nutzer klickt die Erweiterung
auf einer Anmeldeseite an, wählt einen Eintrag, und Benutzername und Passwort stehen im Formular.
Sie benutzt den Client des Portals unverändert (`vaultClient.ts` und die Kryptographie aus
Abschnitt 8); eigen sind nur Anmeldung, Speicher, der Abgleich der Seite und das Einfügen.
Tresore und Einträge werden weiter im Portal angelegt und bearbeitet.

**Bauen**

PowerShell (Windows):

```
cd frontend
$env:VAULT_PORTAL_URL = 'https://<portal>'; npm run build:extension
```

bash (Linux, macOS, Git Bash):

```
cd frontend
VAULT_PORTAL_URL=https://<portal> npm run build:extension
```

In PowerShell bleibt die Variable für das Fenster gesetzt (`Remove-Item Env:VAULT_PORTAL_URL` nimmt
sie wieder weg).

Ergebnis: `extension/dist/chromium/` (Chrome, Edge) und `extension/dist/firefox/` – gleicher Code,
nur `manifest.json` unterscheidet sich. Ohne `VAULT_PORTAL_URL` gilt `homepage` aus
`package.json`. **Die Adresse des Portals ist fest eingebaut**, keine Einstellung: Niemand kann
dazu gebracht werden, eine installierte Erweiterung auf einen anderen Server zu richten, und das
Manifest erlaubt Anfragen nur dorthin. `http` nimmt der Build nur für `localhost` an (Name dann
„ProGeo Vault (local)“). Der Code wird nicht minifiziert – er soll lesbar sein für den, der ihn
prüft.

Daneben liegt je Browser `extension/dist/progeo-vault-<Version>-<chromium|firefox>.zip` – derselbe
Ordner gepackt, `manifest.json` zuoberst, ohne Datumsangaben (gleiche Dateien, gleiche Bytes). Das
ist die Datei für die Stores.

Zum Ausprobieren:

- Chrome, Edge: `chrome://extensions` bzw. `edge://extensions` → Entwicklermodus → „Entpackte
  Erweiterung laden“ → `extension/dist/chromium`.
- Firefox: `about:debugging#/runtime/this-firefox` → „Temporäres Add-on laden“ →
  `extension/dist/firefox/manifest.json`. Bis zum Beenden von Firefox. „Add-on aus Datei
  installieren“ unter `about:addons` nimmt nur, was Mozilla signiert hat: dazu das Firefox-Zip bei
  addons.mozilla.org als selbst verteiltes („unlisted“) Add-on hochladen, zurück kommt eine
  signierte `.xpi`. Weil der Code gebündelt ist, will Mozilla auf Nachfrage auch die Quellen samt
  Bauanleitung.

Die Erweiterung bietet nichts in der Seite an (kein Content-Script): Der Nutzer klickt ihr Symbol
in der Symbolleiste an, meldet sich am Portal an, entsperrt den Tresor und sieht dann die Einträge
für die Seite des Tabs.

**Am Server ist nichts zu ändern.** Die Erweiterung fragt mit ihrer Host-Berechtigung für das
Portal an, nicht als Seite einer fremden Origin: `ALLOWED_ORIGINS` bleibt, wie es ist (dort
eingetragen, bekäme sie auch Cookie-Anfragen und CSRF-Vertrauen, die sie nicht braucht).

**Aufbau** (`frontend/extension/src/`)

| Datei | Aufgabe |
|---|---|
| `popup/` (`controller.ts`, `Popup.tsx`, `env.ts`, `messages.ts`) | das Fenster der Erweiterung: anmelden, entsperren, Einträge zur Seite, einfügen. Hält den `VaultClient`; Texte deutsch/englisch nach Browsersprache |
| `portal.ts` | eigene Anmeldung am Portal (`POST /api/token/` mit zweitem Faktor) und die Anfragen an `/v1/vault/` |
| `extensionClient.ts`, `store.ts` | der entsperrte Tresor zwischen zwei Öffnungen des Fensters; bekannte Fingerabdrücke |
| `site.ts` | in welche Seite eingefügt werden darf: https, Public-Suffix-Liste (`tldts`) |
| `fill.ts` | die eine Funktion, die in der fremden Seite läuft |
| `background.ts` | sperrt den Tresor, wenn seine Zeit um ist und kein Fenster offen ist – sonst nichts |
| `build.mjs` (eine Ebene höher) | Build und beide Manifeste |

**Was die Erweiterung darf** (Manifest): `activeTab`, `scripting`, `storage`, `alarms` und
Anfragen an das Portal. Kein Content-Script, kein Zugriff auf „alle Websites“: Eine Seite berührt
sie erst, nachdem der Nutzer sie dort angeklickt hat, und nur diesen einen Tab. Ihre eigene
Content-Security-Policy lässt nur eigenen Code zu und Verbindungen nur zum Portal.

**Regeln beim Einfügen**

- Nur nach einem Klick des Nutzers auf einen Eintrag. Nichts wird von selbst eingefügt, nichts
  abgeschickt.
- Nur in `https`-Seiten und nur in den obersten Rahmen: Ein Anmeldeformular, das in eine andere
  Seite eingebettet ist, bleibt leer.
- Die Adresse der Seite nennt der Browser (der Tab), nie die Seite selbst.
- Angeboten wird ein Eintrag wie im Portal, wenn sein gespeicherter Host der Host der Seite oder
  eine übergeordnete Domain ist – aber **nur bis zur registrierbaren Domain** der
  Public-Suffix-Liste (auch private Endungen wie `github.io`). Ein für `co.uk` gespeicherter
  Eintrag erscheint nirgends.
- Das `secret` wird erst nach dem Klick geholt (steht im Audit-Log). Davor und danach prüft die
  Erweiterung, ob der Tab noch dieselbe Origin zeigt und der eben entschlüsselte Eintrag zu ihr
  gehört; die eingefügte Funktion vergleicht in der Seite ein drittes Mal.
- Gefüllt werden nur sichtbare, änderbare Felder; Formulare für ein neues Passwort
  (`autocomplete="new-password"`) bleiben unberührt. Fragt die Seite zuerst nur nach dem Namen,
  wird nur er eingefügt und der Nutzer klickt auf der nächsten Seite erneut.

**Wo was liegt**

| Was | Wo | Warum |
|---|---|---|
| Hauptpasswort, Hauptschlüssel, Tresor- und Eintragsschlüssel, Passwörter | nur im Arbeitsspeicher des offenen Fensters | wie im Portal |
| entsperrter Tresor: Sitzungs-Token, private Schlüssel | `storage.session` | das Fenster lebt nur, solange es offen ist, und der Browser beendet den Hintergrundprozess nach Sekunden – sonst wäre das Hauptpasswort bei jedem Klick nötig. `storage.session` bleibt im Arbeitsspeicher des Browsers, wird nie auf die Platte geschrieben, ist nur für die eigenen Seiten der Erweiterung lesbar und nach dem Schließen des Browsers leer |
| Login-Tokens des Portals | `storage.local` | wie `localStorage` im Portal; mit ihnen allein liest niemand einen Tresor |
| bekannte Fingerabdrücke | `storage.local` | öffentlich; getrennt von denen des Portals – die Erweiterung lernt sie beim ersten Sehen neu |
| Gerätekennung (`vaultDevice`) | `storage.local` | kein Geheimnis; eine eigene, nicht die des Portals im selben Browser – das erste Entsperren in der Erweiterung wird dem Nutzer wie jeder neue Browser gemailt (Abschnitt 12) |
| Hinweis des letzten Entsperrens (`notice`) | `storage.session`, beim entsperrten Tresor | damit das nächste Fenster ihn noch zeigt; Zeit, IP und Browser des Entsperrens davor, die Zahl falscher Versuche |

Nach dem Entsperren zeigt das Fenster über den Einträgen, wann und von wo der Tresor davor entsperrt
wurde, und – als Warnung – falsche Hauptpasswörter seither. Die ganze Aktivität steht im Portal.

Der Tresor sperrt sich wie im Portal nach der Leerlaufzeit der Richtlinie (gerechnet ab der letzten
Handlung im Fenster), spätestens nach der Sitzungsdauer, wenn der Server die Sitzung beendet hat,
beim Sperren und Abmelden im Fenster und mit dem Schließen des Browsers. Ist kein Fenster offen,
weckt ein Alarm den Hintergrundprozess, der die Schlüssel verwirft und die Sitzung am Server
beendet.

Der Hintergrundprozess nimmt keine Nachrichten an: Weder eine Seite noch eine andere Erweiterung
kann die Erweiterung etwas fragen.

**Grenzen**

- Ein eingefügtes Passwort kann die Seite lesen – wie ein getipptes. Die Erweiterung schützt davor,
  es der falschen Seite zu geben, nicht vor einer kompromittierten richtigen.
- Schadsoftware auf dem Rechner oder eine andere Erweiterung mit Zugriff auf alle Seiten sieht,
  was eingefügt wird.
- Wer den Weg beherrscht, auf dem die Erweiterung installiert und aktualisiert wird, kann anderen
  Code ausliefern. Deshalb selbst verteilen (nicht gelisteter Store-Eintrag oder verwaltete
  Installation) und Updates wie ein Deployment behandeln.
- Die Fingerabdrücke anderer Nutzer vertraut die Erweiterung beim ersten Sehen dem Server
  (Trust on first use), unabhängig davon, was das Portal im selben Browser schon kennt. Zeigt der
  Server später andere, hält sie an und zeigt beide zum Vergleich.

**Nicht umgesetzt:** Einrichten des Tresors und Bearbeiten von Einträgen in der Erweiterung (im
Portal), Speichern neuer Zugangsdaten beim Anmelden, Einmalcodes (TOTP) einfügen, Kopieren in die
Zwischenablage, Formulare in eingebetteten Rahmen, ein Symbol im Eingabefeld, Import der im
Browser gespeicherten Passwörter.

**Tests** – `frontend/extension/src/*.spec.ts`, Aufruf `cd frontend && npx vitest run extension`:

| Datei | prüft |
|---|---|
| `site.spec.ts` | nur https; übergeordnete Domains bis zur registrierbaren und nicht weiter; keine Geschwister, keine Endungen; ein Eintrag für eine öffentliche Endung wird nicht angeboten, obwohl die Suche des Portals ihn findet |
| `fill.spec.ts` | die eingefügte Funktion, aus ihrem Quelltext ausgeführt wie im Browser: füllt und meldet es der Seite, schickt nichts ab, nichts auf einer anderen Origin, keine unsichtbaren oder gesperrten Felder, kein Formular für ein neues Passwort, Anmeldung in zwei Schritten, Shadow-DOM |
| `portal.spec.ts` | Anmeldung mit zweitem Faktor und ihre Ablehnungen; Anfragen nur an das Portal, ohne Cookies, ohne Weiterleitung; Erneuern der Tokens, auch wenn Fenster und Hintergrundprozess es gleichzeitig tun; ein abgelehntes Login wird vergessen |
| `popup/controller.spec.ts` | das Fenster gegen den Stellvertreter-Server mit echter Kryptographie: kein `secret` vor dem Klick, kein Einfügen nach einem Wechsel der Seite (auch während des Abrufs), kein Eintrag für eine andere Seite; der entsperrte Tresor nur in `storage.session`, Sperren nach Leerlauf, durch den Server, für einen anderen Nutzer; geänderte Schlüssel eines Kollegen; die eigene Gerätekennung und der Hinweis nach dem Entsperren, auch im nächsten Fenster |
| `realBrowser.spec.ts` | die gebaute Erweiterung in einem echten Chromium (Playwright): Manifest, Content-Security-Policy, Speicher, Einfügen in eine Seite. Nur mit `VAULT_EXTENSION_E2E=1` und vorhandenem Build |

## 12. Aktivität und Alarme

`progeo/vault/activity.py`. Ein mitgelesenes Hauptpasswort hinterlässt keine Spur, seine Benutzung
schon. Drei Dinge machen sie sichtbar: bekannte Geräte, die eigene Aktivität und Alarme. Keines
davon verhindert den Zugriff – sie verkürzen die Zeit, bis er auffällt.

**Bekannte Geräte**

Ein Client erzeugt einmal 32 Zufallsbytes und behält sie (`device.ts`: Portal in `localStorage`,
Erweiterung in `storage.local`, Schlüssel jeweils `vaultDevice`). Er sendet sie bei
`POST keys/enroll/` und `POST keys/unlock/` im Körper mit:

| Feld | Inhalt |
|---|---|
| `device` | die Kennung, base64url, 32 Bytes (400 `invalid_format` bei anderem) – optional |
| `client` | `portal` oder `extension` – alles andere wird nicht übernommen |

Der Server speichert nur den SHA-256-Hash (`VaultDevice`: je Nutzer und Hash eine Zeile mit
Client, User-Agent, erster und letzter IP und Zeit). Audit-Einträge tragen die ersten 16
Hex-Zeichen davon.

- Der Browser, in dem der Tresor eingerichtet wird, ist von Anfang an bekannt.
- Entsperrt ein Browser, den der Server für diesen Nutzer noch nicht kennt: Mail an den Nutzer
  (`new_device`), und die Antwort trägt `new_device: true`.
- **Ohne `device` gilt jedes Entsperren als neu.** Die Kennung wegzulassen ist kein leiser Weg.
  Dasselbe gilt für einen Browser, der nichts behält (privates Fenster, gelöschte Website-Daten):
  eine Mail je Entsperren.
- Ein neues Hauptpasswort vergisst alle Geräte außer dem, das es gesetzt hat; ein Zurücksetzen
  vergisst alle. Das nächste Entsperren von jedem wird wieder gemeldet.
- Portal und Erweiterung im selben Browser sind zwei Geräte.

Grenze: Die Kennung liegt neben dem Login im Speicher des Browsers. Wer das Profil kopiert, hat
beides und gilt als der bekannte Browser. Erkannt wird das Hauptpasswort, das von **woanders**
benutzt wird.

**Antwort auf das Entsperren** – `POST keys/unlock/` liefert zusätzlich

```
"activity": {
  "new_device": false,
  "failed_unlocks": 2,
  "last_unlock": {"time": 1800000000, "ip": "…", "client": "portal",
                  "browser": "Firefox 133 · Windows", "this_device": true}
}
```

`last_unlock` ist das Entsperren **davor** (`null` beim ersten), `failed_unlocks` zählt falsche
Hauptpasswörter seither. Das Portal zeigt beides unter der Überschrift, die Erweiterung über den
Einträgen; falsche Versuche als Warnung. Wer ein Hauptpasswort probieren kann, ist mit dem Login
des Nutzers schon angemeldet – ein Fehlversuch, den der Nutzer nicht selbst gemacht hat, heißt:
Login-Passwort **und** zweiten Faktor prüfen.

**Eigene Aktivität** – `GET activity/?before=&limit=` (entsperrt), im Portal der Knopf „Aktivität“:

- `sessions`: die entsperrten Sitzungen des Nutzers, die noch gelten – Browser, Client, IP,
  entsperrt um, zuletzt benutzt, `current` für die eigene. „Überall sperren“ beendet alle.
- `entries`: die Audit-Einträge über den Nutzer (was er tat und was mit ihm getan wurde, etwa ein
  Zurücksetzen durch den Administrator), neueste zuerst, wie in Abschnitt 6, dazu `client`,
  `browser`, `this_device`. Kein Eintrag eines anderen Nutzers, kein Wert aus einem Tresor.

**Mails** – eine Vorlage `emails/vault_notice.html` (Deutsch, `en/`, `nl/`), je Empfänger in
seiner Sprache, mit Zeit, IP und Browser, nie mit einem Wert aus dem Tresor:

| Anlass | an |
|---|---|
| `new_device` – entsperrt von einem neuen Gerät | Nutzer |
| `unlock_locked` – nach zu vielen falschen Hauptpasswörtern gesperrt | Nutzer |
| `password_changed` – neues Hauptpasswort | Nutzer |
| `keys_reset` – Schlüssel zurückgesetzt (durch den Administrator: ohne dessen IP und Browser) | Nutzer |
| `bulk_read`, `decoy_read` – Alarm | Nutzer, Administratoren, bei einem Köder im geteilten Tresor dessen Verwalter |

Administratoren sind hier, wer `module_vault_admin` selbst hält (direkt oder über eine Gruppe) –
nicht jeder Superuser. Eine Mail, die nicht gebaut oder versendet werden kann, bricht den Aufruf
nie ab (Logzeile `[VAULT]`).

**Alarme**

| Alarm | wann | Audit |
|---|---|---|
| Massenabruf | ein Nutzer ruft in `VAULT_BULK_READ_SECONDS` (600) das `secret` von mindestens `VAULT_BULK_READ_ITEMS` (20, 0 = aus) **verschiedenen** Einträgen ab | `alert_bulk_read` mit `items`, `seconds`, `sessions_ended` |
| Köder | das `secret` eines Köder-Eintrags wird abgerufen | `alert_decoy_read` mit Tresor, Eintrag, `sessions_ended` |

Ein Alarm schreibt den Audit-Eintrag, mailt und **beendet alle entsperrten Sitzungen des Nutzers**
(`VAULT_ALARM_LOCKS=0`: nur Eintrag und Mail). Der auslösende Abruf wird noch beantwortet – eine
Ablehnung würde den Köder verraten; jeder weitere Aufruf bekommt 403 `vault_locked`. Je Zeitfenster
gibt es einen Alarm, nicht einen je Abruf.

Die Schwelle zählt Abrufe, nicht Listen: Wer einen Tresor durchblättert, löst nichts aus; wer in
zehn Minuten zwanzig Passwörter öffnet oder kopiert, schon. Ist das im Betrieb üblich (Aufräumen,
Passwortwechsel in Serie), die Schwelle anheben.

**Köder-Einträge.** Ein Eintrag, den niemand braucht und dessen Name lockt („Bank Zugang alt“).
Im Dialog eines neuen Eintrags der Haken „Köder-Eintrag“; im Protokoll `"decoy": true` bei
`POST vaults/<id>/items/` (nur dort, nur `true`/`false`).

- Die Markierung steht in **keiner** Antwort, keinem Audit-Eintrag, nicht im Django-Admin. Auch
  der Client, der ihn angelegt hat, erfährt sie nicht wieder: Ein Eindringling mit entsperrtem
  Tresor soll den Köder nicht umgehen können. Der Nutzer muss sich merken, welcher es ist.
- Sie lässt sich nachträglich weder setzen noch entfernen.
- Löschen: den Köder öffnen (Alarm, Sperre), wieder entsperren und innerhalb des Zeitfensters
  löschen – der Alarm fällt je Köder nur einmal je Fenster.
- In einem geteilten Tresor trifft der Alarm den, der ihn öffnet: seine Sitzungen enden, die Mail
  geht an ihn, die Administratoren und die Verwalter des Tresors.

**Was das nicht leistet**

- Schadcode im Browser des Nutzers (bösartige Erweiterung mit Zugriff auf das Portal, XSS,
  Schadsoftware) arbeitet im bekannten Gerät und in dessen Sitzung. Auffallen kann er nur über
  die Abrufe – Massenabruf oder Köder.
- Wer langsam abruft und den Köder kennt oder meidet, bleibt unter der Schwelle.
- Ein Angreifer mit dem Postfach des Nutzers kann die Mails löschen; die Aktivität im Portal und
  das Audit-Log bleiben.
