# Validierung 1.1.0 – 19. November 2026

Die aktuellen JARs verwenden standardmäßig vollständiges Rendering ohne eigenes FPS-Limit. Der Item-Bounds-Cache und die entkoppelte OpenGL-Bildausgabe gelten für 26.x. Ältere Ports behalten den optionalen Kompatibilitätspfad; daraus folgt kein neuer FPS-Gewinn für 1.14–1.21.11.

## Aktuelle Prüfungen

- Alle 48 JARs gebaut und gegen ihre tatsächlichen Minecraft-Mixin-/Reflection-Ziele geprüft. Bei 26.x zusätzlich jeweils 3.887 Scheduler-/Monitor-Assertions, exakte native Swap-Ziele und genau ein Vanilla-Bounds-Cache-Schreibzugriff. Keine fremden Spielklassen oder Testklassen in den JARs.
- Release-Nachweise sind an die SHA-256-Prüfsumme der tatsächlich geprüften JAR gebunden. Ein alter erfolgreicher Lauf kann keine später neu gebaute Datei als getestet ausweisen. Der endgültige Laufzeitstatus jeder ausgelieferten Datei steht in VERSIONS.md.
- Echte Fabric-Welttests für 26.2 sowie 26.3 mit Fabric API 0.166.2, Sodium 0.9.2, Iris 1.11.7 und Voxy 0.2.20-beta bestanden. Kein aktives Shaderpaket. Die separat erzeugte Test-Mod wird nicht ausgeliefert.
- Beide Welten enthielten 192 vollständige Item-Stacks und 32 Mobs. Cache-Treffer mussten in mehreren echten Weltintervallen auftreten. Screenshots des Renderziels wurden kontrolliert: Items, Mobs, Feuer und Texturen sichtbar; kein schwarzes oder eingefrorenes Testbild erkennbar.
- Bounds-Vergleich für Stein, Diamant, Setzling, Fackel und Schwert, geänderte Matrizen, zusätzliche Modellschichten, Animation-Markierung, GUI-Kontext und geleerten Zustand: identische Ergebnisse zum Vanilla-Berechnungspfad.

## Gemessene Werte

Windows, Java 25.0.2, tatsächlich verwendete AMD Radeon 740M, OpenGL 3.3, 144-Hz-Monitor, 640×360, feste Kamera und separate Flat-Welt. Das ist eine kleine spezialisierte Szene mit schwebenden Items/Mobs, kein Alltags-Benchmark. Beobachtung bedeutet dieselbe installierte Performance-Mod mit ausgeschalteten Optimierungen, nicht vollständig unverändertes Vanilla.

| Testszene | Renderframes/s Beobachtung → aktiv | Änderung | native Swaps/s Beobachtung → aktiv |
| --- | --- | --- | --- |
| 26.2 ohne weitere Performance-Mods | 865,8 → 871,0 | +0,6 % | 865,8 → 143,8 |
| 26.3 mit dem oben genannten Mod-Aufbau | 628,9 → 653,8 | +4,0 % | 628,9 → 143,8 |

Je Modus etwa 25 Sekunden ausgewertet. Ladephase, mindestens zwölf Sekunden Welt-Aufwärmung, die zusätzliche Funktionsmessung, fünf weitere Sekunden und partielle Übergangs-/Beenden-Intervalle wurden ausgeschlossen. Insbesondere darf das Speichern nach gestopptem Rendering nicht als langsame Vanilla-Phase mitgerechnet werden. Die fünfsekündigen Vergleichsintervalle mussten ungefähr 20 Client-Ticks/s behalten. Im Standardmodus wurden in beiden Szenen **0 vollständige Renderframes übersprungen**.

Die A/B-Phasen laufen nacheinander. Temperatur, Takt, Hintergrundlast und kurze Messdauer bleiben Unsicherheiten. Insbesondere +0,6 % ist kein belastbarer allgemeiner FPS-Gewinn. Die Zahlen belegen weder mindestens 500 FPS auf beliebiger Hardware noch einen fünf- oder zehnfachen Gameplay-Durchsatz. Die deutlich kleineren nativen Swap-Zahlen sind ebenfalls keine Messung physisch angezeigter Bilder.

| Funktionsmessung im echten Client | ohne Cache → mit Cache | Faktor | zugewiesene Bytes pro Abfrage |
| --- | --- | --- | --- |
| 26.2, statisches Boden-Item | 138,362 → 55,530 ns | 2,49× | 248 → 0 |
| 26.3 mit Mod-Aufbau | 92,485 → 31,723 ns | 2,92× | 248 → 0 |

