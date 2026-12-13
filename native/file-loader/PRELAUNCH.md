# Rust Pre-Launch-Updates

Installierte Windows-Versionen starten über `X Launcher.exe`. Rust prüft GitHub Releases vor dem Start von Electron. Ohne Update erscheint kein zusätzliches Fenster. Portable Builds werden wie bisher nicht automatisch aktualisiert. Die vorhandene Einstellung für automatische Updates bleibt wirksam.

Bei einem Update zeigt Rust ein schwarzes, abgerundetes Fenster (280×280). Die ersten 75 % entsprechen den heruntergeladenen Bytes, die letzten 25 % den entpackten und synchronisierten Bytes. Bis zur vollständigen Installationsprüfung bleibt die Anzeige höchstens bei 99 %. Während der Startbestätigung bleibt das Fenster bei 100 % geöffnet. Es gibt keinen zeitgesteuerten Installationsfortschritt.

Rust prüft Größe und SHA-512 des ZIP-Pakets, Archivpfade und CRCs und installiert in ein separates Versionsverzeichnis unter `.x-prelaunch/versions` im Installationsordner. Erst nach vollständigem Schreiben und Synchronisieren startet die neue Version. Eine Bestätigung mit passender Version, Prozess-ID und Versuchstoken aus der sichtbaren Electron-Oberfläche aktiviert sie atomar für künftige Starts. Die bisherige Installation bleibt erhalten. Bei einem Fehler wird der neue Prozess beendet, eine Fehlermeldung angezeigt und danach die bisherige Version gestartet. Abgebrochene Downloads und Staging-Dateien werden beim nächsten Start bereinigt. Ein Windows-Mutex serialisiert Prüfung und Installation und bleibt für die Lebensdauer der App gehalten; Electron behält zusätzlich seine Instanzsperre. Ein erneuter Start aktiviert das bereits vorhandene Fenster.

Die Online-Prüfung hat ein Gesamtlimit von 900 ms. Netzwerkzugriffe lassen sich nicht verlässlich in wenigen Millisekunden abschließen. Offline, bei Zeitüberschreitung oder ohne gültige neue Metadaten startet die vorhandene Version still. Anschließend läuft keine automatische Update-Prüfung in Electron. Der bestehende manuelle Update-Button erklärt, dass Updates vor dem nächsten Start geprüft werden.

## Build und Veröffentlichung

`npm run build:installer` erstellt neben Installer, Blockmap und `latest.yml` die Dateien `prelaunch.json` und `X-<version>-app.zip`. Das ZIP enthält die vollständige gepackte Electron-App einschließlich Ressourcen und nativer Helfer. Upload-Script und GitHub-Workflow prüfen und veröffentlichen alle Dateien gemeinsam. Veröffentlichte Versionen bleiben unveränderlich; stabile Releases verwenden numerische Versionen und Tags wie `v1.6.0`.

Die Umstellung erfordert einmalig die Installation dieser Version. Danach verwendet Rust ausschließlich die ZIP-Pakete. Der Einstiegspunkt bleibt stabil im Installationsordner; Versionsverzeichnisse werden durch dessen NSIS-Deinstallation mit entfernt. Ältere Installer-Metadaten bleiben für bestehende Installationen verfügbar. Das bisherige PowerShell-basierte Recovery-Modul bleibt für alte Recovery-Journale und den bestehenden manuellen Recovery-Befehl erhalten; es wird im Rust-Startpfad nicht ausgeführt.

## Prüfung

- `npm test` prüft die Electron-Startbestätigung, die Veröffentlichung und bestehende Launcher-Funktionen.
- `cargo test --locked --manifest-path native/file-loader/Cargo.toml --bin launcher-bootstrap` prüft Versionen, Downloads, Archivpfade, Installation und atomare Aktivierung. Dazu wie im Build `X_LAUNCHER_VERSION` und `X_LAUNCHER_REPOSITORY` setzen.
- Ein echter Release-Test benötigt zwei unterschiedliche Versionen und einen veröffentlichten GitHub-Release mit beiden zusätzlichen Dateien. Ein lokaler Build allein bestätigt noch keinen vollständigen Online-Update-Durchlauf.
