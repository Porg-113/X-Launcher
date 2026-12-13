package dev.xlauncher.client;

import java.io.*;
import java.lang.reflect.Field;
import java.nio.file.*;
import java.util.*;
import net.minecraft.server.Main;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.core.registries.BuiltInRegistries;

/** Runs in a separate JVM, using the installed vanilla version and an isolated world. */
public final class SeedXrayWorker {
  public static void main(String[] args) throws Exception {
    // Never shares world storage, network connections, or a game thread with the client.
    Path directory = Path.of(args[0]);
    long parent = args.length > 1 ? Long.parseLong(args[1]) : -1;
    Main.main(new String[] { "--nogui", "--port", "0", "--universe", directory.toString(), "--world", "world" });
    MinecraftServer server = findServer();
    long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.MINUTES.toNanos(3);
    while (!server.isReady()) {
      if (server.isStopped() || System.nanoTime() > deadline) throw new IOException("Seed world failed to start");
      Thread.sleep(100);
    }
    Files.writeString(directory.resolve("ready"), Long.toString(server.getWorldGenSettings().options().seed()));
    try {
      while (server.isRunning()) {
        if (Files.exists(directory.resolve("stop")) || (parent > 0 && !ProcessHandle.of(parent).map(ProcessHandle::isAlive).orElse(false))) break;
        Path request = directory.resolve("request");
        if (!Files.exists(request)) { Thread.sleep(100); continue; }
        int dimension, x, z;
        try (DataInputStream input = new DataInputStream(Files.newInputStream(request))) {
          dimension = input.readInt(); x = input.readInt(); z = input.readInt();
        }
        Files.delete(request);
        final int d = dimension, cx = x, cz = z;
        byte[] result = server.submit(() -> { try { return scan(server, d, cx, cz); } catch (IOException error) { throw new UncheckedIOException(error); } }).get();
        Path pending = directory.resolve("response.tmp");
        Files.write(pending, result);
        Files.move(pending, directory.resolve("response"), StandardCopyOption.REPLACE_EXISTING);
      }
    } finally { server.halt(true); }
    System.exit(0);
  }

  private static MinecraftServer findServer() throws Exception {
    // Vanilla Main registers a shutdown hook holding its server instance in both supported versions.
    // The explicit --add-opens applies exclusively to this helper JVM.
    Class<?> hooksClass = Class.forName("java.lang.ApplicationShutdownHooks");
    Field hooksField = hooksClass.getDeclaredField("hooks");
    hooksField.setAccessible(true);
    @SuppressWarnings("unchecked") Map<Thread, Thread> hooks = (Map<Thread, Thread>) hooksField.get(null);
    synchronized (hooksClass) {
      for (Thread hook : hooks.keySet()) {
        for (Field field : hook.getClass().getDeclaredFields()) {
          if (MinecraftServer.class.isAssignableFrom(field.getType())) {
            field.setAccessible(true);
            return (MinecraftServer) field.get(hook);
          }
        }
      }
    }
    throw new IOException("Vanilla seed worker unavailable");
  }

  private static byte[] scan(MinecraftServer server, int dimension, int x, int z) throws IOException {
    ServerLevel level = server.getLevel(dimension == 1 ? Level.NETHER : dimension == 2 ? Level.END : Level.OVERWORLD);
    if (level == null) throw new IOException("Dimension unavailable");
    LevelChunk chunk = level.getChunk(x, z);
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    try (DataOutputStream output = new DataOutputStream(bytes)) {
      LevelChunkSection[] sections = chunk.getSections();
      for (int sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
        LevelChunkSection section = sections[sectionIndex];
        if (section.hasOnlyAir()) continue;
        int baseY = level.getSectionYFromSectionIndex(sectionIndex) << 4;
        for (int y = 0; y < 16; y++) for (int bz = 0; bz < 16; bz++) for (int bx = 0; bx < 16; bx++) {
          String name = BuiltInRegistries.BLOCK.getKey(section.getBlockState(bx, y, bz).getBlock()).getPath();
          int type = oreType(name);
          if (type < 0) continue;
          output.writeInt((x << 4) + bx); output.writeInt(baseY + y); output.writeInt((z << 4) + bz); output.writeByte(type);
        }
      }
    }
    // Generated chunks are saved on eviction; bound memory while moving across the reference world.
    return bytes.toByteArray();
  }

  static int oreType(String name) {
    boolean deepslate = name.startsWith("deepslate_");
    if (deepslate) name = name.substring(10);
    int base = switch (name) {
      case "coal_ore" -> 0; case "copper_ore" -> 1; case "gold_ore", "nether_gold_ore" -> 2;
      case "iron_ore" -> 3; case "redstone_ore" -> 4; case "diamond_ore" -> 5;
      case "emerald_ore" -> 6; case "ancient_debris" -> 7; case "lapis_ore" -> 8; case "nether_quartz_ore" -> 9;
      default -> -1;
    };
    return deepslate ? (base == 8 ? 17 : base >= 0 && base <= 6 ? base + 10 : -1) : base;
  }
}
