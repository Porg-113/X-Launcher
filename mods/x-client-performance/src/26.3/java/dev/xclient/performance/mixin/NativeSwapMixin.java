package dev.xclient.performance.mixin;

import dev.xclient.performance.PerformanceClient;
import org.lwjgl.sdl.SDLVideo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

@Mixin(targets = "com.mojang.renderpearl.backend.opengl.GlSurface", remap = false)
public abstract class NativeSwapMixin {
    @Redirect(method = "present", at = @At(value = "INVOKE", target = "Lorg/lwjgl/sdl/SDLVideo;SDL_GL_SwapWindow(J)Z"))
    private boolean xclient$swap(long window) {
        if (!PerformanceClient.allowNativeSwap()) return true;
        boolean success = SDLVideo.SDL_GL_SwapWindow(window);
        if (success) PerformanceClient.nativeSwapped();
        return success;
    }
}
