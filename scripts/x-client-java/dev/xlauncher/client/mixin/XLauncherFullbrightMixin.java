package dev.xlauncher.client.mixin;

import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.renderpearl.api.textures.GpuTexture;
import dev.xlauncher.client.XLauncherMenuClient;
import net.minecraft.client.renderer.Lightmap;
import net.minecraft.client.renderer.state.LightmapRenderState;
import org.joml.Vector4f;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** White lightmap texels give every block/entity full RGB light, including light level zero. */
@Mixin(Lightmap.class)
public abstract class XLauncherFullbrightMixin {
  @Shadow private GpuTexture texture;
  @Unique private boolean xclient$wasFullbright;
  @Unique private GpuTexture xclient$fullbrightTexture;

  @Inject(method = "render", at = @At("HEAD"), cancellable = true)
  private void xclient$fullLight(LightmapRenderState state, CallbackInfo callback) {
    if (XLauncherMenuClient.shouldForceFullbright()) {
      // Vanilla is cancelled while enabled, so the white texture stays white.
      // Submit once per activation/texture to avoid an extra GPU submission every frame.
      if (!xclient$wasFullbright || xclient$fullbrightTexture != texture) {
        var encoder = RenderSystem.getDevice().createCommandEncoder();
        encoder.clearColorTexture(texture, new Vector4f(1, 1, 1, 1));
        encoder.submit();
        xclient$fullbrightTexture = texture;
      }
      xclient$wasFullbright = true;
      callback.cancel();
    } else if (xclient$wasFullbright) {
      // Rebuild vanilla lighting immediately when disabled, even if extraction was cached.
      state.needsUpdate = true;
      xclient$wasFullbright = false;
      xclient$fullbrightTexture = null;
    }
  }
}
