package dev.xclient.performance;

import com.google.gson.Gson;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import org.lwjgl.glfw.GLFW;
import java.util.logging.Logger;
import java.util.logging.Level;
import java.io.Reader;
import java.io.Writer;
import java.io.InputStreamReader;
import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Locale;
import java.util.concurrent.ForkJoinPool;
import java.util.concurrent.atomic.AtomicBoolean;

/** Compatibility backend: driver-managed backpressure; no cancellation of any old render method. */
public final class PortableClient implements ClientModInitializer {
    private static final Logger LOG = Logger.getLogger("X-Client Performance");
    private static final AtomicBoolean WRITE_PENDING = new AtomicBoolean();
    private static final ThreadMXBean THREADS = ManagementFactory.getThreadMXBean();
    private static Config config;
    private static Port port;
    private static Field optionsField, vsyncField;
    private static Method optionValue;
    private static boolean failed, controlled, cpuSupported;
    private static volatile boolean writeFailed;
    private static long probe, started, interval, frameWallStart, frameCpuStart, frameWall, frameCpu, frames, ticks;
    private static long lastThreadCpu, lastThreadTime;
    private static boolean writingFirst = true;
    private static String mode = "observe";
    private static Path csv;

    public static final class Config {
        public boolean enabled = true, telemetry = true, benchmark = false;
        public boolean monitorSync = false;
        public int benchmarkPhaseSeconds = 30;
    }
    public static final class Member { public String owner, name, desc; }
    public static final class Port { public String version; public Member options, vsync, optionValue; }

