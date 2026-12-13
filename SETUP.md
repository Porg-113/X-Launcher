# X Launcher - Setup

## Schnellstart

### 1. Node.js installieren

Der Launcher benötigt Node.js. Lade die aktuelle LTS-Version herunter:

https://nodejs.org/

Danach prüfen:

```bash
node --version
npm --version
```

### 2. Abhängigkeiten installieren

```bash
npm ci
npm run build:native
```

### 3. Launcher starten

```bash
npm start
```

## Projektstruktur

```text
X-Launcher/
├── src/
│   ├── main.js
│   └── preload.js
├── index.html
├── styles.css
├── app.js
├── package.json
├── README.md
└── SETUP.md
```

## Build

Installer erstellen:

```bash
npm run build:installer
```

Portable Version erstellen:

```bash
npm run build:portable
```

Standard-Installer erstellen:

```bash
npm run build
```

## Hinweise

- Das App-Icon liegt in `icons/icon.ico`.
- Der Windows-Installer wird in `dist` erstellt.
- Wenn Windows noch ein altes Icon zeigt, lösche alte Verknüpfungen oder starte den Explorer neu.

## Windows-Installer und SmartScreen

`npm run build:installer` erzeugt einen unsignierten Windows-Installer ohne Zertifikat. Er installiert für den aktuellen Benutzer in `%LOCALAPPDATA%` und fordert keine Administratorrechte an. `npm run build:portable` erzeugt zusätzlich eine portable EXE, die ohne Installation gestartet werden kann.

Windows kann bei heruntergeladenen, unsignierten EXE-Dateien eine SmartScreen-Warnung oder eine organisationsweite Ausführungsrichtlinie anzeigen. Der Build schaltet diese Schutzfunktionen nicht ab. Ein lokaler erfolgreicher Test garantiert daher nicht, dass jede Windows-Installation einen später heruntergeladenen Build freigibt. Bei einer Blockierung den angezeigten Richtlinien- oder Defender-Eintrag prüfen; keine Sicherheitsfunktion deaktivieren und keine Richtlinie umgehen.

Prüfe die lokale Build-Datei und ihren SHA-256 bei Bedarf mit:

```powershell
$version = (Get-Content -Raw .\package.json | ConvertFrom-Json).version
$installer = ".\dist\X-$version.exe"
Get-AuthenticodeSignature $installer | Format-List Status,SignerCertificate
Get-FileHash $installer -Algorithm SHA256
```

`NotSigned` ist bei diesem Build erwartungsgemäß und erfordert weder ein Zertifikat noch einen kostenpflichtigen Signierdienst.
