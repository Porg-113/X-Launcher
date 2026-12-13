package dev.xlauncher.client.mixin;

import com.mojang.blaze3d.vertex.PoseStack;
import dev.xlauncher.client.XLauncherMenuClient;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.ScreenEffectRenderer;
import net.minecraft.client.renderer.SubmitNodeCollector;
import net.minecraft.client.renderer.state.level.PlayerRenderState;
import net.minecraft.client.renderer.texture.TextureAtlasSprite;
import net.minecraft.world.level.material.FogType;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ScreenEffectRenderer.class)
public abstract class XLauncherLiquidOverlayMixin {
  @Inject(method = "submitWater", at = @At("HEAD"), cancellable = true)
  private static void xclient$clearWater(PlayerRenderState.WaterOverlay water, PoseStack pose,
      SubmitNodeCollector collector, CallbackInfo callback) {
    if (XLauncherMenuClient.isModuleEnabled("liquid")) callback.cancel();
  }

  @Inject(method = "submitFire", at = @At("HEAD"), cancellable = true)
  private static void xclient$clearLavaFire(PoseStack pose, SubmitNodeCollector collector,
      TextureAtlasSprite sprite, CallbackInfo callback) {
    if (XLauncherMenuClient.isModuleEnabled("liquid")
        && Minecraft.getInstance().gameRenderer.mainCamera().getFluidInCamera() == FogType.LAVA) {
      callback.cancel();
    }
  }
}
