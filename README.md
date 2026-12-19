# Training – 4×4 & Kieser (PWA)

Progressive Web App für das eigene Training: **Norweger-4×4** mit Polar H10 (Web Bluetooth) und **Kieser-Log**,
mit Wochenziel, Jahresquote, adaptiver HFmax und Trends. Rein statisch (HTML/CSS/JS, ES-Module), kein Build-Schritt,
kein Backend – läuft auf GitHub Pages unter `/trainings-app/` und offline.

## Funktionen

- **4×4-Protokoll:** 10 min Aufwärmen, 4 × 4 min bei 85–95 % HFmax, 3 min aktive Pause bei 60–70 %, 3 min Cool-down (38 min).
  Große HF-Anzeige mit Zonenfarbe, Phase, Restzeit, Phasenbalken; Ton (+ 3-2-1-Countdown) und Vibration bei Phasenwechsel;
  Bildschirm bleibt an (Wake Lock, Fallback per stummem Video). Der Timer rechnet mit der Uhrzeit, nicht mit Ticks.
- **Polar H10:** Verbindung per Web Bluetooth (`services: ['heart_rate']`), korrektes Parsen des Heart-Rate-Measurement
  (8/16 Bit, Hautkontakt, RR), Werte außerhalb 30–250 werden verworfen. Automatischer Reconnect mit Backoff
  (1 s → 30 s, 20 Versuche), Statusanzeige inkl. „kein Signal“ und Akkustand.
- **Adaptiv:** Pro Intervall Ø-HF, Max-HF und Sekunden in/über/unter der Zone. Vorschlag „HFmax auf X anheben“, wenn
  - in ≥ 3 von 4 Intervallen mehr als die Hälfte der Zeit über 95 % lag, **oder**
  - diese und die vorherige Einheit insgesamt mehrheitlich über 95 % lagen, **oder**
  - eine gemessene HF über HFmax lag.

  X ist dann der gemessene Spitzenwert (Regel 3) bzw. der Wert, bei dem die Ø-Intervall-HF bei 90 % läge –
  höchstens +5 bpm pro Schritt (Regel 1/2). **Nichts wird automatisch geändert**: Übernehmen nur per Button.
  Zusätzlich wird die **Erholungs-HF** gemessen (Abfall in 60 s nach Intervall 4, mit 3-s-Mittelwerten).
- **Woche & Quote:** 2 + 2 Slots pro Woche. Die Quote (4×4 und Kieser getrennt) kommt **aus deinem Google Sheet**
  (Spalten „Quote kum.“ der laufenden Kalenderwoche); rote Warnung im Kopf, wenn eine Quote unter 80 % liegt.
  Ohne Sheet-URL zeigt die App keine Quote. Hinweis, wenn zwischen gleichen App-Einheiten kein Ruhetag lag.
- **Verlauf & Trends:** Liste nach Kalenderwochen mit Intervall-Details; Diagramme (Inline-SVG, mit Tooltip) für Einheiten
  pro Woche, Ø-HF je Intervall, Max-HF und Erholungs-HF.
- **Kieser:** Abhaken mit Datum (auch nachträglich) und optionaler Notiz.
- **Daten:** lokal im Browser (`localStorage`), JSON-Export/-Import, „Daten löschen“ mit Bestätigung in zwei Schritten.
  Daten der alten Single-File-Version werden beim ersten Start automatisch übernommen.
- **Sheet-Tab (optional):** Tabelle der letzten Wochen laut Sheet (erledigt/Soll und Quote je Typ).

### Woher die Quote kommt

Quelle der Quote ist ausschließlich das Google Sheet. Die App rechnet sie nicht selbst: Sie nimmt die Zeile der
laufenden ISO-Kalenderwoche (Spalte „Woche ab“ = Montag) und daraus „4×4 Quote kum.“ bzw. „Kieser Quote kum.“.
Die in der App erfassten Einheiten erscheinen im Verlauf und in den HF-Diagrammen, fließen aber **nicht** in die
Quote ein.

„Quote kum.“ rechnet kumuliert ab der ersten Woche mit Soll > 0 bis einschließlich der laufenden Woche, deren Soll
schon voll zählt (Beispiel KW 51: 2 von 6 = 33 %). Die Karte im Kopf nennt diesen Zeitraum (z. B. „KW 49–51“) und den
Stand des Sheets.

Die Kreise „diese Woche“ und der Hinweis „Noch …× diese Woche“ zählen dagegen die **App-Einträge** der laufenden
KW (Mo–So), genau wie der Verlauf. Zählt das Sheet für diese Woche etwas anderes (z. B. weil eine Einheit noch nicht
über TickTick eingetragen wurde), zeigt die Karte das als Hinweis an.

## GitHub Pages aktivieren

