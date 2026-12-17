# Frag Herbert – dein Stellplatzbuch

Stellplätze sammeln, beschreiben und wiederfinden. Statische Web-App ohne Server: alle Daten liegen in der Datenbank des Browsers,
gesichert wird mit einer Backup-Datei. Ohne Build-Werkzeug, ohne Fremdskripte (MapLibre GL liegt unter `maplibre/`).

| Datei | Aufgabe |
|---|---|
| `app.js`, `app.css`, `blatt.js` | Oberfläche, ziehbares Blatt |
| `karte.js`, `kartenstil.js` | Karte (MapLibre), Ebenen |
| `daten.js` | Datenschicht für die Oberfläche, Fotos verkleinern (EXIF samt GPS fällt weg) |
| `plaetze.js` | Rechenregeln: Nächte, Zusammenführen, Koordinaten lesen, fremde Daten prüfen |
| `speicher.js` | IndexedDB |
| `backup.js`, `zip.js` | Backup erstellen, prüfen, einspielen |
| `abgleich.js` | Abgleich eines Imports mit dem Bestand: Gruppen, Fragen, Auflösen (Regeln ohne Oberfläche) |
| `import.js` | GPX, KML/KMZ, GeoJSON, Google Takeout, CSV, Fotos mit GPS → geprüfte Vorschau, rückgängig machbar |
| `ha.js` | Verbindung zu Home Assistant: Anmeldung, Stand holen, Änderungen schicken, Bilder (siehe unten) |
| `info.js` | Texte Datenschutz und Lizenzen (Einstellungen) |
| `laender.js`, `laender.json` | Land zu Koordinaten ohne Netz (Natural Earth, erzeugt mit `tools/laender.py`); lädt erst bei Bedarf |
| `sw.js` | Offline: App-Dateien, angesehene Kartenkacheln |

```bash
tools/server.py                      # http://localhost:8790/ (nur dieser Rechner)
tools/pruefen.py                     # Versionen, Vollständigkeit, Lizenzdateien, Datenschutztext, keine privaten Angaben
tools/test.py <ordner> [--seit <ref>]           # voll: vier Geräte gleichzeitig (WebKit/Chromium), vorher pruefen.py
tools/test.py <ordner> --schnell [--seit <ref>] # schnell: nur iPhone
tools/uebergang.py <git-Ref> [ordner] # Update von <git-Ref> auf den Arbeitsstand: Daten müssen erhalten bleiben
```

**Neue Version:** `VERSION` in `app.js` und `sw.js` erhöhen, die `?v=` der geänderten Dateien überall angleichen, `tools/pruefen.py`, `tools/test.py`.

**Tests – welche Stufe?** Immer mit `--seit <zuletzt veröffentlicht>` (Übergangstest läuft gleichzeitig mit).

- **schnell** (`--schnell`, nur iPhone/WebKit, alle Schritte): kleine, örtlich begrenzte Änderung – Optik, Texte, eine neue Art,
  ein einzelner Fehler.
- **voll** (Vorgabe, iPhone, Android, Mac, Chrome gleichzeitig): mehrere Änderungen auf einmal; alles an Daten/Speicher,
  HA-Abgleich, Import/Export, Backup, Service Worker, Karte; und spätestens nach drei schnellen Veröffentlichungen in Folge.
- Stockt WebKit unter Last (Zeitüberschreitung beim Laden), das Gerät einzeln wiederholen (`tools/test.py <ordner> iphone`)
  oder `--nacheinander`.

**Veröffentlichen:** Push auf `main` → `.github/workflows/seite.yml` prüft mit `tools/pruefen.py` und stellt nur bei Erfolg
die App-Dateien (ohne `tools/`) auf <https://frag-herbert.github.io/>. Vorher lokal `tools/test.py <ordner> [--schnell] --seit <zuletzt veröffentlicht>`.

## Testversion (0.x)

Bis 1.0 zeigt die App „Testversion“ und erinnert früher an Backups. Funktionen dürfen sich ändern, **gespeicherte Daten nicht verloren gehen**.

