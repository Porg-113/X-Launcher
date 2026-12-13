# X-Client Performance 1.1.0: Fabric 1.14 bis 26.4

49 versionsgenaue JARs. Nur reguläre Java-Releases, keine Snapshots, kein Forge oder Legacy Fabric.

Alle ausgelieferten JARs wurden anhand ihrer exakten SHA-256-Prüfsumme gegen die tatsächlich geprüften Dateien verifiziert. Build/Bytecode ist kein Laufzeittest. Starttest bedeutet echter Fabric-Client am Titelbildschirm; Welttest bedeutet zusätzlich geladene Testwelt mit Items und Mobs. Physische Monitorwechsel und aktive Shader-Pakete sind damit nicht allgemein bewiesen.

26.x enthalten den Item-Bounds-Cache und entkoppelte OpenGL-Bildausgabe. 1.14–1.21.11 enthalten weiterhin den Kompatibilitätspfad, dessen natives VSync nun optional und standardmäßig aus ist. Diese Ports erhalten dadurch keinen nachgewiesenen neuen FPS-Gewinn. Standardmäßig gibt es keine eigene Begrenzung vollständig gerenderter Frames. Details und Messgrenzen: README.md und VALIDATION.md.

Genau eine passende JAR installieren. Niemals alle Versionen gemeinsam verwenden.

| Minecraft | Backend | Prüfung dieser Datei | JAR |
| --- | --- | --- | --- |
| 1.14 | optional-native-sync | Build + Bytecode + Start | [x-client-performance-1.1.0-mc1.14.jar](dist/x-client-performance-1.1.0-mc1.14.jar) |
| 1.14.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.14.1.jar](dist/x-client-performance-1.1.0-mc1.14.1.jar) |
| 1.14.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.14.2.jar](dist/x-client-performance-1.1.0-mc1.14.2.jar) |
| 1.14.3 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.14.3.jar](dist/x-client-performance-1.1.0-mc1.14.3.jar) |
| 1.14.4 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.14.4.jar](dist/x-client-performance-1.1.0-mc1.14.4.jar) |
| 1.15 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.15.jar](dist/x-client-performance-1.1.0-mc1.15.jar) |
| 1.15.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.15.1.jar](dist/x-client-performance-1.1.0-mc1.15.1.jar) |
| 1.15.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.15.2.jar](dist/x-client-performance-1.1.0-mc1.15.2.jar) |
| 1.16 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.jar](dist/x-client-performance-1.1.0-mc1.16.jar) |
| 1.16.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.1.jar](dist/x-client-performance-1.1.0-mc1.16.1.jar) |
| 1.16.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.2.jar](dist/x-client-performance-1.1.0-mc1.16.2.jar) |
| 1.16.3 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.3.jar](dist/x-client-performance-1.1.0-mc1.16.3.jar) |
| 1.16.4 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.4.jar](dist/x-client-performance-1.1.0-mc1.16.4.jar) |
| 1.16.5 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.16.5.jar](dist/x-client-performance-1.1.0-mc1.16.5.jar) |
| 1.17 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.17.jar](dist/x-client-performance-1.1.0-mc1.17.jar) |
| 1.17.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.17.1.jar](dist/x-client-performance-1.1.0-mc1.17.1.jar) |
| 1.18 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.18.jar](dist/x-client-performance-1.1.0-mc1.18.jar) |
| 1.18.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.18.1.jar](dist/x-client-performance-1.1.0-mc1.18.1.jar) |
| 1.18.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.18.2.jar](dist/x-client-performance-1.1.0-mc1.18.2.jar) |
| 1.19 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.19.jar](dist/x-client-performance-1.1.0-mc1.19.jar) |
| 1.19.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.19.1.jar](dist/x-client-performance-1.1.0-mc1.19.1.jar) |
| 1.19.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.19.2.jar](dist/x-client-performance-1.1.0-mc1.19.2.jar) |
| 1.19.3 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.19.3.jar](dist/x-client-performance-1.1.0-mc1.19.3.jar) |
| 1.19.4 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.19.4.jar](dist/x-client-performance-1.1.0-mc1.19.4.jar) |
| 1.20 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.jar](dist/x-client-performance-1.1.0-mc1.20.jar) |
| 1.20.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.1.jar](dist/x-client-performance-1.1.0-mc1.20.1.jar) |
| 1.20.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.2.jar](dist/x-client-performance-1.1.0-mc1.20.2.jar) |
| 1.20.3 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.3.jar](dist/x-client-performance-1.1.0-mc1.20.3.jar) |
| 1.20.4 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.4.jar](dist/x-client-performance-1.1.0-mc1.20.4.jar) |
| 1.20.5 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.5.jar](dist/x-client-performance-1.1.0-mc1.20.5.jar) |
| 1.20.6 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.20.6.jar](dist/x-client-performance-1.1.0-mc1.20.6.jar) |
| 1.21 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.jar](dist/x-client-performance-1.1.0-mc1.21.jar) |
| 1.21.1 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.1.jar](dist/x-client-performance-1.1.0-mc1.21.1.jar) |
| 1.21.2 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.2.jar](dist/x-client-performance-1.1.0-mc1.21.2.jar) |
| 1.21.3 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.3.jar](dist/x-client-performance-1.1.0-mc1.21.3.jar) |
| 1.21.4 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.4.jar](dist/x-client-performance-1.1.0-mc1.21.4.jar) |
| 1.21.5 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.5.jar](dist/x-client-performance-1.1.0-mc1.21.5.jar) |
| 1.21.6 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.6.jar](dist/x-client-performance-1.1.0-mc1.21.6.jar) |
| 1.21.7 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.7.jar](dist/x-client-performance-1.1.0-mc1.21.7.jar) |
| 1.21.8 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.8.jar](dist/x-client-performance-1.1.0-mc1.21.8.jar) |
| 1.21.9 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.9.jar](dist/x-client-performance-1.1.0-mc1.21.9.jar) |
| 1.21.10 | optional-native-sync | Build + Bytecode | [x-client-performance-1.1.0-mc1.21.10.jar](dist/x-client-performance-1.1.0-mc1.21.10.jar) |
| 1.21.11 | optional-native-sync | Build + Bytecode + Start | [x-client-performance-1.1.0-mc1.21.11.jar](dist/x-client-performance-1.1.0-mc1.21.11.jar) |
| 26.1 | item-cache-and-decoupled-present | Build + Bytecode + Start | [x-client-performance-1.1.0-mc26.1.jar](dist/x-client-performance-1.1.0-mc26.1.jar) |
| 26.1.1 | item-cache-and-decoupled-present | Build + Bytecode + Start | [x-client-performance-1.1.0-mc26.1.1.jar](dist/x-client-performance-1.1.0-mc26.1.1.jar) |
| 26.1.2 | item-cache-and-decoupled-present | Build + Bytecode + Start | [x-client-performance-1.1.0-mc26.1.2.jar](dist/x-client-performance-1.1.0-mc26.1.2.jar) |
| 26.2 | item-cache-and-decoupled-present | Build + Bytecode + Welt | [x-client-performance-1.1.0-mc26.2.jar](dist/x-client-performance-1.1.0-mc26.2.jar) |
| 26.3 | item-cache-and-decoupled-present | Build + Bytecode + Welt | [x-client-performance-1.1.0-mc26.3.jar](dist/x-client-performance-1.1.0-mc26.3.jar) |

| 26.4 | item-cache-and-decoupled-present | Build / Bytecode compile only; runtime not tested | [x-client-performance-1.1.0-mc26.4.jar](dist/x-client-performance-1.1.0-mc26.4.jar) |
