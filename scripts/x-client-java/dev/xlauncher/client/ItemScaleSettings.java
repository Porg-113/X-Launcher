package dev.xlauncher.client;

import java.nio.file.Files;
import java.nio.file.Path;

/** A persistent first-person item size; zero is vanilla, never a key-bound toggle. */
public final class ItemScaleSettings {
  private static final Path PATH = Path.of(System.getenv("APPDATA") == null
      ? System.getProperty("user.home") : System.getenv("APPDATA"),
      ".minecraft-launcher", "x-client-item-scale.txt");
  private static int value = read();
  private static float factor = calculateFactor(value);

  private ItemScaleSettings() {}

  public static int value() { return value; }

  public static float factor() {
    return factor;
  }

  private static float calculateFactor(int value) {
    return (float) Math.pow(2.0, value / 5.0);
  }

  public static void setValue(int next) {
    next = Math.max(-10, Math.min(5, next));
    if (next == value) return;
    value = next;
    factor = calculateFactor(next);
    try {
      Files.createDirectories(PATH.getParent());
      Files.writeString(PATH, Integer.toString(value));
    } catch (java.io.IOException ignored) {}
  }

  private static int read() {
    try { return Math.max(-10, Math.min(5, Integer.parseInt(Files.readString(PATH).trim()))); }
    catch (java.io.IOException | NumberFormatException ignored) { return 0; }
  }
}
