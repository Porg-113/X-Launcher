package dev.xclient.performance;

import org.lwjgl.PointerBuffer;
import org.lwjgl.glfw.GLFW;
import org.lwjgl.glfw.GLFWVidMode;

/** GLFW 3 baseline API shared by every regular Fabric release from 1.14 onwards. */
public final class PortableDisplay {
    private static final int[] X = new int[1], Y = new int[1], W = new int[1], H = new int[1];
    private static final int[] MX = new int[1], MY = new int[1];
    private static long monitor;
    private static double hz;

    public static boolean update() {
        long window = GLFW.glfwGetCurrentContext();
        if (window == 0) { hz = 0; monitor = 0; return false; }
        GLFW.glfwGetWindowPos(window, X, Y);
        GLFW.glfwGetWindowSize(window, W, H);
        monitor = GLFW.glfwGetWindowMonitor(window);
        if (monitor == 0) {
            PointerBuffer monitors = GLFW.glfwGetMonitors();
            long bestOverlap = -1, bestDistance = Long.MAX_VALUE;
            if (monitors != null) for (int index = monitors.position(); index < monitors.limit(); index++) {
                long candidate = monitors.get(index);
                GLFWVidMode mode = GLFW.glfwGetVideoMode(candidate);
                if (mode == null) continue;
                GLFW.glfwGetMonitorPos(candidate, MX, MY);
                long overlap = MonitorGeometry.overlap(X[0], Y[0], W[0], H[0], MX[0], MY[0], mode.width(), mode.height());
                long distance = MonitorGeometry.distanceSquared(X[0], Y[0], W[0], H[0], MX[0], MY[0], mode.width(), mode.height());
                if (overlap > bestOverlap || (overlap == bestOverlap && distance < bestDistance)) {
                    monitor = candidate; bestOverlap = overlap; bestDistance = distance;
                }
            }
        }
        GLFWVidMode mode = monitor == 0 ? null : GLFW.glfwGetVideoMode(monitor);
        hz = mode == null ? 0 : mode.refreshRate();
        return hz > 0;
    }
    public static double refreshRate() { return hz; }
    public static long monitorId() { return monitor; }
}
