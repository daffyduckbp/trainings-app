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
- **Woche & Quote:** 2 + 2 Slots pro Woche, kumulierte Quote je Typ seit KW 48/2026 (bis KW 46/2027) gegen 80 %.
  Rote Warnung im Kopf, wenn eine Quote darunter liegt; Hinweis, wenn zwischen gleichen Einheiten kein Ruhetag lag.
- **Verlauf & Trends:** Liste nach Kalenderwochen mit Intervall-Details; Diagramme (Inline-SVG, mit Tooltip) für Einheiten
  pro Woche, Ø-HF je Intervall, Max-HF und Erholungs-HF.
- **Kieser:** Abhaken mit Datum (auch nachträglich) und optionaler Notiz.
- **Daten:** lokal im Browser (`localStorage`), JSON-Export/-Import, „Daten löschen“ mit Bestätigung in zwei Schritten.
  Daten der alten Single-File-Version werden beim ersten Start automatisch übernommen.
- **Optionales Dashboard:** lädt eine veröffentlichte Google-Sheet-CSV (URL nur in den Einstellungen) und zeigt die Quote.

### Wie die Quote gerechnet wird

Pro Typ zählen höchstens 2 Einheiten je Woche (Mehrleistung gleicht keine andere Woche aus). Abgeschlossene Wochen
gehen mit Soll 2 ein, die laufende Woche nur mit dem, was schon erledigt ist – sonst würde die Quote jeden Montag
einbrechen. Eine abgebrochene 4×4 (weniger als 4 Intervalle) zählt nicht. „Best case Jahr“ zeigt, welcher Jahreswert
noch möglich ist, wenn ab jetzt jede Einheit klappt.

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
| `js/dashboard.js` | Google-Sheet-CSV laden und auswerten |
| `sw.js` | Service Worker (Offline-Cache) |

**Neue Version ausliefern:** Bei Änderungen an App-Dateien `VERSION` in `sw.js` erhöhen. Die App zeigt dann
„Neue Version verfügbar“; das Update wird erst nach Antippen aktiv (nie mitten im Training).

### Google-Sheet-Dashboard einrichten

1. Tabelle mit Kopfzeile, z. B. `KW | 4×4 | Kieser` (Zahlen oder Häkchen wie `x`/`✓`; mehrere Spalten pro Typ wie
   `4x4 #1`, `4x4 #2` werden addiert).
2. In Google Sheets: **Datei → Freigeben → Im Web veröffentlichen** → Tabellenblatt wählen → Format **CSV** → Link kopieren.
3. In der App: *Setup → Dashboard-Tab anzeigen* einschalten und den Link eintragen.

Der Link wird nur auf dem Gerät gespeichert, nicht im Code. Achtung: Ein veröffentlichtes Sheet ist für jeden mit dem
Link lesbar.

## Datenschutz

Alle Trainingsdaten bleiben im Browser des Geräts. Es gibt keinen Server, kein Tracking, und die Schriften sind
selbst gehostet (keine Verbindung zu Google Fonts). Regelmäßig per JSON exportieren, denn beim Löschen der Browserdaten
gehen auch die Trainingsdaten verloren.

## Lizenzen

Schriften: [Sora](https://github.com/sora-xor/sora-font) und [IBM Plex Mono](https://github.com/IBM/plex),
beide unter der SIL Open Font License 1.1 (siehe `fonts/LICENSE.md`).
