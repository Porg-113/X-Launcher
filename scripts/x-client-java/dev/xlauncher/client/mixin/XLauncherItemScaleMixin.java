package dev.xlauncher.client.mixin;

import com.mojang.blaze3d.vertex.PoseStack;
import dev.xlauncher.client.ItemScaleSettings;
import net.minecraft.client.renderer.FirstPersonHandsAndItemsRenderer;
import net.minecraft.client.renderer.SubmitNodeCollector;
import net.minecraft.client.renderer.state.level.PlayerRenderState;
import net.minecraft.client.renderer.state.level.FirstPersonHandsAndItemsRenderState;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(FirstPersonHandsAndItemsRenderer.class)
public abstract class XLauncherItemScaleMixin {
  // Run after the hand/use transforms and directly before submitting the held model.
  // Both hands use this path; inventory, dropped items and the bare arm stay vanilla.
  @Inject(method = "submitArmWithItem", at = @At(value = "INVOKE", target = "Lnet/minecraft/client/renderer/item/ItemStackRenderState;submit(Lcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/renderer/SubmitNodeCollector;III)V"))
  private void xclient$scaleItem(PlayerRenderState player, FirstPersonHandsAndItemsRenderState hands,
      float delta, float pitch, InteractionHand hand, float swing, ItemStack item, float height,
      PoseStack pose, SubmitNodeCollector collector, int light, CallbackInfo callback) {
    float scale = ItemScaleSettings.factor();
    if (scale == 1.0F) return;
    pose.pushPose();
    pose.scale(scale, scale, scale);
  }

  @Inject(method = "submitArmWithItem", at = @At(value = "INVOKE", target = "Lnet/minecraft/client/renderer/item/ItemStackRenderState;submit(Lcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/renderer/SubmitNodeCollector;III)V", shift = At.Shift.AFTER))
  private void xclient$restoreItem(PlayerRenderState player, FirstPersonHandsAndItemsRenderState hands,
      float delta, float pitch, InteractionHand hand, float swing, ItemStack item, float height,
      PoseStack pose, SubmitNodeCollector collector, int light, CallbackInfo callback) {
    if (ItemScaleSettings.factor() != 1.0F) pose.popPose();
  }

  @Inject(method = "renderMap", at = @At("HEAD"))
  private void xclient$scaleMap(PoseStack pose, SubmitNodeCollector collector, int light, ItemStack item,
      boolean mainHand, FirstPersonHandsAndItemsRenderState hands, CallbackInfo callback) {
    float scale = ItemScaleSettings.factor();
    if (scale == 1.0F) return;
    pose.pushPose();
    pose.scale(scale, scale, scale);
  }

  @Inject(method = "renderMap", at = @At("RETURN"))
  private void xclient$restoreMap(PoseStack pose, SubmitNodeCollector collector, int light, ItemStack item,
      boolean mainHand, FirstPersonHandsAndItemsRenderState hands, CallbackInfo callback) {
    if (ItemScaleSettings.factor() != 1.0F) pose.popPose();
  }
}