    @Override public void onInitializeClient() {
        try {
            Gson gson = new Gson();
            try (Reader reader = new InputStreamReader(PortableClient.class.getResourceAsStream("/x-client-performance.port.json"), StandardCharsets.UTF_8)) {
                port = gson.fromJson(reader, Port.class);
            }
            Path file = FabricLoader.getInstance().getConfigDir().resolve("x-client-performance.json");
            config = new Config();
            if (Files.exists(file)) {
                try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                    Config parsed = gson.fromJson(reader, Config.class);
                    if (parsed != null) config = parsed;
                }
            } else {
                Files.createDirectories(file.getParent());
                try (Writer writer = Files.newBufferedWriter(file, StandardCharsets.UTF_8)) { gson.toJson(config, writer); }
            }
            config.enabled = Boolean.parseBoolean(System.getProperty("xclient.performance.enabled", Boolean.toString(config.enabled)));
            config.telemetry = Boolean.parseBoolean(System.getProperty("xclient.performance.telemetry", Boolean.toString(config.telemetry)));
            config.benchmark = Boolean.parseBoolean(System.getProperty("xclient.performance.benchmark", Boolean.toString(config.benchmark)));
            config.benchmarkPhaseSeconds = Math.max(5, Math.min(600, config.benchmarkPhaseSeconds));
            started = interval = System.nanoTime();
            csv = FabricLoader.getInstance().getGameDir().resolve("logs/x-client-performance-" + System.currentTimeMillis() + ".csv");
            cpuSupported = THREADS.isCurrentThreadCpuTimeSupported();
            if (cpuSupported && !THREADS.isThreadCpuTimeEnabled()) THREADS.setThreadCpuTimeEnabled(true);
            lastThreadCpu = cpu(); lastThreadTime = started;
            LOG.info("X-Client Performance 1.0.0: Minecraft " + port.version + ", backend=native-sync, enabled=" + config.enabled);
        } catch (Exception | LinkageError error) {
            failed = true;
            LOG.log(Level.SEVERE, "Performance backend unavailable; vanilla rendering remains active", error);
        }
    }

    private static long cpu() { return cpuSupported ? THREADS.getCurrentThreadCpuTime() : 0; }

    private static boolean configuredVsync(Object client) throws Exception {
        if (optionsField == null) {
            optionsField = client.getClass().getDeclaredField(port.options.name); optionsField.setAccessible(true);
            Class<?> optionsClass = optionsField.getType();
            vsyncField = optionsClass.getDeclaredField(port.vsync.name); vsyncField.setAccessible(true);
            if (port.optionValue != null) {
                optionValue = vsyncField.getType().getDeclaredMethod(port.optionValue.name); optionValue.setAccessible(true);
            }
        }
        Object value = vsyncField.get(optionsField.get(client));
        return Boolean.TRUE.equals(optionValue == null ? value : optionValue.invoke(value));
    }

    public static void begin(Object client) {
        if (config == null || failed) return;
        long now = System.nanoTime();
        try {
            if (now - probe >= 250_000_000L) {
                probe = now;
                boolean display = PortableDisplay.update();
                boolean enabled = config.benchmark
                    ? (((now - started) / (config.benchmarkPhaseSeconds * 1_000_000_000L)) & 1) != 0 : config.enabled;
                String nextMode = enabled && display && config.monitorSync ? "native-sync" : "observe";
                if (!mode.equals(nextMode)) { flush(now); mode = nextMode; }
                if (enabled && display && config.monitorSync) {
                    // The graphics driver controls the actual swap cadence. No Hz-derived sleep or FPS setting.
                    GLFW.glfwSwapInterval(1);
                    controlled = true;
                } else if (controlled) {
                    GLFW.glfwSwapInterval(configuredVsync(client) ? 1 : 0);
                    controlled = false;
                }
            }
            if (config.telemetry && now - interval >= 5_000_000_000L) flush(now);
            if (config.telemetry) { frameWallStart = System.nanoTime(); frameCpuStart = cpu(); }
        } catch (Exception | LinkageError error) {
            if (controlled) {
                try { GLFW.glfwSwapInterval(configuredVsync(client) ? 1 : 0); }
                catch (Exception | LinkageError restoreError) { LOG.log(Level.WARNING, "Could not restore configured VSync", restoreError); }
            }
            controlled = false; failed = true;
            LOG.log(Level.SEVERE, "Native scheduling disabled; returning to configured rendering", error);
        }
    }

    public static void end() {
        if (config == null || failed || !config.telemetry) return;
        frames++;
        frameWall += Math.max(0, System.nanoTime() - frameWallStart);
        if (cpuSupported) frameCpu += Math.max(0, cpu() - frameCpuStart);
    }
    public static void tick() { if (config != null && config.telemetry) ticks++; }
    public static void close(Object client) {
        if (controlled) try { GLFW.glfwSwapInterval(configuredVsync(client) ? 1 : 0); }
        catch (Exception | LinkageError error) { LOG.log(Level.WARNING, "Could not restore configured VSync", error); }
        controlled = false;
        if (config != null && config.telemetry) flush(System.nanoTime());
    }

    private static void flush(long now) {
        if (!config.telemetry || writeFailed || now <= interval) return;
        boolean accepted = WRITE_PENDING.compareAndSet(false, true);
        if (accepted) {
            long threadCpu = cpu();
            final String row = String.format(Locale.ROOT, "%d,%s,%.6f,%.6f,%d,%d,%d,0,unavailable,%d,%.6f,%s,%s,unavailable,unavailable,unavailable,unavailable%n",
                now, mode, (now - interval) / 1e9, PortableDisplay.refreshRate(), PortableDisplay.monitorId(), frames, frames, ticks,
                frames == 0 ? 0 : frameWall / 1e6 / frames,
                cpuSupported && frames > 0 ? Double.toString(frameCpu / 1e6 / frames) : "unavailable",
                cpuSupported ? Double.toString(100.0 * Math.max(0, threadCpu - lastThreadCpu) / (now - lastThreadTime)) : "unavailable");
            final boolean header = writingFirst;
            writingFirst = false;
            lastThreadCpu = threadCpu; lastThreadTime = now;
            ForkJoinPool.commonPool().execute(() -> {
                try {
                    Files.createDirectories(csv.getParent());
                    String heading = header ? "monotonic_ns,mode,interval_s,monitor_hz,monitor_id,render_attempts,render_calls,skipped_not_due,present_calls,client_ticks,frame_wall_ms,render_thread_cpu_ms_per_frame,render_thread_cpu_percent,minecraft_gpu_frame_ratio_percent,present_calls_per_second,hardware_gpu_utilization_percent,physically_displayed_frames\n" : "";
                    Files.write(csv, (heading + row).getBytes(StandardCharsets.UTF_8), StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                } catch (Exception error) { writeFailed = true; LOG.log(Level.WARNING, "Telemetry disabled after I/O error", error); }
                finally { WRITE_PENDING.set(false); }
            });
        }
        // Drop rather than mix intervals across mode changes when the bounded writer is busy.
        frames = ticks = frameWall = frameCpu = 0; interval = now;
    }
}
