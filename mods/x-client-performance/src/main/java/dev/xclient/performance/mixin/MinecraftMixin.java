package dev.xclient.performance.mixin;

import dev.xclient.performance.PerformanceClient;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(value = Minecraft.class, remap = false)
public abstract class MinecraftMixin {
    @Unique private boolean xperformance$regularFrame;
    @Unique private boolean xperformance$measuring;

    @Inject(method = "runTick(Z)V", at = @At(value = "INVOKE", target = "Lnet/minecraft/client/Minecraft;renderFrame(Z)V"))
    private void xperformance$regularCall(boolean tick, CallbackInfo ci) {
        xperformance$regularFrame = true;
        xperformance$measuring = false;
    }

    @Inject(method = "runTick(Z)V", at = @At(value = "INVOKE", target = "Lnet/minecraft/client/Minecraft;renderFrame(Z)V", shift = At.Shift.AFTER))
    private void xperformance$afterCall(boolean tick, CallbackInfo ci) {
        if (xperformance$measuring) PerformanceClient.frameEnded((Minecraft) (Object) this);
        xperformance$regularFrame = false;
        xperformance$measuring = false;
    }

    @Inject(method = "renderFrame(Z)V", at = @At("HEAD"), cancellable = true)
    private void xperformance$admit(boolean tick, CallbackInfo ci) {
        boolean regular = xperformance$regularFrame;
        xperformance$regularFrame = false;
        if (!regular) { PerformanceClient.auxiliaryFrame(); return; }
        if (!PerformanceClient.admit((Minecraft) (Object) this)) {
            xperformance$measuring = false;
            ci.cancel();
            return;
        }
        xperformance$measuring = true;
        PerformanceClient.frameStarted();
    }

    @Inject(method = "tick()V", at = @At("RETURN"))
    private void xperformance$tick(CallbackInfo ci) { PerformanceClient.ticked(); }

    @Inject(method = "close()V", at = @At("HEAD"))
    private void xperformance$close(CallbackInfo ci) { PerformanceClient.close(); }
}
