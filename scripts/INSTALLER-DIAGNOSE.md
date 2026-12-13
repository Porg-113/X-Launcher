# Installer startet auf einem anderen Windows-PC nicht

Die Meldung erscheint laut Fehlerbeschreibung schon beim Anklicken der Installer-EXE.
Die Ursache auf diesem PC ist noch nicht nachgewiesen. Erfolgreiche lokale Tests
belegen nicht, dass Windows auf einem anderen Rechner dieselbe Datei zulässt.

## Diagnose auf dem betroffenen PC

`diagnose-windows-installer.ps1` auf den betroffenen PC kopieren. Nach einem
fehlgeschlagenen Start eine normale PowerShell im Ordner des Skripts öffnen und
ausführen; den Installerpfad an die tatsächlich angeklickte Datei anpassen:

```powershell
powershell -NoProfile -NonInteractive -File .\diagnose-windows-installer.ps1 -Installer "C:\Pfad\X-1.5.3.exe" -OutputFile "$env:USERPROFILE\Desktop\installer-diagnose.json"
```

Falls der Desktop umgeleitet ist, stattdessen einen vorhandenen, beschreibbaren
Ausgabeordner angeben. Der Bericht wird auch in der Konsole ausgegeben.
Falls eine Richtlinie das Skript untersagt, die Richtlinienmeldung festhalten.
Keine Richtlinie deaktivieren und das Skript nicht als Administrator starten.

Der Bericht enthält Dateipfad, SHA-256, Lesefehler, Dateirechte, Signaturstatus,
die ZoneId, den lokalen Smart-App-Control-Status, registrierte Virenschutzprodukte
und passende Ereignisse aus CodeIntegrity, AppLocker und Defender (maximal 1000
Ereignisse pro Protokoll innerhalb der letzten 14 Tage). Er verändert weder die
EXE noch Berechtigungen, Quarantäne, Herkunftsmarkierung oder Windows-Schutzregeln.
Download-URLs und deren temporäre Zugangsdaten werden nicht ausgegeben.
Der Bericht enthält lokale Benutzer-/Dateipfade; vor öffentlicher Weitergabe prüfen.

Ein fehlender Ereigniseintrag beweist nicht, dass keine Sperre vorliegt. Insbesondere
Virenschutzsoftware anderer Hersteller kann eigene Protokolle verwenden.
`NotSigned` oder `ZoneId=3` allein beweisen ebenfalls keine konkrete Blockierung.

## Lokaler Prüfstand am 16. November 2026

Geprüfte Datei: `dist/X-1.5.3.exe`, 121507769 Bytes.
SHA-256: `C464E023DCA1FD00ECFCB7794ADD05269C33083DC4C1299F4722880CF9F3A011`.

- Token ohne erhöhte Administratorrechte (mittlere Integritätsstufe).
- Installer-Dialog geöffnet: `Installation von X Launcher`.
- Installation über `/S` beendet: Exitcode 0. Dies war eine erneute Installation
  im vorhandenen Benutzerkonto, kein Test auf einem frischen fremden PC.
- Installationspfad: `%LOCALAPPDATA%\Programs\X Launcher App`.
- Alle 302 Programmdateien stimmen per SHA-256 mit `dist/win-unpacked` überein,
  einschließlich beider EXE-Dateien, Electron-Ressourcen und entpackter Dateien.
- Desktop-Verknüpfung zeigt auf `X Launcher.exe`, Arbeitsverzeichnis ist der
  Installationsordner, Argumente sind leer.
- Desktop-Verknüpfung und direkte Launcher-EXE öffnen ein sichtbares Fenster.
- Start aus `%TEMP%` funktioniert; Electron startet mit dem Preflight-Argument
  und findet `resources/app.asar` sowie seinen Renderer.
- Über den echten Knopf `Launch Minecraft` in der installierten Oberfläche
  gestartet: Java-Prozess und sichtbares Fenster `Minecraft* 26.3` nachgewiesen.
  Zum Auslesen der Oberfläche wurde `--force-renderer-accessibility` verwendet.
- Testfenster anschließend geschlossen.
- 27 vorhandene Tests zu Windows-Verteilung, Prelaunch, Launcher-Verhalten und
  Minecraft-Fehlerbehandlung bestanden. Das ersetzt keine Prüfung jeder Funktion.
- Diagnoseskript mit vorhandenem und fehlendem Installer erfolgreich ausgeführt.

Es wurden keine Launcher-, Installer- oder Auto-Update-Konfigurationen geändert.
Eine Reparatur der fremden Windows-Sperre ist noch nicht erfolgt.

## Einordnung der Signatur

Dieser Build ist unsigniert. Auf dem geprüften PC ist Smart App Control aus
(`VerifiedAndReputablePolicyState=0`). Auf einem anderen PC können andere
Vertrauensrichtlinien gelten. Microsoft dokumentiert, dass Smart App Control
unbekannte unsignierte Anwendungen blockieren kann:
https://learn.microsoft.com/windows/apps/develop/smart-app-control/overview

Erst die Diagnose des betroffenen PCs entscheidet, ob vertrauenswürdige
Codesignierung, eine beschädigte Download-Datei, ein nicht verfügbarer Pfad,
Dateirechte oder eine konkrete Schutzsoftware-Regel zu bearbeiten ist.
