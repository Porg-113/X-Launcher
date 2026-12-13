package dev.xclient.performance;

/** Render-thread confined. No sleeping, game ticks, allocations, or graphics API calls. */
public final class FrameSchedule {
    private long period;
    private long next;
    private boolean armed;

    public boolean setRefreshRate(double hz) {
        // Unknown rates fail open. Never invent a 60 Hz fallback.
        long replacement = Double.isFinite(hz) && hz >= 1.0 && hz <= 10000.0
            ? Math.max(1L, (long) Math.ceil(1_000_000_000.0 / hz)) : 0;
        if (replacement == period) return false;
        period = replacement;
        reset();
        return true;
    }

    public boolean admit(long now, boolean enabled) {
        if (!enabled || period == 0) {
            reset();
            return true;
        }
        if (armed && now - next < 0) return false;
        // Keep phase through small OS wakeup jitter so lateness does not accumulate into
        // a persistent lower rate. Rebase after a slow frame; never drain missed frames.
        next = armed && now - next < period / 4 ? next + period : now + period;
        armed = true;
        return true;
    }

    public long remaining(long now) {
        return armed ? Math.max(0, next - now) : 0;
    }

    /** Preserve display phase through render-time jitter, without presenting catch-up frames. */
    public boolean admitPresentation(long now) {
        if (period == 0) { reset(); return true; }
        if (armed && now - next < 0) return false;
        next = armed && now - next < period ? next + period : now + period;
        armed = true;
        return true;
    }

    public void reset() { armed = false; }
    public long periodNanos() { return period; }
}
