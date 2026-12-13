package dev.xclient.performance.mixin;

import dev.xclient.performance.*;
import net.minecraft.client.renderer.item.CuboidItemModelWrapper;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.client.renderer.item.ItemModelResolver;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.entity.ItemOwner;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(value = CuboidItemModelWrapper.class, remap = false)
public abstract class ItemModelBoundsMixin implements ItemBoundsOwner {
    @Unique private final ItemBoundsCache xclient$bounds = new ItemBoundsCache();
    @Override public ItemBoundsCache xclient$boundsCache() { return xclient$bounds; }

    @Inject(method = "update", at = @At("RETURN"))
    private void xclient$candidate(ItemStackRenderState state, ItemStack stack, ItemModelResolver resolver,
        ItemDisplayContext context, ClientLevel level, ItemOwner owner, int seed, CallbackInfo ci) {
        if (context == ItemDisplayContext.GROUND && PerformanceClient.optimizeItemBounds())
            ((ItemBoundsCandidate) state).xclient$boundsCandidate(this);
    }
}