1. Repository auf GitHub öffnen → **Settings → Pages**.
2. Unter **Build and deployment**: Source **Deploy from a branch**, Branch **main**, Ordner **/ (root)** → **Save**.
3. Nach ca. 1 Minute ist die App unter `https://<benutzername>.github.io/trainings-app/` erreichbar.

Alle Pfade sind relativ; die App funktioniert daher auch unter einem anderen Pfad.

## Installation auf dem Handy

- **Android (Chrome):** Seite öffnen → Menü ⋮ → **App installieren** / „Zum Startbildschirm hinzufügen“
  (oder in der App unter *Setup → Zum Startbildschirm hinzufügen*).
- **iPhone/iPad (Safari):** Teilen-Symbol → **Zum Home-Bildschirm**. Hinweis: Safari unterstützt **kein Web Bluetooth**.
  Für den Brustgurt auf iOS einen Browser mit Web-Bluetooth-Unterstützung wie *Bluefy* verwenden; Timer und Log
  funktionieren auch ohne Gurt.
- **Desktop:** Chrome oder Edge, Installations-Symbol in der Adressleiste.

## Bluetooth-Hinweise (Polar H10)

- **Polar Beat / Polar Flow vorher beenden** (auch im Hintergrund) und andere Apps trennen: Der H10 erlaubt nur **eine**
  Bluetooth-Verbindung gleichzeitig. Sonst taucht er im Auswahldialog nicht auf oder liefert keine Werte.
- Elektroden des Gurts **anfeuchten**; ohne Hautkontakt meldet die App „Kein Signal“.
- Web Bluetooth braucht **HTTPS** (GitHub Pages) oder `localhost` und eine Nutzeraktion (Button „Verbinden“).
- Android: Bluetooth und ggf. Standort müssen eingeschaltet sein; Chrome braucht die Berechtigung „Geräte in der Nähe“.
- Bricht die Verbindung ab, verbindet die App automatisch neu. Nach dem Neuladen der Seite einmal neu verbinden
  (Browser-Sicherheitsregel).

## Entwicklung

```bash
npm test          # Unit-Tests (node, ohne Framework): Parsing, Adaptiv-Logik, Timer, Quote, Speicher, CSV
npm run icons     # Icons neu erzeugen (tools/make-icons.mjs)
npm run serve     # lokaler Server auf http://localhost:8080
```

Es gibt keine Abhängigkeiten; `package.json` dient nur für die Skripte und `"type": "module"`.

### Aufbau

| Datei | Aufgabe |
|---|---|
| `index.html` | Grundgerüst, Tab-Leiste |
| `css/app.css` | Design-Tokens (Dark/Light), Komponenten |
| `js/app.js` | Einstieg: Zustand, Aktionen, Service-Worker-Registrierung |
| `js/ui.js` | Darstellung aller Bereiche, Live-Update der HF-Anzeige |
| `js/ble.js` | Web Bluetooth, HF-Parsing, Reconnect |
| `js/session.js` | Protokoll, Timer, Zusammenfassung einer Einheit |
| `js/adaptive.js` | Intervall-Statistik, Erholungs-HF, HFmax-Vorschlag |
| `js/plan.js` | Kalenderwochen, Quote, Ruhetag-Regel |
| `js/store.js` | Speicher, Migration, Export/Import |
| `js/charts.js` | Inline-SVG-Diagramme mit Tooltip |
| `js/feedback.js` | Ton, Vibration, Wake Lock |
| `js/dashboard.js` | Google Sheet laden (mit Cache), URL prüfen, Quote der laufenden Woche lesen |
| `js/sheetsync.js` | Gespeicherte Einheiten über das Apps Script ins Sheet eintragen (mit Nachreichen) |
| `tools/apps-script.gs` | Apps Script fürs Sheet: Wochenzeile abhaken, Messwerte ins Blatt „Einheiten“ |
| `sw.js` | Service Worker (Offline-Cache) |

**Neue Version ausliefern:** Bei Änderungen an App-Dateien `VERSION` in `sw.js` erhöhen. Die App zeigt dann
„Neue Version verfügbar“; das Update wird erst nach Antippen aktiv (nie mitten im Training).

### Google Sheet anbinden (Quelle der Quote)

**Erwarteter Aufbau** (eine Zeile pro Kalenderwoche, Kopfzeile in Zeile 1):

`KW | Woche ab | 4×4 #1 | 4×4 #2 | Kieser #1 | Kieser #2 | 4×4 erledigt | 4×4 Soll | 4×4 Quote kum. | Kieser erledigt | Kieser Soll | Kieser Quote kum.`

- „Woche ab“ als Datum `TT.MM.JJJJ` (Montag der Woche).
- Quoten als Anteil (`0,5`) oder Prozent (`50%`); deutsches Zahlenformat mit Komma wird verstanden.
  Fehlerwerte wie `#DIV/0!` gelten als „keine Quote“.
