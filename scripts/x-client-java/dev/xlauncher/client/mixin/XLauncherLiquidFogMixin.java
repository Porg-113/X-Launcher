package dev.xlauncher.client.mixin;

import dev.xlauncher.client.XLauncherMenuClient;
import net.minecraft.client.Camera;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.renderer.fog.FogData;
import net.minecraft.client.renderer.fog.FogRenderer;
import net.minecraft.world.level.material.FogType;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(FogRenderer.class)
public abstract class XLauncherLiquidFogMixin {
  @Inject(method = "setupFog", at = @At("RETURN"))
  private void xclient$clearLiquid(Camera camera, int distance, DeltaTracker delta, float darken,
      ClientLevel level, CallbackInfoReturnable<FogData> callback) {
    if (!XLauncherMenuClient.isModuleEnabled("liquid")) return;
    FogType fluid = camera.getFluidInCamera();
    if (fluid != FogType.WATER && fluid != FogType.LAVA) return;
    FogData fog = callback.getReturnValue();
    fog.environmentalStart = 1_000_000.0F;
    fog.environmentalEnd = 2_000_000.0F;
    fog.renderDistanceStart = 1_000_000.0F;
    fog.renderDistanceEnd = 2_000_000.0F;
    fog.skyEnd = 2_000_000.0F;
    fog.cloudEnd = 2_000_000.0F;
  }
}
