package dev.xlauncher.client.freecam.config;

import dev.xlauncher.client.freecam.Freecam;
import dev.xlauncher.client.freecam.config.model.FlightMode;
import net.minecraft.world.level.block.Block;

/** X Client settings adapter for the copied Freecam camera and mixins. */
public final class ModConfig {
    private static final ModConfig INSTANCE = new ModConfig();
    public static ModConfig get() { return INSTANCE; }
    public FlightMode getFlightMode() { return FlightMode.DEFAULT; }
    public double getHorizontalSpeed() { return Freecam.speed; }
    public double getVerticalSpeed() { return Freecam.speed; }
    public boolean ignoreAllCollision() { return true; }
    public boolean ignoreCollisionWith(Block block) { return true; }
    public boolean shouldFreezePlayer() { return false; }
    public boolean allowInteractionsFromPlayer() { return false; }
    public boolean shouldPreventInteractions() { return true; }
    public boolean shouldHideSubmersionFog() { return true; }
    public boolean shouldHideHand() { return true; }
}
