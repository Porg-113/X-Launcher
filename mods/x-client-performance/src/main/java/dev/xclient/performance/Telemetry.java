package dev.xclient.performance;

import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import net.minecraft.util.Util;
import org.slf4j.LoggerFactory;

/** Counters live on the render thread. Only immutable CSV rows cross to Minecraft's I/O pool. */
public final class Telemetry {
    private final ThreadMXBean threads = ManagementFactory.getThreadMXBean();
    private final boolean cpuSupported;
    private final AtomicBoolean writePending = new AtomicBoolean();
    private final Path file;
    private long frameStart, cpuStart, frameWall, frameCpu, rendered, attempted, skipped, presents, ticks;
    private long intervalStart, lastCpu, lastCpuTime;
    private long itemBoundsHits, itemBoundsMisses;
    private long nativeSwaps, skippedSwaps;
    private double gpuRatio = Double.NaN;
    private boolean initialized;
    private volatile boolean writeFailed;
    private String mode = "";
    private double refreshRate;
    private long monitor;

    public Telemetry(Path directory, long now) {
        file = directory.resolve("x-client-performance-" + System.currentTimeMillis() + ".csv");
        boolean supported = threads.isCurrentThreadCpuTimeSupported();
        try {
            if (supported && !threads.isThreadCpuTimeEnabled()) threads.setThreadCpuTimeEnabled(true);
        } catch (RuntimeException error) { supported = false; }
        cpuSupported = supported;
        intervalStart = now;
    }

    public void state(long now, String nextMode, double nextHz, long nextMonitor) {
        if (!mode.equals(nextMode) || refreshRate != nextHz || monitor != nextMonitor) {
            flush(now);
            mode = nextMode;
            refreshRate = nextHz;
            monitor = nextMonitor;
            // Never blend two modes/displays if the single queued write is still pending.
            intervalStart = now;
            frameWall = frameCpu = rendered = attempted = skipped = presents = ticks = 0;
            itemBoundsHits = itemBoundsMisses = 0;
            nativeSwaps = skippedSwaps = 0;
            lastCpu = cpuNow();
            lastCpuTime = now;
        }
    }

    public void attempted(boolean admitted) { attempted++; if (!admitted) skipped++; }
    public void tick() { ticks++; }
    public void present() { presents++; }
    public void itemBounds(boolean hit) { if (hit) itemBoundsHits++; else itemBoundsMisses++; }
    public void nativeSwap() { nativeSwaps++; }
    public void skippedSwap() { skippedSwaps++; }
    public void begin(long now) { frameStart = now; cpuStart = cpuNow(); }
    public void end(long now, double minecraftGpuRatio) {
        rendered++;
        frameWall += Math.max(0, now - frameStart);
        if (cpuSupported) frameCpu += Math.max(0, cpuNow() - cpuStart);
        gpuRatio = Double.isFinite(minecraftGpuRatio) && minecraftGpuRatio > 0 ? minecraftGpuRatio : Double.NaN;
    }

    private long cpuNow() { return cpuSupported ? threads.getCurrentThreadCpuTime() : 0; }

    public void flushIfDue(long now) { if (now - intervalStart >= 5_000_000_000L) flush(now); }

    public void flush(long now) {
        if (mode.isEmpty() || now <= intervalStart) { intervalStart = now; return; }
        // Bound the output queue to one write, even on a stalled disk. Counters keep accumulating.
        if (writeFailed || !writePending.compareAndSet(false, true)) return;
        long cpu = cpuNow();
        double seconds = (now - intervalStart) / 1_000_000_000.0;
        String row = String.format(Locale.ROOT,
            "%d,%s,%.6f,%.6f,%d,%d,%d,%d,%d,%d,%.6f,%s,%s,%s,%.6f,unavailable,unavailable,%d,%d,%d,%d%n",
            now, mode, seconds, refreshRate, monitor, attempted, rendered, skipped, presents, ticks,
            rendered == 0 ? 0 : frameWall / 1_000_000.0 / rendered,
            cpuSupported && rendered > 0 ? Double.toString(frameCpu / 1_000_000.0 / rendered) : "unavailable",
            cpuSupported && initialized && now > lastCpuTime ? Double.toString(100.0 * Math.max(0, cpu - lastCpu) / (now - lastCpuTime)) : "unavailable",
            Double.isFinite(gpuRatio) ? Double.toString(gpuRatio) : "unavailable",
            presents / seconds, itemBoundsHits, itemBoundsMisses, nativeSwaps, skippedSwaps);
        boolean header = !initialized;
        initialized = true;
        lastCpu = cpu;
        lastCpuTime = now;
        intervalStart = now;
        frameWall = frameCpu = rendered = attempted = skipped = presents = ticks = 0;
        itemBoundsHits = itemBoundsMisses = 0;
        nativeSwaps = skippedSwaps = 0;
        try {
            Util.ioPool().execute(() -> {
                try {
                    Files.createDirectories(file.getParent());
                    String heading = header ? "monotonic_ns,mode,interval_s,monitor_hz,monitor_id,render_attempts,render_calls,skipped_not_due,present_calls,client_ticks,frame_wall_ms,render_thread_cpu_ms_per_frame,render_thread_cpu_percent,minecraft_gpu_frame_ratio_percent,present_calls_per_second,hardware_gpu_utilization_percent,physically_displayed_frames,item_bounds_cache_hits,item_bounds_cache_misses,native_swap_calls,skipped_native_swaps\n" : "";
                    Files.writeString(file, heading + row, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                } catch (Exception error) {
                    writeFailed = true;
                    LoggerFactory.getLogger("X-Client Performance").warn("Telemetry write failed", error);
                } finally { writePending.set(false); }
            });
        } catch (RuntimeException error) {
            writePending.set(false);
            writeFailed = true;
            LoggerFactory.getLogger("X-Client Performance").warn("Telemetry disabled: I/O executor unavailable", error);
        }
    }
}
