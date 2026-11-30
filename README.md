# Indoor-Bike-PWA (Hammer Speed Race X + Garmin Fenix 7)

PWA ohne Framework und ohne Build-Schritt. Sie verbindet sich per Web Bluetooth mit einem FTMS-Indoor-Bike und einem Pulsmesser.

**Stand: Meilenstein 3, Fahrseite (`index.html`) mit Pulsregelung. Die Test- und Diagnoseseite liegt unter `diagnose.html`.**

## Fahrseite

Beim Start erscheint ein Infobildschirm («Quick-Start» am Bike wählen, Bike und Pulsuhr verbinden). Die Schaltfläche «zu den Verbindungen» schaltet in den Vollbildmodus und zeigt die Fahrseite. Auf dem Startbildschirm installiert, startet die App über das Manifest (`"display": "fullscreen"`) direkt ohne Browserleisten.

Aufbau von oben nach unten: Verbindungsknöpfe, Widerstand (− / +, Schieberegler), Pulsregelung (Bereich links, Status rechts) und acht Wertekacheln in zwei Spalten (Trittfrequenz, Herzfrequenz / Timer, Distanz / Speed, Leistung / Kalorien, Uhrzeit). Die Kacheln zeigen oben links die Bezeichnung und oben rechts die Einheit, darunter den Wert. Er passt sich der Kachelgrösse an.

Bedienung der Kacheln (die gewählte Anzeige bleibt auf dem Gerät gespeichert):

| Kachel | Bedienung | Anzeige |
|---|---|---|
| Trittfrequenz, Herzfrequenz, Speed, Leistung | Kachel antippen | aktueller Wert → Durchschnitt (kleines «Ø» vor dem Wert) → Maximum (kleines «MAX» vor dem Wert) → aktueller Wert |
| Kalorien | Kachel antippen | kcal ↔ kJ (× 4.184); oben rechts steht die aktive Einheit |
| Timer | Pause / Play und ↺ links, Sanduhr oben rechts | Zeit anhalten / weiterlaufen lassen, zurücksetzen; die Sanduhr öffnet die Countdown-Einstellung |

- **Countdown:** Beim Start zeigt die Kachel immer den Timer (aufwärts). Die Sanduhr öffnet unten eine Einstellung: − / + ändern die Dauer minutengenau (1–180 min, gedrückt halten zählt schnell), «Countdown starten» startet ihn mit voller Dauer, «Countdown beenden» schaltet zurück auf den Timer. Die zuletzt gewählte Dauer wird gespeichert. Der Countdown nutzt dieselbe Pause und denselben Reset wie der Timer (↺ setzt ihn auf die volle Dauer). Bei 0:00 vibriert das Handy einmal (wo unterstützt, also nicht auf dem iPhone), danach zählt die Überzeit grün aufwärts («+0:12»). Zeit und Durchschnitte bleiben beim Starten erhalten.
- Die **Durchschnitte und Maxima** gelten für den Zeitraum des Timers. Sie werden einmal pro Sekunde erfasst, ruhen während der Pause und starten mit ↺ neu. Trittfrequenz, Speed und Leistung zählen nur beim Treten, der Puls immer, solange das Bike Daten sendet.
- Die **Zeit** ist die Zeit des Bikes abzüglich Pausen und Reset. Distanz und Kalorien kommen unverändert vom Bike und werden mit ↺ nicht zurückgesetzt.
- Die **Uhrzeit** ist die Systemzeit des Mobilgeräts.

- **− / +:** Tippen ändert eine Stufe. Gedrückt halten wiederholt nach 0.45 s etwa 8 Stufen pro Sekunde (gleicher Rhythmus wie − / + beim Countdown). Gesendet wird jeweils nur die neueste Stufe.
- **Schieberegler:** Während des Ziehens zeigt der Titel «→ X». Gesendet wird beim Loslassen.
- **Grüner Haken** oben rechts in der Widerstandskachel: Das Bike folgt der App. Das gilt, sobald es eine gesendete Stufe gemeldet hat oder sobald die Steuerung erteilt ist und der Trainingsstatus nicht «Leerlauf» ist. Meldet das Bike «Leerlauf», steht dort «am Bike Quick-Start drücken». Bleibt eine gesendete Stufe 5 s lang aus, steht dort «Bike folgt nicht». Mit − / + (oder den Pfeiltasten) wird der Widerstand um eine Stufe verstellt.

