# Launcher-Performance-Optimierungen

## Sofortiger Programmstart

- Ein Splash ist bereits im HTML sichtbar, bevor Renderer- oder Login-Status abgefragt werden; der Login-Bildschirm kann dadurch nicht kurz aufblitzen.
- Die gespeicherte Akzentfarbe wird vom Hauptprozess vor dem ersten Paint an Preload/HTML übergeben.
- Theme und Auth-Konfiguration laden parallel. Ein gemeinsamer Recovery-Pfad schließt unterbrochene Mod-Operationen und vorgemerkte Mod-Installationen ab.
- Profil, Versionen, Mods, Modrinth-Ergebnisse, Accounts, Einstellungen, Serverdaten, Datapacks und zugehörige Icons werden vor Ende des Start-Splashes parallel vorgewärmt.
- Der Splash hat eine harte Grenze von 9 Sekunden; Modrinth-Seiten-Prefetch und wiederholte Mod-Synchronisationen werden im Startup-Pfad vermieden.

Technischer Grund: Der initial sichtbare Bereich ist sofort stabil; Tabs verwenden die bereits abgeschlossenen Lader und ihre vorhandenen Caches.

## Startup-Warmup

- `ensureSectionDataLoaded()` bleibt der gemeinsame Datenpfad; bereits vorbereitete Tabs starten keine zweite Abfrage.
- Mods, Resource Packs und Shader stammen aus derselben installierten Inhaltsliste; Mod- und Skin-Icons werden vor Ende des Splashes geladen.
- Externe Modrinth-Suchergebnisse werden einmal geladen; zusätzliche Seiten werden erst nach dem Startup-Warmup vorab abgerufen.

Technischer Grund: Die nötige Arbeit läuft gebündelt und parallel, statt beim ersten Tabwechsel erneut Listen, Icons oder Profile aufzubauen.

## Minecraft-Start und Fortschritt

- Der Play-Button wird unmittelbar beim Klick atomar gesperrt; das Backend besitzt zusätzlich eine globale Startreservierung gegen Mehrfachstarts.
- Während des Starts zeigt der Button ohne Füllbalken ausschließlich einen weich animierten Prozentwert auf dunklem Hintergrund mit farbigem Rand.
- Fortschrittswerte stammen aus real ausgeführten Phasen: Initialisierung, Authentifizierung, Launcher-Dateien, Versionsauflösung, Mod-/Bibliotheksprüfung, Assets, Java und Minecraft-Fensteraufbau.
- Ein erzeugter Java-Prozess wird nur als `minecraft-process-created` gemeldet. `minecraft-started` und 100 % folgen erst nach einem Minecraft-Bereitschaftssignal aus den Prozesslogs.
- Die 100-%-Anzeige bleibt nach der Animation exakt eine Sekunde sichtbar; erst danach kehrt der farbige Button mit dem Text `Minecraft läuft` zurück.
- Fehlt das Bereitschaftssignal, wird nicht künstlich auf 100 % abgeschlossen.
- Der Button bleibt bis zum echten Prozessende deaktiviert und wird über `minecraft-closed` wieder freigegeben.

Technischer Grund: UI-Zustand, Prozess-Lebenszyklus und Fortschritt verwenden dieselbe Backend-Quelle und können dadurch nicht durch wiederholte Klicks oder eine reine Zeit-Animation auseinanderlaufen.