Zwölf Stichproben je Zustand, wechselnde Reihenfolge nach Aufwärmen, jeweils 30.000 Abfragen; Median der Stichproben. Die Allokationsmessung verwendet den JVM-Thread-Allokationszähler. Ein zunächst noch 24 Byte pro Abfrage zuweisender RETURN-Callback wurde durch einen Hook am tatsächlichen Vanilla-Cache-Schreibzugriff ersetzt. Diese Funktionswerte gelten für den gemessenen Bounds-Pfad, nicht den gesamten Item-/Mob-Renderer oder die Gesamt-FPS.

Reproduzierbare Rohdaten im Arbeitsverzeichnis:

- `build/smoke-26.2-VhK6EG/game/world-comparison.json` und `world-comparison.csv`.
- `build/smoke-26.3-aQkzBf/game/world-comparison.json` und `world-comparison.csv`.
- In denselben Verzeichnissen: `scene.txt`, `item-bounds-probe.txt`, `screenshots/world.png` und vollständige Laufzeit-Logs.

## Verbleibende Grenzen

26.3 ohne die Zusatzmods zeigte in dieser Testumgebung wiederholt native Abbrüche während des Ressourcenladens, auch im Kontrolllauf ohne X-Client Performance. Ein isolierter Titelbildschirm-Lauf gelang zwischenzeitlich; der vollständige Welttest gelang mit dem genannten Mod-Aufbau. Die Ursache dieser nativen Abbrüche ist nicht behoben. Eine universelle 26.3-Stabilitätszusage wäre damit nicht gerechtfertigt.

Aktive Shaderpakete, physische Monitorwechsel, Windows-Hz-Änderungen und lange Spielsitzungen wurden in dieser Änderung nicht sichtbar durchgetestet. Der Code erhält die vorhandene GPU-Surface-Verwaltung, tatsächliche Darstellungskorrektheit ist damit aber nicht für jedes Shaderpaket bewiesen. Die älteren Ports enthalten die neuen 26.x-Optimierungen nicht. Die Mod verändert keine Audio-Updates, Mob-AI oder Spielmechanik und manipuliert keinen FPS-Zähler.

## Archiv der ursprünglichen Implementierung – 17. November 2026

**Archiv der ursprünglichen 26.2-/26.3-Implementierung.** Der aktuelle Umfang von 48 Releases ab 1.14, die unterschiedlichen Backends und die zusätzlichen Build-/Starttests sind in [VERSIONS.md](VERSIONS.md) beschrieben. Die folgenden Messwerte beziehen sich ausschließlich auf die hier genannten ursprünglichen Testläufe.

Die beiden verteilten JARs wurden mit Java 25 gegen die tatsächlich installierten Minecraft-Bibliotheken gebaut. Die Quelltexte und Build-Werkzeuge sind vollständig von bestehenden Launcher-/X-Client-Funktionen getrennt.

## Bestandene Prüfungen

- Je **3.866 Assertions** für Scheduler, 60/75/120/144/165/240/360 Hz, weitere/fractionale Frequenzen, deaktivierten Betrieb, unbekannte Hz, Zeitstempelüberlauf, Verzögerungen ohne nachgeholte Frame-Bursts, begrenzten Aufwach-Jitter, negative Monitorpositionen und Fensterüberlappung.
- Tatsächlicher Minecraft-Bytecode beider Versionen: alle Mixin-Ziele vorhanden, genau ein regulärer Frame-Aufruf, Spielticks und Mausverarbeitung davor, Ereignisabfrage weiterhin außerhalb des Renderaufrufs.
- JAR-Inhalt: keine Minecraft-/Fabric-/Mixin-/ASM-Klassen, Testklassen oder Compiler-Argumentdateien eingepackt.
- Minecraft 26.2 + Fabric Loader 0.20.1: echter Start, Grafikinitialisierung, Monitor-Erkennung, A/B-Modi, Render-/Präsentationsaufrufe und reguläres Beenden bestanden.
- Minecraft 26.3 + Fabric Loader 0.20.1: derselbe Test bestanden.
- Beide Versionen zusätzlich gemeinsam mit den unten genannten Fabric-API-/Sodium-/Iris-/Voxy-Versionen: derselbe Start-/Render-Lebenszyklustest bestanden.

Die Test-Mod ist separat und **nicht in den verteilten JARs enthalten**. Sie blendet das Testfenster aus, verwendet eine lokale Dummy-Sitzung und hebt ausschließlich im Test Minecrafts eigenes 60-FPS-Titelbildschirm-Limit auf. VSync ist in den separaten Testprofilen ausgeschaltet. Produktiv werden vorhandene FPS-/VSync-Einstellungen nicht verändert.

## Gemessener Vergleich

