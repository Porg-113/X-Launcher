package dev.xlauncher.client;

import net.minecraft.client.Minecraft;

/** The prediction always uses the seed explicitly entered by the user. */
public final class SeedResolver {
  private static String status = "";
  private SeedResolver() {}
  static String status() { return status; }
  static String resolve(Minecraft client, boolean enabled) {
    if (!enabled || client.level == null) { status = ""; return ""; }
    String seed = SeedXraySettings.seed();
    status = seed.isEmpty() ? "Enter seed" : "Manual";
    return seed;
  }
}
