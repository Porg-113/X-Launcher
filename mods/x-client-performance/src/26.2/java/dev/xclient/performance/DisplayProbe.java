package dev.xclient.performance;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.PointerBuffer;
import org.lwjgl.glfw.GLFW;
import org.lwjgl.glfw.GLFWVidMode;

/** Native calls run exclusively on the game/render thread, at most four times/s when stationary. */
public final class DisplayProbe {
    private static final int[] X = new int[1], Y = new int[1];
    private static long selected;
    private static double hz;

    public static void update(Window window) {
        long handle = window.handle();
        selected = GLFW.glfwGetWindowMonitor(handle);
        if (selected == 0) {
            PointerBuffer monitors = GLFW.glfwGetMonitors();
            long bestOverlap = -1, bestDistance = Long.MAX_VALUE;
            if (monitors != null) for (int index = monitors.position(); index < monitors.limit(); index++) {
                long candidate = monitors.get(index);
                GLFWVidMode mode = GLFW.glfwGetVideoMode(candidate);
                if (mode == null) continue;
                GLFW.glfwGetMonitorPos(candidate, X, Y);
                long overlap = MonitorGeometry.overlap(window.getX(), window.getY(), window.getScreenWidth(), window.getScreenHeight(), X[0], Y[0], mode.width(), mode.height());
                long distance = MonitorGeometry.distanceSquared(window.getX(), window.getY(), window.getScreenWidth(), window.getScreenHeight(), X[0], Y[0], mode.width(), mode.height());
                if (overlap > bestOverlap || (overlap == bestOverlap && distance < bestDistance)) {
                    selected = candidate; bestOverlap = overlap; bestDistance = distance;
                }
            }
        }
        GLFWVidMode mode = selected == 0 ? null : GLFW.glfwGetVideoMode(selected);
        hz = mode == null ? 0 : mode.refreshRate();
    }
    public static double refreshRate() { return hz; }
    public static long monitorId() { return selected; }
}
