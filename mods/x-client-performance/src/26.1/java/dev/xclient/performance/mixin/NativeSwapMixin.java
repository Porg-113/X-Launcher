package dev.xclient.performance.mixin;

import dev.xclient.performance.PerformanceClient;
import org.lwjgl.glfw.GLFW;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

@Mixin(targets = "com.mojang.blaze3d.opengl.GlDevice", remap = false)
public abstract class NativeSwapMixin {
    @Redirect(method = "presentFrame", at = @At(value = "INVOKE", target = "Lorg/lwjgl/glfw/GLFW;glfwSwapBuffers(J)V"))
    private void xclient$swap(long window) {
        if (PerformanceClient.allowNativeSwap()) { GLFW.glfwSwapBuffers(window); PerformanceClient.nativeSwapped(); }
    }
}
