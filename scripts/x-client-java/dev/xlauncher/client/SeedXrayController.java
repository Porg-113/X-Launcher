package dev.xlauncher.client;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.Level;

/** Coordinates are predictions from a separate, untouched vanilla world, never live block data. */
final class SeedXrayController {
  record Ore(int x, int y, int z, int type) {}
  private record Chunk(int dimension, int x, int z) {}
  private static final ExecutorService executor = Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r, "X Client Seed World"); t.setDaemon(true); return t; });
  private static final LinkedHashMap<Chunk, List<Ore>> cache = new LinkedHashMap<>();
  private static volatile Session session;
  private static Future<List<Ore>> pending;
  private static Chunk pendingChunk;
  private static Object world;
  private static String activeSeed = "";
  private static int seedRevision = -1;
  private static volatile String status = "";
  private static List<Ore> visible = List.of();
  private static long lastPublish;
  private static boolean failed;
  static { Runtime.getRuntime().addShutdownHook(new Thread(() -> { Session s = session; if (s != null) s.close(); }, "X Seed Shutdown")); }

  static String status() { return status; }
  static List<Ore> snapshot() { return visible; }

  static void update(Minecraft client) {
    String seed = SeedResolver.resolve(client, MenuModules.enabled("seedxray"));
    boolean active = client.level != null && client.player != null && MenuModules.enabled("seedxray") && !seed.isEmpty();
    int revision = SeedXraySettings.seedRevision();
    if (!active || revision != seedRevision || world != client.level || !seed.equals(activeSeed)) {
      seedRevision = revision;
      if (pending != null) pending.cancel(true);
      Session old = session; session = null; if (old != null) old.close();
      pending = null; cache.clear(); visible = List.of(); lastPublish = 0; failed = false;
      world = active ? client.level : null; activeSeed = active ? seed : "";
      status = active ? "Loading..." : SeedResolver.status();
      if (!active) return;
    }
    if (failed) return;
    if (pending != null && pending.isDone()) {
      try { cache.put(pendingChunk, pending.get()); status = "Vanilla prediction"; }
      catch (Exception error) { status = "Generation failed"; failed = true; Session old = session; session = null; if (old != null) old.close(); System.err.println("[X Client] Seed generation failed: " + error); }
      pending = null;
      while (cache.size() > 128) cache.remove(cache.keySet().iterator().next());
    }
    Entity player = (Entity)(Object)client.player;
    int dimension = client.level.dimension().equals(Level.NETHER) ? 1 : client.level.dimension().equals(Level.END) ? 2 : 0;
    // Custom dimensions do not have a vanilla reference generator.
    if (!client.level.dimension().equals(Level.OVERWORLD) && !client.level.dimension().equals(Level.NETHER) && !client.level.dimension().equals(Level.END)) {
      visible = List.of(); status = "Unsupported dimension"; return;
    }
    int cx = player.getBlockX() >> 4, cz = player.getBlockZ() >> 4;
    int range = SeedXraySettings.rangeChunks();
    if (!failed && pending == null) {
      Chunk next = null; int best = Integer.MAX_VALUE;
      for (int z = cz - range; z <= cz + range; z++) for (int x = cx - range; x <= cx + range; x++) {
        Chunk key = new Chunk(dimension, x, z); int distance = (x-cx)*(x-cx)+(z-cz)*(z-cz);
        if (!cache.containsKey(key) && distance < best) { next = key; best = distance; }
      }
      if (next != null) {
        final Chunk request = next; pendingChunk = request;
        final String requestedSeed = activeSeed;
        Session existing = session;
        if (existing == null) { existing = new Session(requestedSeed); session = existing; }
        final Session worker = existing;
        pending = executor.submit(() -> worker.read(request));
      }
    }
    long now = System.currentTimeMillis();
    if (now - lastPublish < 150) return;
    lastPublish = now;
    ArrayList<Ore> ores = new ArrayList<>();
    double radiusSquared = range * range * 256.0;
    boolean[] selected = new boolean[XraySettings.ORE_IDS.length];
    for (int i = 0; i < selected.length; i++) selected[i] = SeedXraySettings.ore(i);
    BlockPos.MutableBlockPos position = new BlockPos.MutableBlockPos();
    for (Map.Entry<Chunk, List<Ore>> entry : cache.entrySet()) {
      if (entry.getKey().dimension != dimension || Math.abs(entry.getKey().x-cx)>range || Math.abs(entry.getKey().z-cz)>range) continue;
      LevelChunk loaded = client.level.getChunkSource().getChunk(entry.getKey().x, entry.getKey().z, ChunkStatus.FULL, false);
      if (loaded == null) continue;
      for (Ore ore : entry.getValue()) {
        double dx = ore.x + 0.5 - player.getX(), dz = ore.z + 0.5 - player.getZ();
        if (selected[ore.type] && dx*dx+dz*dz <= radiusSquared
            && canStillContainOre(loaded.getBlockState(position.set(ore.x, ore.y, ore.z)))) ores.add(ore);
      }
    }
    ores.sort(Comparator.comparingDouble(o -> { double dx=o.x-player.getX(), dy=o.y-player.getY(), dz=o.z-player.getZ(); return dx*dx+dy*dy+dz*dz; }));
    visible = List.copyOf(ores.subList(0, Math.min(20000, ores.size())));
  }

  private static boolean canStillContainOre(BlockState state) {
    // Air and fluids are definitive removals. Stone may be an anti-Xray replacement,
    // so it cannot be used to disprove an underground seed prediction.
    return !state.isAir() && state.getFluidState().isEmpty();
  }

  private static final class Session {
    final String seed;
    volatile boolean closed;
    volatile Process process;
    Path directory;
    Session(String seed) { this.seed = seed; }
    synchronized void close() {
      if (closed) return;
      closed = true;
      Process p = process; if (p != null) p.destroy();
      executor.submit(this::cleanup);
    }
    List<Ore> read(Chunk chunk) throws Exception {
      try {
        if (directory == null) start();
        if (closed) throw new InterruptedException();
        Files.deleteIfExists(directory.resolve("response"));
        try (DataOutputStream output = new DataOutputStream(Files.newOutputStream(directory.resolve("request.tmp")))) {
          output.writeInt(chunk.dimension); output.writeInt(chunk.x); output.writeInt(chunk.z);
        }
        Files.move(directory.resolve("request.tmp"), directory.resolve("request"), StandardCopyOption.REPLACE_EXISTING);
        await("response", 120);
        ArrayList<Ore> result = new ArrayList<>();
        try (DataInputStream input = new DataInputStream(Files.newInputStream(directory.resolve("response")))) {
          while (input.available() >= 13) {
            int x=input.readInt(), y=input.readInt(), z=input.readInt(), type=input.readUnsignedByte();
            if (type >= XraySettings.ORE_IDS.length || result.size() >= 100000 || (x >> 4) != chunk.x || (z >> 4) != chunk.z) throw new IOException("Invalid seed response");
            result.add(new Ore(x,y,z,type));
          }
        }
        Files.delete(directory.resolve("response"));
        return List.copyOf(result);
      } catch (Exception error) { preserveFailure(error); close(); throw error; }

    }
    void start() throws Exception {
      if (closed) throw new InterruptedException();
      directory = Files.createTempDirectory("x-client-seed-");
      Properties properties = new Properties();
      properties.setProperty("level-seed", seed); properties.setProperty("server-ip", "127.0.0.1");
      properties.setProperty("server-port", "0"); properties.setProperty("online-mode", "false");
      properties.setProperty("enable-status", "false"); properties.setProperty("enable-query", "false");
      properties.setProperty("enable-rcon", "false"); properties.setProperty("max-players", "0");
      properties.setProperty("view-distance", "2"); properties.setProperty("simulation-distance", "2");
      properties.setProperty("pause-when-empty-seconds", "0"); properties.setProperty("max-tick-time", "-1");
      properties.setProperty("sync-chunk-writes", "false");
      try (OutputStream output = Files.newOutputStream(directory.resolve("server.properties"))) { properties.store(output, "Isolated vanilla seed preview"); }
      Files.writeString(directory.resolve("eula.txt"), "eula=true\n");
      LinkedHashSet<String> paths = new LinkedHashSet<>();
      for (String path : System.getProperty("java.class.path").split(java.util.regex.Pattern.quote(File.pathSeparator))) paths.add(Path.of(path).toAbsolutePath().toString());
      for (Class<?> type : new Class<?>[] { SeedXrayWorker.class, MinecraftServer.class }) paths.add(Path.of(type.getProtectionDomain().getCodeSource().getLocation().toURI()).toString());
      String java = Path.of(System.getProperty("java.home"), "bin", System.getProperty("os.name").startsWith("Windows") ? "java.exe" : "java").toString();
      // Java argument file also supports Windows installations with long library classpaths.
      String classpath = String.join(File.pathSeparator, paths);
      Path args = directory.resolve("java.args");
      Files.writeString(args, "-Xmx1024M\n--add-opens=java.base/java.lang=ALL-UNNAMED\n-cp\n\"" + classpath.replace("\\", "/").replace("\"", "\\\"") + "\"\ndev.xlauncher.client.SeedXrayWorker\n\"" + directory.toString().replace("\\", "/") + "\"\n" + ProcessHandle.current().pid() + "\n");
      if (closed) throw new InterruptedException();
      process = new ProcessBuilder(java, "@" + args).directory(directory.toFile()).redirectErrorStream(true).redirectOutput(directory.resolve("worker.log").toFile()).start();
      if (closed) { process.destroy(); throw new InterruptedException(); }
      process.getOutputStream().close();
      await("ready", 240);
      long expected;
      try { expected = Long.parseLong(seed); } catch (NumberFormatException ignored) { expected = seed.hashCode(); }
      long generated = Long.parseLong(Files.readString(directory.resolve("ready")).trim());
      if (generated != expected) throw new IOException("Reference world used a different seed");
    }
    void await(String name, int seconds) throws Exception {
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
      while (!Files.exists(directory.resolve(name))) {
        if (closed || Thread.currentThread().isInterrupted()) throw new InterruptedException();
        if (process == null || !process.isAlive()) throw new IOException("Seed worker stopped; " + directory.resolve("worker.log"));
        if (System.nanoTime() > deadline) throw new IOException("Seed generation timed out");
        Thread.sleep(100);
      }
    }
    void preserveFailure(Exception error) {
      if (closed || error instanceof InterruptedException) return;
      try {
        Path root = Path.of(System.getenv("APPDATA") == null ? System.getProperty("user.home") : System.getenv("APPDATA"), ".minecraft-launcher", "diagnostics");
        Files.createDirectories(root);
        String tail = "";
        if (directory != null && Files.isRegularFile(directory.resolve("worker.log"))) {
          try (RandomAccessFile log = new RandomAccessFile(directory.resolve("worker.log").toFile(), "r")) {
            log.seek(Math.max(0, log.length() - 32768));
            byte[] bytes = new byte[(int)(log.length() - log.getFilePointer())];
            log.readFully(bytes); tail = new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
          }
        }
        Files.writeString(root.resolve("seed-xray.log"), java.time.Instant.now() + " " + error + "\n" + tail);
      } catch (IOException ignored) {}
    }

    void cleanup() {
      Process p = process;
      if (p != null) { p.destroyForcibly(); try { p.waitFor(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); } }
      if (directory == null) return;
      try (var files = Files.walk(directory)) { for (Path file : files.sorted(Comparator.reverseOrder()).toList()) try { Files.deleteIfExists(file); } catch (IOException ignored) {} } catch (IOException ignored) {}
    }
  }
}