- **Zeit, Distanz, Trittfrequenz, Leistung und Widerstand** stammen aus Indoor Bike Data (0x2AD2). Kommt 3 s lang kein Paket, werden die Werte grau angezeigt, und Trittfrequenz und Leistung fallen auf 0.
- **Herzfrequenz** kommt vom Pulsmesser (Fenix). Ist er nicht verbunden, wird der Wert vom Bike verwendet. Ohne Handsensor meldet das Bike aber 0, dann erscheint «–».
- **Widerstand:** Gross angezeigt wird die Stufe, die das Bike meldet. Der erste Tipp geht von dieser Stufe aus, nicht vom unteren Ende des Bereichs. Weicht die Meldung vom Ziel ab, erscheint «Ziel X» in Orange.
- Das Format des Widerstandsbefehls wird auf der Diagnoseseite gewählt und im Browser gespeichert (`localStorage`). Die Fahrseite übernimmt es. Standard ist SINT16 × 10.
- Die Schaltfläche + ist bei der höchsten Stufe gesperrt, die das gewählte Format übertragen kann. Lehnt das Bike einen Befehl ab, gilt wieder die vom Bike gemeldete Stufe.

## Bike für die nächste Person freigeben

Das Bike akzeptiert nur eine Verbindung. Ein Handy, das nach dem Training mit offener Seite am Lenker liegt, würde es blockieren, denn der Wake Lock hält den Bildschirm an. Deshalb:

| Auslöser | Verhalten |
|---|---|
| «Beenden» (oben rechts, nach Rückfrage) | Training sofort beenden |
| 3 min keine Trittfrequenz, Seite sichtbar | Hinweis unten mit Countdown; «Weiterfahren» oder Treten bricht ab; nach 1 weiteren Minute beenden |
| 3 min keine Trittfrequenz, App im Hintergrund oder Bildschirm gesperrt | sofort beenden (niemand sieht den Hinweis) |
| Seite geschlossen oder verlassen | Bike und Pulsuhr aktiv trennen |

Beenden heisst: Pulsregelung aus, Widerstand auf die tiefste Stufe, beide Geräte trennen (ohne automatisches Neuverbinden), Wake Lock freigeben, Werte löschen. Danach erscheint der Startbildschirm mit einem Hinweis, dass das Bike frei ist. Der Link «Diagnose» steht jetzt dort.

## Pulsregelung

Im Auswahlfeld «Pulsregelung» wird ein Bereich gewählt: 100–110, 110–120, 120–130, 130–140, 140–150, 150–160 oder 160–170. Läuft die Regelung, zeigt das Feld den gewählten Bereich. Der erste Eintrag heisst «START». Läuft die Regelung, heisst er beim Öffnen der Auswahl «STOP» und schaltet sie aus. Die App passt den Widerstand dann so an, dass der Puls in diesem Bereich bleibt. Die Logik steckt in `js/hr-control.js`.

| Regel | Wert |
|---|---|
| Start (von «Aus») | Stufe 5 (etwa 100 W), erste Anpassung nach 90 s |
| Bereich wechseln während der Regelung | Stufe bleibt, nächste Prüfung frühestens nach 40 s |
| Puls (Ø 15 s) unter dem Bereich, steigt nicht schon | +1 Stufe, danach 60 s warten |
| Puls über dem Bereich, sinkt nicht schon | −1 Stufe, danach 40 s warten |
| Puls mehr als 10 über dem Bereich | sofort −2 Stufen, auch während der Startphase |
| «steigt» / «sinkt» | Trend über 20 s von mehr als ±3 bpm/min |
| Von Hand − / + | die App wartet 60 s, bevor sie wieder eingreift |
| Kein Puls oder Trittfrequenz 0 seit 5 s | Pause, keine Änderung |
| Grenzen | Stufe 1 bis 20 |

Während die Regelung läuft, wird der Puls in der Kachel «Herzfrequenz» eingefärbt: Grün im Bereich, Blau darunter, Orange darüber.

