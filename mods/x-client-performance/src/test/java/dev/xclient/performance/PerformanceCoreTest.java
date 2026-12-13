package dev.xclient.performance;

public final class PerformanceCoreTest {
    private static int assertions;
    private static void check(boolean value, String message) {
        assertions++;
        if (!value) throw new AssertionError(message);
    }
    public static void main(String[] args) {
        for (double hz : new double[] { 60, 75, 120, 144, 165, 240, 360, 59.94, 1000 }) {
            FrameSchedule schedule = new FrameSchedule();
            schedule.setRefreshRate(hz);
            check(schedule.admit(0, true), "first frame " + hz);
            long period = schedule.periodNanos();
            check(!schedule.admit(period - 1, true), "no extra frame " + hz);
            check(schedule.admit(period, true), "frame due " + hz);
            check(!schedule.admit(period, true), "no duplicate " + hz);
            check(schedule.admit(period * 100, true), "recover from stall " + hz);
            check(!schedule.admit(period * 100 + 1, true), "no catch-up burst " + hz);
            long now = period * 100 + 1;
            for (int tick = 0; tick < 100; tick++) {
                // Work admission never owns the clock or decides whether simulation ticks run.
                check(schedule.remaining(now) >= 0, "non-negative wait");
                now += 50_000_000L;
                schedule.admit(now, true);
            }
            schedule.reset();
            int rendered = 0;
            for (long time = 0; time < 1_000_000_000L; time += 10_000L) if (schedule.admit(time, true)) rendered++;
            check(rendered <= Math.ceil(hz), "refresh ceiling " + hz + ": " + rendered);
            check(rendered >= Math.floor(hz * 0.99), "do not halve high refresh " + hz);
        }
        FrameSchedule schedule = new FrameSchedule();
        for (double hz : new double[] {60, 75, 120, 144, 165, 240, 360}) {
            schedule.setRefreshRate(hz);
            int swaps = 0;
            // Render cadence and monitor cadence need not divide each other.
            for (long time = 0; time < 10_000_000_000L; time += 1_234_567L)
                if (schedule.admitPresentation(time)) swaps++;
            check(Math.abs(swaps - hz * 10) <= 1, "presentation jitter preserves refresh cadence " + hz);
            check(schedule.admitPresentation(20_000_000_000L), "presentation recovers after long stall");
            check(!schedule.admitPresentation(20_000_000_001L), "no presentation catch-up burst");
        }
        schedule.reset();
        schedule.setRefreshRate(144);
        long period = schedule.periodNanos();
        check(schedule.admit(0, true), "jitter first frame");
        for (int frame = 1; frame <= 1440; frame++) {
            check(schedule.admit(frame * period + period / 8, true), "bounded wakeup jitter preserves phase");
            check(!schedule.admit(frame * period + period / 8, true), "jitter never creates duplicate frames");
        }
        for (double hz : new double[] { 0, -1, Double.NaN, Double.POSITIVE_INFINITY, 10001 }) {
            schedule.setRefreshRate(hz);
            check(schedule.admit(10, true) && schedule.admit(10, true), "unknown refresh fails open");
        }
        schedule.setRefreshRate(60);
        schedule.admit(10, true);
        schedule.setRefreshRate(360);
        check(schedule.admit(11, true), "monitor switch immediately re-arms");
        check(schedule.admit(11, false) && schedule.admit(11, false), "disabled means uncapped");
        check(schedule.admit(Long.MAX_VALUE - 1000, true), "timestamp overflow first");
        check(schedule.admit(Long.MIN_VALUE + 5_000_000, true), "timestamp overflow due");

        check(MonitorGeometry.overlap(-1000, 0, 1200, 600, -1920, 0, 1920, 1080) == 600000, "negative desktop overlap");
        check(MonitorGeometry.overlap(-1000, 0, 1200, 600, 0, 0, 2560, 1440) == 120000, "secondary overlap");
        check(MonitorGeometry.overlap(5000, 5000, 100, 100, 0, 0, 1920, 1080) == 0, "offscreen");
        check(MonitorGeometry.distanceSquared(5000, 0, 100, 100, 1920, 0, 1920, 1080)
            < MonitorGeometry.distanceSquared(5000, 0, 100, 100, 0, 0, 1920, 1080), "nearest monitor fallback");
        System.out.println("PASS: " + assertions + " scheduler and monitor geometry assertions");
    }
}
