package dev.xclient.performance;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.sdl.SDLVideo;
import org.lwjgl.sdl.SDL_DisplayMode;

public final class DisplayProbe {
    private static long selected;
    private static double hz;

    public static void update(Window window) {
        int display = SDLVideo.SDL_GetDisplayForWindow(window.handle());
        selected = Integer.toUnsignedLong(display);
        // Query the current native mode every time: no stale cached desktop/fullscreen preference.
        SDL_DisplayMode mode = display == 0 ? null : SDLVideo.SDL_GetCurrentDisplayMode(display);
        if (mode == null) { hz = 0; return; }
        int numerator = mode.refresh_rate_numerator(), denominator = mode.refresh_rate_denominator();
        hz = numerator > 0 && denominator > 0 ? (double) numerator / denominator : mode.refresh_rate();
    }
    public static double refreshRate() { return hz; }
    public static long monitorId() { return selected; }
}