## Datenformat

Tester haben echte Daten in ihrem Browser. Jede neue Version muss Datenbank und Backups jeder früheren Version lesen können.

- **Datenbank** (`speicher.js`, `FASSUNG`): Aufbau nur über neue Schritte `if (e.oldVersion < N)` ändern, bestehende nie anfassen.
  Felder in den Datensätzen dürfen dazukommen; fehlende Felder müssen beim Lesen einen Vorgabewert bekommen (`aufbereiten`).
- **Backup** (`backup.js`, `FASSUNG`): neue Felder sind erlaubt, solange ältere Versionen sie übergehen können. Ändert sich die Bedeutung
  eines Feldes, Fassung erhöhen; ältere Fassungen werden weiter eingelesen. Ein Backup aus einer neueren Fassung lehnt die App mit Hinweis ab.
- Vor jeder Veröffentlichung: `tools/uebergang.py <zuletzt veröffentlichter Commit>`.

## Besuche und Übernachtungen, „Will ich hin“

- **Besuche und Übernachtungen** sind ohne Home Assistant zuerst aus (Einstellungen → Erweitert, localStorage `herbert-besuche`);
  wer schon einmal mit HA verbunden war, hat sie an; im HA-Bestand sind sie immer an. Aus heißt nur ausgeblendet: Besuche bleiben
  in der Datenbank und im Backup und sind nach dem Einschalten wieder da. Ohne Besuche gibt es die Sortierungen „Zuletzt besucht“,
  „Übernachtungen“ und „Besuche“ nicht (wirksam ist dann „Zuletzt angelegt“), keine Besuche bei Import und „Ich bin gerade hier“.
- **„Will ich hin“** (Feld `vorgemerkt`, seit 0.20.0) setzt man von Hand im Formular. Vorher galt jeder Platz ohne Besuch als vorgemerkt;
  das Feld fehlt in älteren Daten und Backups und heißt dann „nicht vorgemerkt“. Seit 0.23.0 auch im HA-Bestand (Feld `vorgemerkt`);
  ein neuer Besuch setzt es zurück (in der App und bei der Erkennung in HA).
- **Nicht besucht** (seit 0.23.0): Plätze ohne Besuch tragen in Liste und Details das Etikett „nicht besucht“, auf der Karte einen
  gestrichelten Ring; Filter „nicht besucht“ unter Filter → Stand. Nur bei eingeschalteten Besuchen (im HA-Bestand immer).

- **Aktivitäten ausblenden** (Einstellungen → Aktivitäten, localStorage `herbert-aktivitaeten-aus`, Liste der ausgeblendeten
  Schlüssel): betrifft nur Formular, Details, Filter und Suche. Die Daten behalten alle bekannten Aktivitäten; beim Speichern
  bleiben ausgeblendete, wie sie waren. Neu in 0.21.0: Aktivität `fahrrad`, Ausstattung `waschmaschine` (auch in HA).

## Arten

Parkplatz, Natur, Stellplatz, Campingplatz, (seit 0.22.0) **Versorgung** und (seit 0.23.1) **Freizeit** (Plätze bei einer Freizeit- oder
Sporteinrichtung: Kletterhalle, Pumptrack, Skatepark, Schwimmbad …). Versorgung: Orte nur mit Dienstleistungen wie Waschsalon, Wasserstelle
oder Entsorgung – was es dort gibt, steht in der Ausstattung (Wasser, Entsorgung, Waschmaschine …). Home Assistant nimmt die Art als Text an;
ältere App-Versionen kennen neuere Arten nicht und lassen die Art beim Einlesen leer.

## Home Assistant (optional)

Wer eine eigene Home Assistant mit der Integration `frag_herbert` hat, kann sich unter Einstellungen → Home Assistant verbinden.

