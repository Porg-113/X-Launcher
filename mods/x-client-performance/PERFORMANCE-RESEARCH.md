# Recherche: deutlich höhere echte Minecraft-FPS

Stand: 17. November 2026. Untersucht wurden Mojangs Java-Changelogs/Bugtracker sowie die ursprünglichen Projekte von Sodium, ImmediatelyFast, EntityCulling, Lithium, C2ME, FerriteCore und Starlight. Dies ist eine Recherche mit Entwicklungsprioritäten. Es wurde damit kein neuer 5-fach-Optimizer implementiert oder gemessen.

100 FPS entsprechen etwa 10 ms pro Frame, 500 FPS etwa 2 ms. Für einen tatsächlichen fünffachen Durchsatz müssen ungefähr 80 % der bisherigen Zeit auf dem begrenzenden Verarbeitungspfad entfallen. Eine Garantie von mindestens 500 FPS würde sogar voraussetzen, dass jeder einzelne Frame höchstens 2 ms dauert. Das lässt sich aus Mod-Beschreibungen oder einzelnen Benchmarks nicht ableiten.

## Konkrete Befunde

| Befund | Beleg und Einschränkung | Bedeutung für X-Client |
| --- | --- | --- |
| Teure Karten-/Text-/HUD-Renderarbeit kann große Gewinne erlauben. | ImmediatelyFast dokumentiert bei etwa 930 sichtbaren Karten unter Minecraft 1.19.3 einen Anstieg von 50 auf 310 FPS; ein spezialisierter Entwicklertest, kein aktueller Alltags-/Mindestwert. Der Ansatz bündelt Draw Calls und GPU-Uploads. [Originalprojekt](https://github.com/RaphiMC/ImmediatelyFast#performance) | Vorhandenes ImmediatelyFast zuerst als Vergleichsbasis verwenden. Zusätzliche Text-/HUD-Arbeit darüber hinaus profilieren. |
| Glühende Schilder verursachen dokumentierte Renderlast. | [MC-226966](https://bugs.mojang.com/browse/MC-226966) beschreibt Probleme mit vielen leuchtenden Schildern; der öffentlich indexierte Tracker nennt keine Fixversion. Die betroffene aktuelle Spielversion muss separat reproduziert werden. | Reproduzierbarer Testfall für Glyphen-/Outline-Rendering und Batching; keine pauschale Änderung der Schilddarstellung. |
| Neuere Java-Versionen hatten konkrete Renderer-Regressionen. | Mojang listet MC-307330 als behoben in [26.2 Pre-Release 1](https://www.minecraft.net/en-us/article/minecraft-26-2-pre-release-1). | Auf 26.1 zuerst den Versionsvergleich durchführen. Eine bereits behobene Regression ist kein neuer Optimierungsgewinn für 26.3. |
| Unausgelastete Hardware bedeutet nicht automatisch hohe FPS. | [26.3-Changelog](https://www.minecraft.net/en-us/article/minecraft-java-edition-26-3): Korrekturen unter anderem für MC-307376, MC-307452 und MC-307596, also geringe Bildrate und Backend-Probleme. | Präsentations-/Backend-Wartezeiten von echter CPU-/GPU-Arbeit unterscheiden. Diese Einträge sind behobene Fehler, keine bestätigten offenen 26.3-Bugs. |
| Verbesserte Transparenz hat einen realen Preis. | Mojang beschreibt für die neue OIT-Implementierung in [26.3](https://www.minecraft.net/en-us/article/minecraft-java-edition-26-3) zusätzliche Kosten. | Als getrennten Qualitätsvergleich messen. Das Ausschalten einer Grafikfunktion darf nicht als gleichwertige reine Code-Optimierung ausgegeben werden. |
| Licht-Optimierungen sind versionsabhängig. | Mojang verbesserte die Beleuchtung in [1.20](https://feedback.minecraft.net/hc/en-us/articles/16499677456781-Minecraft-Java-Edition-1-20-Trails-Tales). [Starlights technische Dokumentation](https://github.com/PaperMC/Starlight/blob/fabric/TECHNICAL_DETAILS.md) erklärt, weshalb alte Vanilla-Vergleiche nicht für 1.20+ gelten. | Alte Beschleunigungsfaktoren nicht auf alle 48 Releases übertragen. |
| Treiber können große Einbrüche erzeugen. | Die [Sodium-Dokumentation](https://github.com/CaffeineMC/sodium/wiki/Driver-Compatibility) beschreibt unter anderem problematische NVIDIA-Treiberpfade bei Minecraft 1.19 und älter. | Den konkreten Treiber-/Versionsfall prüfen; keine globalen Registry-, Threading- oder JVM-Änderungen auf Verdacht. |

## Geeignete Optimierungsbereiche

- [Sodium](https://github.com/CaffeineMC/sodium): grundlegender Client-Renderer. Die Aussage, dass es Frameraten verbessert, ist kein fester Multiplikator und keine Garantie auf jeder Hardware.
- [EntityCulling](https://github.com/tr7zw/EntityCulling): Sichtbarkeitsberechnung und weniger Client-Arbeit für verdeckte Objekte. Der Nutzen hängt von der Szene ab; Server-Simulation und Mob-Verhalten bleiben getrennt davon.
- [Lithium](https://github.com/CaffeineMC/lithium): allgemeine Spiel-/Simulationsoptimierung. Bessere Tickzeiten sind nicht automatisch dieselbe Verbesserung der Render-FPS.
- [C2ME](https://github.com/RelativityMC/C2ME-fabric): parallele Chunk-Erzeugung, Laden und I/O. Vor allem Reisen und Chunk-Nachladen separat messen.
- [FerriteCore](https://github.com/malte0811/FerriteCore/blob/26.1/summary.md): Speicherverbrauch und Datenrepräsentationen. Weniger Speicherbedarf darf nicht als direkter fünffacher FPS-Gewinn bezeichnet werden.

Sodium, ImmediatelyFast, EntityCulling, MoreCulling, Lithium, FerriteCore und C2ME stehen bereits in `DEFAULT_PACK_PROJECTS` dieses Launchers. Das belegt ihre Konfiguration als Standardmods, nicht ihre tatsächliche Aktivierung in jeder laufenden Sitzung. Sie nochmals unter anderem Namen einzubauen würde keinen zusätzlichen Nutzen beweisen.

## Befund zur bisher gebauten eigenen Mod

`src/main/java/dev/xclient/performance/PerformanceClient.java` lässt in 26.x reguläre Frames anhand der Monitorfrequenz zu. `src/portable/java/dev/xclient/performance/PortableClient.java` erzwingt bei aktivem Backend native VSync-Synchronisierung für ältere Ports. Auf einem 144-Hz-Monitor sind damit keine 500 ungebremsten Render-FPS als Ziel vereinbar.

Die vorhandene Titelbildschirm-Messung für 26.3 (`validation/26.3-vanilla.json`) enthält ungefähr 824,6 Renderaufrufe/s im Beobachtungsmodus und 141,2 mit Monitor-Zulassung. Das belegt weniger Renderarbeit unter dieser besonderen Testlast. Es belegt keinen FPS-Zuwachs und keinen Leistungsgewinn in einer geladenen Welt. Die ursprüngliche Einordnung als universelle FPS-Boost-Mod wäre daher zu weitgehend.

Die vorhandene Einstellung `enabled: false` erlaubt einen Beobachtungslauf ohne diese Mod-Begrenzung. Zusätzlich müssen die normalen Spiel-/Treiberlimits für einen ungebremsten Vergleich bekannt sein. Das Entfernen einer Begrenzung ist allein noch keine Beschleunigung der tatsächlich benötigten Arbeit.

## Entwicklungs- und Messreihenfolge

1. Eine konkrete Testwelt und Szene festlegen: Version, Mods, Auflösung, Sichtweite, Shader und Kamera. Weltkopien verwenden, warm laufen lassen, dann mindestens drei längere Vergleichsläufe ausführen.
2. Einen Client-CPU-Trace erfassen und GPU-/Präsentationszeit getrennt betrachten. Die [spark-Dokumentation](https://spark.lucko.me/docs/Command-Usage) unterscheidet Client-Befehle (`/sparkc`) und erlaubt CPU-/Allokationsprofile. Profile bei Bedarf lokal speichern; ein Server-Tickprofil allein erklärt Client-FPS nicht.
3. Vanilla/Fabric-Basis, bestehenden Performance-Mod-Stack und zusätzlichen eigenen Code jeweils getrennt vergleichen. Bei gleichem Bild und gleicher Szene Durchschnitt, 1%-Low, p95-/p99-Frametime, CPU-Zeit und Chunk-Stalls erfassen.
4. Zuerst den größten im Trace sichtbaren Engpass bearbeiten: etwa Text-/Karten-Batching, redundante Buffer-Uploads oder Sichtbarkeitsarbeit. Ein zusätzlicher eigener Patch muss gegenüber dem bereits aktiven Optimierungs-Stack gewinnen.
5. Jeden Patch einzeln deaktivierbar halten, sichtbare Welt-/Shaderkorrektheit prüfen und nur für konkret geprüfte Versionen freigeben. Ein pauschaler Backport auf 48 verschiedene Renderarchitekturen ist kein Leistungsnachweis.

Ohne einen aktuellen Profiling-Trace aus der betroffenen Szene lässt sich keine bestimmte neue Codeänderung seriös mit einem fünffachen Gewinn verbinden. Die Recherche liefert konkrete Ansatzpunkte und ein geeignetes Prüfverfahren; das Ziel 100 → 500 FPS ist damit noch nicht erreicht.