- In den Slot-Spalten (`#1`, `#2`) z. B. `So. 13.12.` oder `x`.

**Schritt 1 – Sheet lesbar machen** (eine der beiden Varianten):

- **(b) gviz-Link, empfohlen:** In Google Sheets **Teilen → Allgemeiner Zugriff → „Jeder, der über den Link verfügt“ →
  Betrachter**. Dann die URL so zusammensetzen (`<ID>` = der Teil zwischen `/d/` und `/edit` in der Adresszeile,
  `sheet=` = Name des Tabellenblatts):
  `https://docs.google.com/spreadsheets/d/<ID>/gviz/tq?tqx=out:csv&sheet=Tabellenblatt1`
- **(a) Im Web veröffentlichen:** **Datei → Freigeben → Im Web veröffentlichen** → Tabellenblatt wählen → Format
  **Kommagetrennte Werte (.csv)** → **Veröffentlichen** → Link kopieren (endet auf `output=csv`).

**Schritt 2 – in der App eintragen:** *Setup → Google Sheet (Quote) → Sheet-URL* einfügen. Die App prüft das Format,
lädt sofort und zeigt „✓ … Wochen gelesen · Stand: …“. Optional *Sheet-Tab anzeigen* einschalten.

**Wann geladen wird:** beim Start, beim Zurückkehren in die App (höchstens alle 2 Minuten, nie während einer Einheit)
und per „Jetzt neu laden“. Schlägt das Laden fehl (offline, CORS, Freigabe entfernt), zeigt die App eine verständliche
Meldung und nutzt den zuletzt erfolgreich geladenen Stand mit Zeitstempel („Stand: …“).

**Datenschutz:** Die URL steht nicht im Code und nicht im Repository; sie wird nur im Browser gespeichert und auch
nicht in den JSON-Export geschrieben. Beide Varianten bedeuten aber: **Wer den Link kennt, kann das Sheet lesen.**

### Einheiten ins Sheet eintragen (Apps Script)

Damit eine in der App gespeicherte Einheit ohne Umweg über TickTick im Sheet landet, bekommt das Sheet ein kleines
Apps Script (`tools/apps-script.gs`). Die App ruft es nach jedem Speichern auf.

1. Im Sheet **Erweiterungen → Apps Script**, den Inhalt von `tools/apps-script.gs` einfügen, speichern.
2. **Projekteinstellungen → Script-Properties → Property hinzufügen:** Name `TOKEN`, Wert ein langes Zufallswort.
3. **Bereitstellen → Neue Bereitstellung → Web-App**, *Ausführen als: Ich*, *Zugriff: Jeder* → Zugriff erlauben.
4. In der App unter *Setup → Ins Sheet eintragen* die Web-App-URL (endet auf `/exec`) und den Schlüssel eintragen.
   Die App schickt dann sofort alle Einheiten, die noch nicht im Sheet sind.

Was dabei passiert:
- **Wochenzeile:** Zählende Einheiten (Kieser, vollständiges 4×4) kommen als Datum in die erste freie Spalte
  „4×4 #1/#2“ bzw. „Kieser #1/#2“. Damit rechnen „erledigt“ und „Quote kum.“ sofort richtig. Steht der Tag schon da,
  passiert nichts; ist die Woche voll, auch nicht.
- **Tabellenblatt „Einheiten“:** jede Einheit als Zeile mit Dauer, HFmax, Ø-/Max-HF, je Intervall Ø-HF, Max-HF,
  % in der Zone und % darüber, Erholung nach 60 s und Notiz. Grundlage für die Wochenauswertung.
- Offline gespeicherte Einheiten werden beim nächsten Öffnen nachgereicht. Im Verlauf steht „nicht im Sheet“, wenn
  es nicht geklappt hat. In der App gelöschte Einheiten bleiben im Sheet stehen.

**Sicherheit:** Die Web-App ist öffentlich erreichbar, schreibt aber nur mit dem richtigen Schlüssel und nur in die zwei
beschriebenen Stellen. URL und Schlüssel stehen nur im Browser, nicht im Code und nicht im JSON-Export.

## Datenschutz

Alle in der App erfassten Trainingsdaten bleiben im Browser des Geräts. Einzige Verbindung nach außen ist – falls
eingetragen – das Lesen des Google Sheets und das Eintragen der Einheiten über dein Apps Script. Es gibt keinen Server, kein Tracking, und die Schriften sind
selbst gehostet (keine Verbindung zu Google Fonts). Regelmäßig per JSON exportieren, denn beim Löschen der Browserdaten
gehen auch die Trainingsdaten verloren.

## Lizenzen

Schriften: [Sora](https://github.com/sora-xor/sora-font) und [IBM Plex Mono](https://github.com/IBM/plex),
beide unter der SIL Open Font License 1.1 (siehe `fonts/LICENSE.md`).
