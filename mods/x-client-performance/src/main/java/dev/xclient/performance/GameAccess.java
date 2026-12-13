package dev.xclient.performance;
import net.minecraft.client.Minecraft;

public final class GameAccess {
    private GameAccess() {}
    public static boolean hasOverlay(Minecraft client) { return client.gui.overlay() != null; }
}
