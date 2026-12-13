package dev.xclient.performance;

public final class MonitorGeometry {
    private MonitorGeometry() {}

    public static long overlap(int x, int y, int w, int h, int mx, int my, int mw, int mh) {
        long width = Math.max(0L, Math.min((long) x + w, (long) mx + mw) - Math.max(x, mx));
        long height = Math.max(0L, Math.min((long) y + h, (long) my + mh) - Math.max(y, my));
        return width * height;
    }

    public static long distanceSquared(int x, int y, int w, int h, int mx, int my, int mw, int mh) {
        // Distance from window centre to the monitor rectangle; includes negative desktops.
        double cx = x + w * 0.5, cy = y + h * 0.5;
        double dx = Math.max(Math.max(mx - cx, 0), cx - ((long) mx + mw));
        double dy = Math.max(Math.max(my - cy, 0), cy - ((long) my + mh));
        return (long) Math.min(Long.MAX_VALUE, dx * dx + dy * dy);
    }
}