## Messwerte Speed Race X (Test vom 28.11.2026)

- Fitness Machine Feature `0x00005686` / `0x00000004`: Trittfrequenz, Distanz, Widerstand, Energie, Herzfrequenz, Zeit und Leistung. Als Zielwert lässt sich nur der Widerstand setzen. Zielleistung (ERG) und Simulation werden nicht unterstützt.
- Widerstandsbereich (0x2AD6): roh 10–320, Schritt 10, also Stufe 1–32 in Einerschritten.
- Indoor Bike Data mit Flags `0x0B74`: Geschwindigkeit, Trittfrequenz, Distanz, Widerstand, Leistung, Energie, Herzfrequenz (0 ohne Sensor) und verstrichene Zeit.
- Die gemeldete Widerstandsstufe ist ein ganzzahliger Wert (8 = Stufe 8), nicht × 10.
- *Set Target Resistance Level* funktioniert als UINT8 × 10 (Stufe 1–25) und als SINT16 × 10 (alle Stufen, z. B. `04 04 01` für Stufe 26). Der Widerstand bleibt danach stehen.
- Leistung pro Stufe (Test vom 29.11.2026): Stufe 1–6 etwa 10–15 W mehr pro Stufe, Stufe 7–10 etwa 15–20 W; die Zunahme wirkt proportional. Stufe 5 entspricht etwa 100 W.
- Der Puls der Fenix 7 kommt zuverlässig an.
- Steuerung: Im Trainingsstatus «Leerlauf» (0x01) bestätigt das Bike den Widerstandsbefehl, setzt ihn aber nicht um. Nach «Quick-Start» am Bike (Trainingsstatus 0x0D, «Manueller Modus») folgt es. Beobachtet an zwei Tests, noch nicht systematisch geprüft.

## Starten

```sh
npx serve .
```

Danach `http://localhost:3000` in Chrome oder Edge öffnen. Die Seite läuft nur in einem sicheren Kontext, also über `localhost` oder später über HTTPS (z. B. GitHub Pages). Safari und Firefox unterstützen Web Bluetooth nicht; auf iPhone und iPad gilt das für alle Browser.

Für das Android-Tablet die Seite über HTTPS hosten, denn `localhost` gilt nur auf dem eigenen Gerät. Eine Alternative ist Port-Weiterleitung über `chrome://inspect` → *Port forwarding*.

## Vorbereitung

- **Bike:** Zwift, Kinomap und die Hammer-App schliessen, auch auf anderen Geräten. Das Bike akzeptiert nur eine Verbindung.
- **Fenix 7:** «Herzfrequenz übertragen» starten.
- Nach dem Neuladen der Seite müssen beide Geräte erneut ausgewählt werden. Dauerhafte Berechtigungen sind in Chrome noch hinter einem Flag.

## Diagnose-Ablauf

