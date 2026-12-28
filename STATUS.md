# Projektstatus – ioBroker BambuLab Connect

Einzige Statusdatei des Projekts. Sie wird nur auf `main` gepflegt, kurz gehalten und nur bei echten Änderungen aktualisiert (keine reinen Status-Commits).

## Stand 22.11.2026 – Version 0.4.14

- **Auf `main`, noch nicht am Drucker getestet (auf Nutzerwunsch vor dem Hardwaretest übernommen, 27.11.2026):** Druckverlauf pro Drucker in `<Drucker>.history.jobs` (letzte 50 beendete/fehlgeschlagene Drucke als JSON) – Datenquelle für die Bambu-Anzeige in HomePilot.
- **Auf `main`, noch nicht am Drucker getestet (auf Nutzerwunsch vor dem Hardwaretest übernommen, 01.12.2026):** Vorschaubild, Titel, Designer und MakerWorld-ID pro Druck für HomePilot. Der Adapter lädt einmal pro Druck die 3MF per FTPS (Port 990) vom Drucker, legt das Plattenbild als Datei in `previews/<Drucker>/<Auftrag>.png` ab und ergänzt `history.jobs` sowie den neuen Datenpunkt `history.current`. Neue Abhängigkeit `basic-ftp`. `design_id` melden H2C und X1C, der A1 Mini nicht.
- **Auf `main` (06.12.2026, am A1 Mini 2 bestätigt):** A1 und A1 mini haben keinen Kammersensor, melden aber fest 5 °C: `temperature.chamber_temper` wird dort nicht mehr geschrieben und beim Start gelöscht (Erkennung über das eingestellte Modell oder die Seriennummer 030…/039…). MakerWorld-Erkennung: `ProfileUserId` zählt nicht mehr (setzt Bambu Studio auch bei eigenen Modellen), `DesignerUserId` nur mit Designer.
- **Auf `main` (06.12.2026):** Kammertemperatur: Meldet der Drucker kein `chamber_temper`, aber `device.ctc.info.temp` (X1CC mit aktueller Firmware: kein `chamber_temper`, `ctc.info.temp` = 35), wird der Wert (untere 16 Bit) als `<Drucker>.temperature.chamber_temper` übernommen. HomePilot zeigt ihn damit ohne App-Änderung; am X1CC am 06.12.2026 bestätigt (35 °C).
- **Auf `main` (28.12.2026):** Befehl `sendTo("bambulab-connect.0", "getCameraAccess")` liefert pro Drucker ID, Name, IP, Access Code und Kameraart (`rtsp` für X1/H2/P2 über Port 322, `jpeg` für A1/P1 über Port 6000), ohne Seriennummer. Zweck: HomePilot öffnet die Kameras selbst, ohne dass die Codes in der App eingetragen werden. Jeder Client mit Zugriff auf ioBroker kann die Codes damit abfragen (Nutzerentscheidung 28.12.2026: im Heimnetz vertretbar). Am System noch nicht getestet. Beobachtung 28.12.2026: H2C und X1CC melden `camera.ipcam.rtsp_url` = `disable`, der RTSPS-Stream ist dort aus.
- **Auf `main` (14.12.2026):** Meldet ein Drucker `vt_tray: null` (Warnung „State attribute definition missing for 'vt_tray'“ vom 14.12.2026), wird das Feld verworfen; der Ordner `<Drucker>.ams.vt_tray` bleibt mit den letzten Werten erhalten. Am Drucker noch nicht bestätigt.
- **Auf `main` (13.12.2026):** Definitionen für `current_temp`, `target_temp` (°C, nur lesend), `extruder_index` und `length` aus neuerer Firmware (Warnungen „State attribute definition missing“ im Log vom 13.12.2026). Am Drucker noch nicht bestätigt: Warnungen müssen nach Neustart ausbleiben.
- **0.4.14:** `<Drucker>.raw.err2.err_code` als gemischter Typ: Der H2C sendet bei aktivem Fehler (z. B. Luftdruck-Fehlalarm am 22.11.2026) einen Text-Code, der vorher abgelehnt wurde. Format dieses Codes noch unbekannt.
- **0.4.13:** Zugangsdaten-Vergleich mit dem Original-Adapter `bambulab` entfernt (Original wurde am 20.11.2026 deinstalliert); Zugangsdaten-Diagnose nur noch im Debug-Log. Verbindung und Datenpunkte unverändert.
- **0.4.12:** Definitionen für die HMS-Felder `action` und `timestamp` (`<Drucker>.status.hms.<n>`) aus neuerer A1-Firmware (Warnung im Log vom 20.11.2026); sonst wie 0.4.11.

### 0.4.11 (19.11.2026)

