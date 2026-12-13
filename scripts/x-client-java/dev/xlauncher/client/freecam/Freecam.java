// Camera lifecycle adapted from MinecraftFreecam/Freecam v1.5.1 (MIT).
// See Freecam.LICENSE. X Client owns module settings and activation.
package dev.xlauncher.client.freecam;

import dev.xlauncher.client.freecam.util.FreeCamera;
import dev.xlauncher.client.freecam.util.FreecamPosition;
import net.minecraft.client.CameraType;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.ClientInput;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.entity.player.Input;

public final class Freecam {
    public static final Minecraft MC = Minecraft.getInstance();
    public static double speed = 1.0;
    private static FreeCamera camera;
    private static LocalPlayer owner;
    private static ClientLevel level;
    private static ClientInput playerInput;
    private static ClientInput dummyInput;
    private static CameraType rememberedF5;
    private static boolean rememberedSmartCull;
    private static boolean cameraInputEnabled = true;

    public static boolean isEnabled() { return camera != null; }
    public static boolean isPlayerControlEnabled() { return false; }
    public static FreeCamera getFreeCamera() { return camera; }
    public static boolean canControlCamera() { return cameraInputEnabled; }
    public static void setCameraInputEnabled(boolean enabled) { cameraInputEnabled = enabled; }

    public static void update(boolean requested, double configuredSpeed) {
        speed = configuredSpeed;
        if (camera != null && (MC.player != owner || MC.level != level || owner.isRemoved())) {
            onDisconnect();
        }
        if (!requested || MC.player == null || MC.level == null) {
            onDisconnect();
        } else if (camera == null) {
            cameraInputEnabled = true;
            owner = MC.player;
            level = MC.level;
            rememberedF5 = MC.options.getCameraType();
            rememberedSmartCull = MC.smartCull;
            MC.smartCull = false;
            playerInput = owner.input;
            dummyInput = new ClientInput();
            // Same dummy-input strategy as the original mod: camera keys never
            // replace the real player's input or outgoing position.
            dummyInput.keyPresses = new Input(false, false, false, false, false,
                    playerInput.keyPresses.shift(), false);
            owner.input = dummyInput;
            camera = new FreeCamera(-420, () -> cameraInputEnabled && MC.gui.screen() == null && !MC.isPaused());
            camera.copyPosition(owner);
            camera.applyPerspective(dev.xlauncher.client.freecam.config.model.Perspective.FIRST_PERSON, false);
            camera.spawn();
            MC.options.setCameraType(CameraType.FIRST_PERSON);
            MC.setCameraEntity(camera);
        }
    }

    public static void preTick(Minecraft client) {
        if (camera == null) return;
        if (client.player != owner || client.level != level || owner.isRemoved()) {
            onDisconnect();
            return;
        }
        owner.input = dummyInput;
    }

    public static void onDisconnect() {
        if (camera == null) return;
        FreeCamera previousCamera = camera;
        camera = null;
        cameraInputEnabled = true;
        // Teleport/camera packets may have changed the active camera or input
        // reference. Always hand both back to the original player on exit.
        MC.setCameraEntity(MC.player);
        if (owner != null && playerInput != null) owner.input = playerInput;
        previousCamera.despawn();
        MC.smartCull = rememberedSmartCull;
        if (rememberedF5 != null) MC.options.setCameraType(rememberedF5);
        owner = null;
        level = null;
        playerInput = null;
        dummyInput = null;
        rememberedF5 = null;
    }
}
