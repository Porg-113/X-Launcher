package dev.xclient.performance.mixin;

import dev.xclient.performance.*;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.phys.AABB;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.objectweb.asm.Opcodes;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(value = ItemStackRenderState.class, remap = false)
public abstract class ItemStackBoundsMixin implements ItemBoundsCandidate {
    @Shadow private int activeLayerCount;
    @Shadow private boolean animated;
    @Shadow private AABB cachedModelBoundingBox;
    @Shadow ItemDisplayContext displayContext;
    @Shadow private ItemStackRenderState.LayerRenderState[] layers;
    @Unique private ItemBoundsOwner xclient$candidate;
    @Unique private boolean xclient$cacheMiss;

    @Override public void xclient$boundsCandidate(ItemBoundsOwner owner) {
        xclient$candidate = activeLayerCount == 1 && !animated ? owner : null;
    }

    @Inject(method = {"clear", "setAnimated"}, at = @At("HEAD"))
    private void xclient$invalidate(CallbackInfo ci) { xclient$candidate = null; xclient$cacheMiss = false; }

    @Inject(method = "newLayer", at = @At("HEAD"))
    private void xclient$newLayer(CallbackInfoReturnable<ItemStackRenderState.LayerRenderState> ci) {
        xclient$candidate = null; xclient$cacheMiss = false;
    }

    @Inject(method = "getModelBoundingBox", at = @At("HEAD"))
    private void xclient$reuse(CallbackInfoReturnable<AABB> ci) {
        xclient$cacheMiss = false;
        if (cachedModelBoundingBox != null || xclient$candidate == null || !PerformanceClient.optimizeItemBounds()
            || activeLayerCount != 1 || animated || displayContext != ItemDisplayContext.GROUND) return;
        ItemLayerAccess layer = (ItemLayerAccess) layers[0];
        if (layer.xclient$specialRenderer() != null) return;
        AABB bounds = xclient$candidate.xclient$boundsCache().find(layer.xclient$extents(), layer.xclient$matrix(), layer.xclient$transform());
        PerformanceClient.itemBounds(bounds != null);
        if (bounds != null) cachedModelBoundingBox = bounds;
        else xclient$cacheMiss = true;
    }

    // Only runs when vanilla actually computes a new box. A RETURN callback would allocate
    // a CallbackInfoReturnable even on cache hits (24 bytes per lookup in the allocation probe).
    @Redirect(method = "getModelBoundingBox", at = @At(value = "FIELD",
        target = "Lnet/minecraft/client/renderer/item/ItemStackRenderState;cachedModelBoundingBox:Lnet/minecraft/world/phys/AABB;",
        opcode = Opcodes.PUTFIELD))
    private void xclient$remember(ItemStackRenderState state, AABB bounds) {
        cachedModelBoundingBox = bounds;
        if (!xclient$cacheMiss || xclient$candidate == null) return;
        xclient$cacheMiss = false;
        ItemLayerAccess layer = (ItemLayerAccess) layers[0];
        xclient$candidate.xclient$boundsCache().remember(layer.xclient$extents(), layer.xclient$matrix(), layer.xclient$transform(), bounds);
    }
}
