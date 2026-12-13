// Adapted from MinecraftFreecam/Freecam v1.5.1 (MIT); see Freecam.LICENSE.
package dev.xlauncher.client.freecam.mixins;

import dev.xlauncher.client.freecam.Freecam;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(Minecraft.class)
public class MinecraftMixin {
    @Inject(method = "startAttack", at = @At("HEAD"), cancellable = true)
    private void preventAttack(CallbackInfoReturnable<Boolean> ci) {
        if (Freecam.isEnabled()) ci.setReturnValue(false);
    }
    @Inject(method = {"continueAttack", "pickBlockOrEntity", "startUseItem"}, at = @At("HEAD"), cancellable = true)
    private void preventInteraction(CallbackInfo ci) {
        if (Freecam.isEnabled()) ci.cancel();
    }
    @Inject(method = "disconnect*", at = @At("HEAD"))
    private void disconnect(CallbackInfo ci) { Freecam.onDisconnect(); }
}
