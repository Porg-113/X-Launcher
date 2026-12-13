package dev.xclient.performance.mixin;

import java.util.function.Supplier;
import org.joml.Matrix4f;
import org.joml.Vector3fc;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.client.resources.model.cuboid.ItemTransform;
import net.minecraft.client.renderer.special.SpecialModelRenderer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(value = ItemStackRenderState.LayerRenderState.class, remap = false)
public interface ItemLayerAccess {
    @Accessor("extents") Supplier<Vector3fc[]> xclient$extents();
    @Accessor("localTransform") Matrix4f xclient$matrix();
    @Accessor("itemTransform") ItemTransform xclient$transform();
    @Accessor("specialRenderer") SpecialModelRenderer<?> xclient$specialRenderer();
}