- Anmeldung über die Anmeldeseite von HA (OAuth, `client_id` = Adresse der App); Token nur in diesem Browser.
- `GET <HA>/api/frag_herbert/stand` (ganzer Stand im Datenformat unten, `quelle: "ha"`) und `…/foto/<ID>[?groesse=vorschau]`, beide mit Token.
  Die Adresse der App muss in HA unter `cors_allowed_origins` stehen.
- Die Plätze aus HA liegen in einer **eigenen Datenbank** (`frag-herbert-ha`); umschalten unter Einstellungen → Plätze (lädt neu).
- `…/stand?seit=N&kennung=K` holt nur Änderungen (Stand-Nummer und Kennung in meta `ha-stand`, Stand je Platz in `ha-basis`).
- **Plätze ohne Besuch** (seit 0.23.0): auch im HA-Bestand – anlegen ohne Besuch, letzten Besuch löschen, Import ohne Datum, „Plätze von
  diesem Gerät übernehmen“ samt vorgemerkten. HA führt sie im selben Protokoll; die übrigen Teile von HA (Todo-Listen, Dashboard-Karte,
  Kurzbefehle, Pi-Webapp) sehen sie nicht. Kommt der Camper in ihrem Umkreis an, trägt die Erkennung dort den ersten Besuch ein.
- **Schreiben (Stufe 2a–2e):** Beschreibung, Nächte, Besuche, Fotos, neue Plätze und Löschen sind im HA-Bestand änderbar; jede Änderung kommt in die Warteschlange
  (meta `ha-warteschlange`: je Platz Basis-Stand, geänderte Felder und Nächte). `ha.abgleichen()`: holen, Plätze mit offenen Änderungen
  gegen den neuen Stand aus HA zusammenführen (`haZusammenfuehren`: lokal geänderte Felder bleiben, außer HA hat sie danach geändert),
  dann `POST …/aenderungen` mit Vorgangs-ID (bei gleichem Inhalt dieselbe, HA spielt nichts doppelt ein). Abgelehnt, weil HA den Platz
  inzwischen geändert hat → neue Runde. Alles andere lehnt `speicher.js` im HA-Bestand ab (nur Änderungen mit `{ ha: true }`).
- **Export im HA-Bestand** (Einstellungen → Home Assistant → Exportieren): holt vorher den Stand; große Bilder, die nicht auf dem Gerät
  liegen, lädt er aus HA nach, ohne sie abzulegen (`ha.bildHolen(…, { merken: false })`). Die Größe steht vorher da (`groesse` je Foto im
  Stand). „Nur Vorschauen“ schreibt `nur_vorschau: true` und keine `fotos/`; der Import nimmt dann die Vorschau als großes Bild.
- Feld `park4night` (Platznummer oder Link auf park4night.com, `park4nightNormal` in `plaetze.js`); HA nimmt es im Änderungssatz an.
- `…/steckbrief`: gemessene Werte je Platz, im Detail als „Gemessen“ (meta `ha-steckbrief`, offline nutzbar).
- **Fotos offline:** Nach jedem Abgleich holt `vorabLaden` die fehlenden Vorschauen, mit „Fotos in voller Größe offline“ auch die großen
  (Schalter in localStorage `herbert-fotos-offline`; aus = große Bilder vom Gerät, außer noch nicht hochgeladenen).
- **Takt:** Solange die App sichtbar ist, jede Minute Abgleich (nur Änderungen) und Camper-Standort; nicht bei offenem Formular.
- `…/camper`: Standort des Campers für „Entfernung vom Camper“ (Filter und Sortierung).
- Nächte: `naechte` (von Hand) vor `naechte_auto` (aus den Messungen in HA) vor „Übernachtung“.
- Test: `tools/test.py` startet `tools/server.py` mit einer HA-Attrappe (`HERBERT_HA_ATTRAPPE`).

## Lizenz

Eigener Code: [MIT](LICENSE). Bestandteile Dritter und Kartenquellen: [HINWEISE.md](HINWEISE.md); wegen der Luftbilder von EOX (CC BY-NC-SA) nicht kommerziell.
