# X Launcher mit Fabric-Unterstützung

Ein moderner Minecraft-Launcher mit Fabric Mod Loader, Microsoft/Xbox-Login, Profilen, Skins und Modrinth-Integration.

`npm start` startet die Electron-Version. `npm run start:native` baut und startet
die Tauri-Version mit WebView2 und benötigt dazu Rust. Rust verarbeitet unter
anderem Archive, Caches und Modrinth-Anfragen. Konto-, Spielstart- und
Hosting-Funktionen laufen in einem separaten Node-Prozess.

## Features

Dateiladen: Rust liest Mod-Metadaten und Icons gezielt aus JAR-Dateien. Validierte Datei-Caches, wiederverwendete Skin-/Cape-Vorschauen und ein Renderer-Bundle reduzieren wiederholte Lesezugriffe. Build, Messwerte und Rückfallpfade stehen in [native/file-loader/README.md](native/file-loader/README.md).

**Minecraft**
- Microsoft/Xbox-Weblogin
- Offline-Modus
- Direkter Spielstart
- Fabric-Versionen verwalten

**Mods**
- Modrinth-Suche
- Mods, Shader und Ressourcenpakete herunterladen
- Automatische Synchronisierung verwalteter Mods
- Größen-Tracking
- Ein-Klick-Installation und Entfernung

**Profile und Skins**
- Eigene Profile mit separaten Mods-Ordnern
- Profile übernehmen bei jedem Spielstart die Standard-Einstellungen einschließlich Mod-Konfiguration und Client-Einstellungen; zusätzliche profilspezifische Optionen bleiben erhalten.
- Skin-Import
- Skin-Vorschau

**Design**
- Dunkles Theme
- Anpassbare Design-Farbe
- Moderne Oberfläche

## Installation

```bash
npm ci
npm run build:native
npm start
```

## Kommandos

```bash
npm start               # Launcher starten
npm run dev             # Entwicklungsstart
npm run build           # Windows-Installer erstellen
npm run build:installer # Windows-Installer erstellen
npm run build:portable  # Nur portable Version erstellen
npm run pack            # Ungepackte Version erstellen
```

## Auto-Updates

Installierte Windows-Versionen verwenden jetzt den Rust-Pre-Launcher. Architektur, Release-Dateien und Tests: [Pre-Launch-Updates](native/file-loader/PRELAUNCH.md). Portable Builds bleiben ohne automatische Updates.

`npm run build:installer` erstellt den Tauri-Installer in `dist/X-<version>.exe`.
Der Upload ist ein eigener Schritt mit `node scripts/upload-installer.js`.
Die optionalen Rust-Helfer für die Electron-Version baut `npm run build:native`.

Du brauchst keine eigene Website. Die Updates koennen kostenlos ueber GitHub Releases verteilt werden.

Wichtige Links:

- Repository: `https://github.com/Porg-113/X-Launcher`
- Releases: `https://github.com/Porg-113/X-Launcher/releases`
- Neuen Release erstellen: `https://github.com/Porg-113/X-Launcher/releases/new`
- GitHub Actions: `https://github.com/Porg-113/X-Launcher/actions`

Einmalige Vorbereitung:

1. Lade den Projektordner in das GitHub-Repository `https://github.com/Porg-113/X-Launcher` hoch.
2. Stelle sicher, dass das Repository oeffentlich ist, damit andere PCs die Updates ohne Login laden koennen.
3. Installiere den Client auf Nutzer-PCs mit dem Installer `X-<version>.exe`. Der bestehende App-Identifier bleibt erhalten.

Empfohlener Release-Ablauf mit GitHub Actions:

```bash
npm version patch
git push
git push --tags
```

Wenn der Tag z. B. `v1.2.4` heisst, baut GitHub Actions automatisch den Installer und laedt diese Dateien in den Release:

- `X-<version>.exe`
- `X-Tauri-<version>.exe`
- `tauri-update.json`

Manueller Release-Ablauf ohne GitHub Actions:

```bash
npm version patch
npm run build:installer
```

Mit `node scripts/upload-installer.js` werden SHA-512-Pr�fsummen und Update-Metadaten gepr�ft, die Dateien in einen Entwurf hochgeladen und der Release ver�ffentlicht. Bereits ver�ffentlichte Releases werden nicht �berschrieben.

Nach der Installation pr�ft der Launcher automatisch GitHub Releases. Updates werden �ber HTTPS geladen und anhand der SHA-512-Pr�fsumme gepr�ft, bevor sie installiert werden. Bei Installationsfehlern kann der vorherige Installer zur Wiederherstellung verwendet werden. In den Einstellungen gibt es unter Automatik den Button `Jetzt pruefen`.

## Fehlersuche

**Minecraft wird nicht gefunden?**
- Prüfe den Windows-Benutzernamen in den Einstellungen.
- Standardpfad: `%APPDATA%\.minecraft`

**Mods werden nicht geladen?**
- Mods müssen `.jar`-Dateien sein.
- Der aktive Profilordner muss zur ausgewählten Fabric-Version passen.

## Lizenz

MIT
