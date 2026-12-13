package dev.xlauncher.client;

import java.io.*;
import java.nio.file.*;
import java.util.*;

/** Settings for the independent vanilla seed preview. */
final class SeedXraySettings {
  private static final Properties values = new Properties();
  private static int seedRevision;
  private static final Path path = Path.of(System.getenv("APPDATA") == null ? System.getProperty("user.home") : System.getenv("APPDATA"), ".minecraft-launcher", "x-client-seed-xray.properties");
  static {
    try (InputStream input = Files.newInputStream(path)) { values.load(input); } catch (IOException ignored) {}
    values.remove("automatic");
    for (int i = 10; i < XraySettings.ORE_IDS.length; i++)
      values.putIfAbsent("ore." + XraySettings.ORE_IDS[i], values.getProperty("ore." + XraySettings.ORE_IDS[XraySettings.baseOre(i)], "true"));
  }
  static synchronized int seedRevision() { return seedRevision; }
  static synchronized String seed() { return values.getProperty("seed", "").trim(); }
  static synchronized boolean setSeed(String text) {
    String seed = text.trim();
    if (seed.isEmpty()) return false;
    if (seed.matches("[+-]?[0-9]+")) try { Long.parseLong(seed); } catch (NumberFormatException ignored) { return false; }
    values.setProperty("seed", seed); seedRevision++; save(); return true;
  }
  static synchronized boolean ore(int index) { return Boolean.parseBoolean(values.getProperty("ore." + XraySettings.ORE_IDS[index], "true")); }
  static synchronized void toggleOre(int index) { values.setProperty("ore." + XraySettings.ORE_IDS[index], Boolean.toString(!ore(index))); save(); }
  static synchronized int rangeChunks() { try { return Math.max(1, Math.min(4, Integer.parseInt(values.getProperty("range", "1")))); } catch (NumberFormatException ignored) { return 1; } }
  static synchronized void setRangeChunks(int value) { values.setProperty("range", Integer.toString(Math.max(1, Math.min(4, value)))); save(); }
  private static void save() {
    try { Files.createDirectories(path.getParent()); try (OutputStream output = Files.newOutputStream(path)) { values.store(output, "Seed X-Ray"); } } catch (IOException ignored) {}
  }
}
