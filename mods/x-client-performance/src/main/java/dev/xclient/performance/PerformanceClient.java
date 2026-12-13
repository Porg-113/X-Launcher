package dev.xclient.performance;

import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;
import com.mojang.blaze3d.platform.Window;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import java.util.concurrent.locks.LockSupport;

public final class PerformanceClient implements ClientModInitializer {
    private static final Logger LOG = LoggerFactory.getLogger("X-Client Performance");
    private static final FrameSchedule SCHEDULE = new FrameSchedule();
    private static final FrameSchedule PRESENT_SCHEDULE = new FrameSchedule();
    private static Settings settings;
    private static Telemetry telemetry;
    private static long started, lastProbe;
    private static int lastX, lastY, lastW, lastH;
    private static boolean haveGeometry, failed, measuring;
    private static boolean lastEnabled;
    private static boolean benchmarkStarted;
    private static double hz;
    private static boolean optimizing;
    private static boolean optimizingFrame;
    private static boolean activeFrame;
    private static long monitor;

    @Override public void onInitializeClient() {
        settings = Settings.load();
        started = System.nanoTime();
        if (settings.telemetry) telemetry = new Telemetry(FabricLoader.getInstance().getGameDir().resolve("logs"), started);
        LOG.info("X-Client Performance loaded; enabled={}, optional monitor sync={}, item bounds cache={}", settings.enabled, settings.monitorSync, settings.itemBoundsCache);
    }

    /** Called only for the regular runTick -> renderFrame call, after game ticks and input. */
    public static boolean admit(Minecraft client) {
        optimizingFrame = false;
        if (settings == null || failed) return true;
        long now = System.nanoTime();
        try {
            Window window = client.getWindow();
            int x = window.getX(), y = window.getY(), w = window.getScreenWidth(), h = window.getScreenHeight();
            boolean changed = !haveGeometry || x != lastX || y != lastY || w != lastW || h != lastH;
            if (changed || now - lastProbe >= 250_000_000L) {
                DisplayProbe.update(window);
                hz = DisplayProbe.refreshRate();
                monitor = DisplayProbe.monitorId();
                SCHEDULE.setRefreshRate(hz);
                PRESENT_SCHEDULE.setRefreshRate(hz);
                lastProbe = now;
                lastX = x; lastY = y; lastW = w; lastH = h;
                haveGeometry = true;
            }
            // Loading/reload frames must always run, including fullscreen/swapchain maintenance.
            if (!client.isGameLoadFinished() || GameAccess.hasOverlay(client)) {
                SCHEDULE.reset();
                return true;
            }
            if (!benchmarkStarted) { started = now; benchmarkStarted = true; }
            boolean enabled = settings.enabled;
            if (settings.benchmark) {
                // First phase observes vanilla. Thereafter alternate without editing settings or ticking rules.
                enabled = ((now - started) / (settings.benchmarkPhaseSeconds * 1_000_000_000L) & 1) != 0;
            }
            if (enabled != lastEnabled || changed) { SCHEDULE.reset(); PRESENT_SCHEDULE.reset(); }
            lastEnabled = enabled;
            optimizing = enabled && settings.itemBoundsCache;
            optimizingFrame = enabled;
            if (telemetry != null) {
                telemetry.state(now, enabled ? (settings.monitorSync ? "monitor" : "throughput") : "observe", hz, monitor);
                telemetry.flushIfDue(now);
            }
            boolean admitted = SCHEDULE.admit(now, enabled && settings.monitorSync);
            if (telemetry != null) telemetry.attempted(admitted);
            if (!admitted) {
                // Yield briefly rather than hot-spinning or sleeping for a complete refresh interval.
                // The outer loop continues polling events and processing game ticks at <=1 ms intervals.
                long remaining = SCHEDULE.remaining(now);
                if (remaining > 0 && !Thread.currentThread().isInterrupted())
                    LockSupport.parkNanos(Math.min(remaining, 1_000_000L));
            }
            return admitted;
        } catch (RuntimeException | LinkageError error) {
            failed = true;
            SCHEDULE.reset();
            LOG.error("Monitor scheduling disabled; continuing with vanilla rendering", error);
            return true;
        }
    }

    public static void frameStarted() {
        activeFrame = true;
        measuring = telemetry != null;
        if (measuring) telemetry.begin(System.nanoTime());
    }
    public static void frameEnded(Minecraft client) {
        if (measuring && telemetry != null) telemetry.end(System.nanoTime(), client.getGpuUtilization());
        measuring = false;
        activeFrame = false;
    }
    public static void presented() { if (measuring && telemetry != null) telemetry.present(); }
    public static boolean optimizeItemBounds() { return optimizing; }
    public static void auxiliaryFrame() { optimizingFrame = false; PRESENT_SCHEDULE.reset(); }
    /** Only the native OpenGL swap is decoupled. Frontend acquire/blit/present cleanup always executes. */
    public static boolean allowNativeSwap() {
        if (!activeFrame || !optimizingFrame || settings == null || !settings.decouplePresentation
            || settings.monitorSync || Minecraft.getInstance().options.enableVsync().get()) return true;
        boolean due = PRESENT_SCHEDULE.admitPresentation(System.nanoTime());
        if (!due && telemetry != null) telemetry.skippedSwap();
        return due;
    }
    public static void nativeSwapped() { if (measuring && telemetry != null) telemetry.nativeSwap(); }
    public static void itemBounds(boolean hit) { if (telemetry != null) telemetry.itemBounds(hit); }
    public static void ticked() { if (telemetry != null) telemetry.tick(); }
    public static void close() { if (telemetry != null) telemetry.flush(System.nanoTime()); }
}