- **Drucker im Einsatz:** vier (2× A1 Mini, X1C, H2C).
- **0.4.11 am echten System getestet (19.11.2026):** Installation, alle vier Drucker online, Testdruck auf dem X1C mit Alexa-Fertigmeldung, Adapter-Neustart mit sauberem Wiederverbinden.
- **Enthält:** den bisherigen Stand von `feature/multi-printer` (0.4.10), die AMS-Definitionen `cfs`/`dry_sf_reason` und die Aufräumarbeiten (PR #10).
- **Installationsquelle:** `main` – `https://github.com/Apropo1710/ioBroker.bambulab-connect` (seit 19.11.2026; vorher `feature/multi-printer`).
- Weitere Branches nur kurzzeitig für einzelne Änderungen; nach dem Merge löschen.

## Funktionsumfang

- Mehrere Drucker mit getrennten Laufzeit- und Verbindungszuständen.
- Lokale Druckersuche im Admin (Name, IP, Seriennummer, Modell); der Access Code wird immer manuell eingetragen.
- Offline-Drucker bleiben beim Start still; Verbindungsverlust wird als Info mit Druckernamen geloggt.
- Erkennung von Drucker-OTA- und AMS-Firmwareupdates (Präfixe `ams/`, `ams_f1/`, `n3f/`, `n3s/`).
- Druckverlauf `<Drucker>.history.jobs`: Eintrag beim Wechsel von einem aktiven Zustand nach `FINISH`/`FAILED`; Drucke, die enden, während der Adapter nicht läuft, fehlen.
- Warnungsdatei `warnMessages.json` liegt im Instanz-Datenverzeichnis.

## Tests

- `npm run test:unit` (Unit- und Paket-Tests) läuft lokal und in der CI („Test and Release“).
- Die CI führt außerdem Lint und die TypeScript-Prüfung (`npm run check`) aus; beide müssen ohne Fehler durchlaufen (Stand 19.11.2026: 0 Warnungen, PR #12).
- Die CI prüft zusätzlich den Adapterstart (Integrationstest) auf Ubuntu, Windows und macOS mit Node 22/24, mit der stabilen js-controller-Version (`controllerVersion: 'stable'`, npm-Tag `stable`, seit Dezember 2026 js-controller 8). Seit 28.12.2026 mit `@iobroker/testing` 6.3: Version 5.2 fand bei js-controller 8 die `iobroker.json` nicht, der Integrationstest war deshalb seit 14.12.2026 rot. Lokal mit 6.3 grün.
- CI-Erfolg ersetzt keinen Test am echten Drucker.

## Offene Punkte

- `<Drucker>.info.connection` wurde nie auf `true` gesetzt (seit Einführung des Verbindungsstatus pro Drucker); behoben am 27.11.2026, am Drucker noch nicht bestätigt.
- Druckverlauf am Drucker testen: nach einem Testdruck muss ein Eintrag in `<Drucker>.history.jobs` stehen (fertig und abgebrochen).
- Vorschaubild: Erster Test 01./02.12.2026 an X1CC und H2C fehlgeschlagen (Log „job file not found on printer (0 3MF files checked)“) – vermutlich lehnte der FTP-Server des Druckers (vsftpd, verlangt TLS-Sitzungswiederverwendung) die Datenverbindung bei TLS 1.3 ab; behoben durch Begrenzung auf TLS 1.2, Fehler je Ordner jetzt im Log. MakerWorld-Link (H2C) am Gerät bestätigt. Erneut testen: bei H2C, X1C und A1 Mini muss nach Druckstart `history.current` mit `previewFile` gefüllt sein und das Bild unter Objekte → Dateien → `bambulab-connect.0.previews` liegen; Am A1 Mini 2 am 06.12.2026 bestätigt (Bild, Titel, Designer). Am X1CC am 06.12.2026 weiter fehlgeschlagen: Anmeldung klappt, aber schon die erste Ordnerliste endet mit „Server sent FIN packet unexpectedly“, danach war die Verbindung für alle Ordner zu („Gesendete Dateien auf externem Speicher speichern“ ist am Drucker an). Seitdem: reines PASV statt EPSV (wie ftplib/Home Assistant), Neuverbindung je Ordner, bei Totalausfall die letzten FTP-Protokollzeilen im Log. Ursache (06.12.2026, lokal mit vsftpd `require_ssl_reuse=YES` nachgestellt, gleiche 522-Meldung): basic-ftp öffnet die TLS-Datenverbindung ohne Host, Node verwendet eine gespeicherte TLS-Sitzung aber nur für denselben Host – die Sitzung wurde nie wiederaufgenommen. Behoben, indem der Host in den TLS-Optionen mitgegeben wird; lokal funktionieren Ordnerliste und Download damit. Die Zwischenversuche (PASV, Neuverbindung ohne Session-Ticket) sind wieder entfernt; Neuverbindung je Ordner und TLS-Diagnose im Log bei Totalausfall bleiben. Am X1CC am 06.12.2026 bestätigt (Bild von „Kopf“ in HomePilot). A1 Mini 2 (MakerWorld-Druck) am 06.12.2026 weiter bestätigt. H2C am 06.12.2026: FTPS klappt (309 3MF-Dateien gelesen), aber kein Dateiname passt – der H2C meldet bei MakerWorld-Drucken den Profilnamen („0.2mm layer, 3 walls, 15% infill“) als Auftragsnamen. Seitdem: passt kein Name, werden die 3 neuesten 3MF geladen und am Inhalt erkannt (`ProfileTitle` = Auftragsname oder `DesignModelId` = `design_id`); am H2C am 06.12.2026 erfolglos („newest 3 checked by content“). Ursache gefunden: basic-ftp liefert bei vsftpd (LIST) kein `modifiedAt`, die „neuesten“ waren beliebige Dateien. Seitdem wird das LIST-Datum selbst gelesen (`listEntryTime`); bei Fehlschlag stehen die geprüften Dateien mit Datum, Titel, Profil und Design-ID sowie die Anzahl je Ordner im Log. Am H2C am 06.12.2026 bestätigt (MakerWorld-Druck „Bosch GBL 18V-750 / 800 Wall Mount“ mit Bild, Titel, Designer). Damit Vorschaubild an allen vier Druckern bestätigt. Seit 09.12.2026 wird für Kalibrier- und andere Firmware-G-codes (`gcode_file` unter `/usr/`, z. B. `auto_cali_for_user_param.gcode`) keine Vorschau mehr gesucht; vorher durchsuchte der Adapter dabei alle 3MF-Dateien und schrieb „job file not found“ ins Log (X1CC). Am Drucker noch nicht getestet.
- Vorschaubild H2C 13.12.2026 fehlgeschlagen (Druck „AllBases (1)“, aus Bambu Studio am PC gestartet): Unter den 314 3MF-Dateien (`/` 306, `/cache` 8) war keine von diesem Tag, die neueste vom 11.12.2026; der Drucker meldete `gcode_file` `/data/Metadata/plate_1.gcode`. Seitdem: Dateiname passt auch, wenn er sich nur um `_plate_<n>` unterscheidet; bei Fehlschlag stehen Unterordner und Dateien ohne Datum im Log. Nutzer druckt immer über die Cloud; am Display heißt der Auftrag mit `_plate_1`. Die Vermutung, der H2C lege die 3MF erst nach Druckende ab, ist widerlegt (13.12.2026: auch nach Druckende keine Datei, weiterhin 314 Dateien, neueste vom 11.12.2026); die zusätzliche Suche nach Druckende wurde wieder entfernt. Ursache (13.12.2026): FTP zeigt nur den USB-Stick; „AllBases (1)“ lag laut Display im internen Speicher, der von außen nicht lesbar ist. Die Option „Gesendete Dateien auf externem Speicher speichern“ war beim H2C aus; der Nutzer hat sie in Bambu Studio (am Display nicht auffindbar) eingeschaltet. Am 13.12.2026 bestätigt: Cloud-Drucke „Bases for trophys and minis“ (fertig und abgebrochen) mit Bild, Titel und Designer in HomePilot und im Druckverlauf. Hinweis für Anwender: Ohne diese Option gibt es beim H2C für Cloud-Drucke kein Vorschaubild. A1 Mini 2 („3D Druck Kaan_plate_3.3mf“, 13.12.2026) ohne Bild und ohne Log-Meldung: beim nächsten Druck prüfen.
- Falls macOS-Runner bei GitHub wieder ausfallen: macOS in der CI-Matrix erneut pausieren.

## Regeln für Änderungen

1. Vor Änderungen diese Datei und die betroffenen Quelldateien lesen.
2. Zusammengehörige Änderungen bündeln; pro Stand ein CI-Lauf.
3. Vor dem Push `npm run lint`, `npm run check` und `npm run test:unit` ausführen.
4. CI-Ergebnis, lokale Tests und Hardwaretest klar unterscheiden.
5. Eigene Änderungen nach grünen lokalen Prüfungen (lint, check, test:unit) sofort per PR nach `main` übernehmen; installiert wird immer von `main`, nie von einem Branch (Nutzerentscheidung 01.12.2026). Der Test am Drucker folgt danach und bleibt hier offener Punkt, bis er bestätigt ist. Ausnahme: Dependabot-Updates (einmal im Monat am 13.; Laufzeit-Bibliotheken nur Fehlerkorrekturen und Sicherheitsupdates, Entwicklungswerkzeuge auch kleinere Updates) werden nach grüner Test-Matrix automatisch gemergt und bei der nächsten Installation am Drucker mitgetestet – ein Merge auf `main` aktualisiert die laufende ioBroker-Installation nicht.
6. Herkunftshinweis und MIT-Lizenz erhalten.
7. Keine veralteten Branches, PRs oder Dateien liegen lassen.
8. Getestet wird immer gegen die stabile ioBroker-Version (`controllerVersion: 'stable'` in `test/integration.js`), nie gegen Beta oder `dev` – der Nutzer setzt selbst nur stable ein (Nutzerentscheidung 01.12.2026).
9. Arbeitsregeln für Menschen und KI-Werkzeuge stehen in `AGENTS.md` (`CLAUDE.md` verweist darauf); der Workflow „Docs guard“ verhindert weitere Statusdateien.