1. «Bike verbinden» tippen. Die Seite liest zuerst die Features (0x2ACC) und die Bereiche (0x2AD4–0x2AD8). Dann aktiviert sie die Control-Point-Indications, abonniert Status und Daten und sendet *Request Control*.
2. Den Widerstand mit Regler oder −/+ setzen. Format (UINT8/SINT16) und Skalierung (× 10 / Rohwert) umschalten, bis das Bike mit «Erfolg» antwortet und der gemeldete Widerstand dem Sollwert folgt.
3. Im Diagramm zeigt sich, ob der Widerstand nach dem Setzen wieder abfällt. Solche Änderungen ohne Befehl erscheinen im Log als Warnung «Widerstand ohne Befehl geändert».
4. «Als JSON exportieren» speichert das Log mit allen Paketen, den Features, den Bereichen und den Einstellungen.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html`, `css/ride.css`, `js/ui/ride.js` | Fahrseite |
| `diagnose.html`, `css/diagnostics.css` | Diagnoseseite |
| `js/ui/diagnostics.js` | Verdrahtung der Diagnoseseite (keine BLE-Logik) |
| `js/settings.js` | Gemeinsame Einstellungen (Format des Widerstandsbefehls) |
| `js/hr-control.js` | Pulsregelung (reine Logik, ohne DOM und Bluetooth) |
| `js/ui/resistance-chart.js` | Verlauf: Sollwert und gemeldeter Widerstand |
| `js/ble/ble-device.js` | Basisklasse: Auswahl, Verbinden, Neuverbinden, Notifications |
| `js/ble/ftms.js` | Bike: Setup, Control-Point-Befehle, Erkennung von Widerstands-Drift |
| `js/ble/ftms-parse.js` | Reine Parser für alle FTMS-Charakteristiken |
| `js/ble/heart-rate.js` | Pulsmesser und Parser für 0x2A37 |
| `js/ble/gatt-queue.js` | Serialisiert alle GATT-Operationen |
| `js/ble/reconnect.js` | Automatisches Neuverbinden mit Backoff (1, 2, 4, 8, 15, 30 s) |
| `js/ble/byte-reader.js`, `js/ble/uuids.js` | Byte-Helfer, UUIDs und Opcodes |
| `js/log.js` | Log mit Zeitstempel und JSON-Export |
| `js/wake-lock.js`, `js/support.js`, `js/format.js` | Wake Lock, Feature-Erkennung, Formatierung (de-CH) |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA |

## Skalierungen (FTMS v1.0)

Alle Mehrbyte-Werte sind Little Endian.

### Indoor Bike Data (0x2AD2)

Die Flags sind UINT16, danach folgen die vorhandenen Felder in dieser Reihenfolge:

| Bit | Feld | Typ | Faktor | Einheit |
|---|---|---|---|---|
| 0 | Momentangeschwindigkeit, **invertiert: bei 0 vorhanden** | UINT16 | 0.01 | km/h |
| 1 | Ø Geschwindigkeit | UINT16 | 0.01 | km/h |
| 2 | Trittfrequenz | UINT16 | 0.5 | 1/min |
| 3 | Ø Trittfrequenz | UINT16 | 0.5 | 1/min |
| 4 | Distanz | UINT24 | 1 | m |
| 5 | Widerstandsstufe | SINT16 | 1 | – |
| 6 | Leistung (beim Speed Race X geschätzt) | SINT16 | 1 | W |
| 7 | Ø Leistung | SINT16 | 1 | W |
| 8 | Energie total / pro Stunde / pro Minute | UINT16 / UINT16 / UINT8 | 1 | kcal |
| 9 | Herzfrequenz | UINT8 | 1 | bpm |
| 10 | MET | UINT8 | 0.1 | – |
| 11 | Verstrichene Zeit | UINT16 | 1 | s |
| 12 | Verbleibende Zeit | UINT16 | 1 | s |

### Weitere Charakteristiken

| Charakteristik | Format |
|---|---|
| Supported Resistance Level Range (0x2AD6) | SINT16 Min., SINT16 Max., UINT16 Schritt, je × 0.1 |
| Set Target Resistance Level (0x04) | laut FTMS 1.0 UINT8 × 0.1, damit maximal 25.5. Viele Geräte weichen ab, deshalb ist das Format auf der Testseite umschaltbar. |
| Set Target Power (0x05) | SINT16, W |
| Indoor Bike Simulation (0x11) | SINT16 Wind × 0.001 m/s, SINT16 Steigung × 0.01 %, UINT8 Crr × 0.0001, UINT8 Cw × 0.01 kg/m |
| Control-Point-Antwort | `80 <Opcode> <Result>`. Result: 01 Erfolg, 02 nicht unterstützt, 03 ungültiger Parameter, 04 fehlgeschlagen, 05 nicht erlaubt |

### Heart Rate Measurement (0x2A37)

Die Flags sind UINT8:

| Bit | Bedeutung |
|---|---|
| 0 | Format: 0 = UINT8, 1 = UINT16 |
| 1–2 | Sensorkontakt |
| 3 | Energie vorhanden: UINT16, kJ |
| 4 | RR-Intervalle vorhanden: je UINT16, 1/1024 s |

## Service Worker

Der Service Worker arbeitet nach dem Prinzip «Netzwerk zuerst». Änderungen sind deshalb beim nächsten Neuladen sichtbar, und offline wird die zuletzt geladene Version verwendet. Kommen neue Dateien dazu, müssen sie in die Liste `APP_SHELL` in `sw.js` aufgenommen werden; danach `CACHE_NAME` erhöhen.