Windows, Java 25.0.2, NVIDIA GeForce RTX 5050 Laptop GPU, OpenGL. Der Monitor wurde in 26.2 mit 144 Hz, in 26.3 mit 144,002 Hz erkannt. Gemessen wurde ein **ausgeblendeter, künstlich entgrenzter Titelbildschirm ohne aktivierten Shaderpack und ohne geladene Welt**, jeweils etwa zehn Sekunden aggregierte Beobachtung und zehn Sekunden Monitor-Scheduling. Die kurzen Phasen sind eine Funktions-/Einsparungsmessung, kein repräsentativer Gameplay-Benchmark.

| Version / Testprofil | Renderaufrufe/s Beobachtung → aktiv | Renderthread-CPU innerhalb der Renderaufrufe, ms pro Sekunde Beobachtung → aktiv | ausgelassene Render-Versuche | Client-Ticks/s |
| --- | --- | --- | --- | --- |
| 26.2, nur neue Mod | 813,6 → 140,2 | 751,5 → 175,0 | 5.905 | jeweils ca. 20 |
| 26.3, nur neue Mod | 824,6 → 141,2 | 770,2 → 175,0 | 5.928 | jeweils ca. 20 |
| 26.2, gemeinsam mit Render-Mods | 796,0 → 141,5 | 770,3 → 176,5 | 6.111 | jeweils ca. 20 |
| 26.3, gemeinsam mit Render-Mods | 804,3 → 141,4 | 749,9 → 137,5 | 6.041 | jeweils ca. 20 |

Damit ist für diese Testlast eine deutliche Einsparung von CPU-Renderarbeit nachgewiesen. Das belegt weder eine entsprechende Verringerung der gesamten Prozesslast noch der Hardware-GPU-Auslastung und auch keine höheren unbegrenzten FPS. Die tatsächlich erreichte Rate liegt durch Scheduling-/Betriebssystem-Jitter etwas unter der Monitorfrequenz.

Ein zusätzlicher erster Lauf mit dem unveränderten 60-FPS-Menülimit blieb mit und ohne Optimierung bei etwa 59,7 Renderaufrufen/s und 20 TPS; es wurde dabei korrekterweise keine bereits unterhalb der Monitorfrequenz liegende Renderarbeit ausgelassen. Die erste Scheduler-Fassung verlor bei entgrenzter Last durch aufsummierten Aufwach-Jitter etwa zehn Prozent der Zielrate. Die verteilte Fassung behält bei kleinem Jitter die Zeitplanphase bei; die oben berichteten Wiederholungsmessungen stammen aus dieser Fassung.

## Gemeinsam gestartete Mod-Versionen

| Minecraft | Fabric API | Sodium | Iris | Voxy |
| --- | --- | --- | --- | --- |
| 26.2 | 0.161.0+26.2 | 0.9.1+mc26.2 | 1.11.4+mc26.2 | 0.2.19-beta |
| 26.3 | 0.166.2+26.3 | 0.9.2+mc26.3 | 1.11.7+mc26.3 | 0.2.20-beta |

Die Test-Fixtures wurden anhand der Modrinth-Metadaten heruntergeladen und gegen die dort angegebenen SHA-1-Werte geprüft. Ein erster Kompatibilitätstest mit aktivierter globaler Mixin-Debug-Erwartungsprüfung scheiterte an einer optionalen Iris-Injektion. Der Test wurde auf das normale Produktionsverhalten umgestellt; die eigenen verpflichtenden Injektionen bleiben durch `defaultRequire: 1` geprüft. Beide Produktionskonfigurationen bestanden anschließend. Fremdmods und Benutzerprofile wurden dafür nicht angepasst.

## Noch nicht durch diese Tests abgedeckt

- Sichtbare Welt mit Bewegung, Mobs, Wasser, Partikeln, Wetter, Inventar und Welt-/Dimensionswechseln.
- Aktivierte Shaderpacks und Voxy-LoD-Geometrie in einer geladenen Welt.
- Physischer Monitorwechsel, Hotplug und Frequenzänderung in Windows während des Spiels.
- Andere reale 60-/75-/120-/165-/240-/360-Hz-Geräte, Misch-DPI-Desktops, VRR und andere Grafik-Backends.
- Tatsächlicher Scanout, ausgelassene Bilder des Compositors und Hardware-GPU-Auslastung.
- Langzeit-/Speicherwachstumstests und allgemeine Fehlerfreiheit beliebiger weiterer Mod-Kombinationen.

Die Mod ist daher eine getestete erste Implementierung mit bestätigtem Start-/Render-Lebenszyklus, keine vollständig geprüfte Freigabe für jede Welt, jeden Shader und jeden Monitor.

## Review-Artefakte

Die Rohdaten und Zusammenfassungen liegen in [validation](validation): vier CSV-Dateien, zugehörige JSON-Auswertungen und die Testzusammenfassungen. Die SHA-256-Werte der gebauten Mod-JARs stehen in [dist/SHA256SUMS.txt](dist/SHA256SUMS.txt). Es wurde kein bestehendes Benutzerprofil mit der neuen Mod bestückt.
