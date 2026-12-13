package dev.xclient.performance;

import java.util.function.Supplier;
import org.joml.Matrix4f;
import org.joml.Matrix4fc;
import org.joml.Vector3f;
import org.joml.Vector3fc;
import net.minecraft.client.resources.model.cuboid.ItemTransform;
import net.minecraft.world.phys.AABB;

/** Owned by one baked model, collected on resource reload. Never stores an entity or world. */
public final class ItemBoundsCache {
    private volatile Entry entry;

    public AABB find(Supplier<Vector3fc[]> extents, Matrix4fc matrix, ItemTransform transform) {
        Entry value = entry;
        return value != null && value.matches(extents, matrix, transform) ? value.bounds : null;
    }

    public void remember(Supplier<Vector3fc[]> extents, Matrix4fc matrix, ItemTransform transform, AABB bounds) {
        // Immutable publication also makes parallel readers safe. Allocations occur on cache misses only.
        if (find(extents, matrix, transform) == null) entry = new Entry(extents, matrix, transform, bounds);
    }

    private static final class Entry {
        final Supplier<Vector3fc[]> extents;
        final Matrix4f matrix;
        final Vector3f rotation, translation, scale;
        final AABB bounds;
        Entry(Supplier<Vector3fc[]> extents, Matrix4fc matrix, ItemTransform transform, AABB bounds) {
            this.extents = extents;
            this.matrix = new Matrix4f(matrix);
            rotation = new Vector3f(transform.rotation());
            translation = new Vector3f(transform.translation());
            scale = new Vector3f(transform.scale());
            this.bounds = bounds;
        }
        boolean matches(Supplier<Vector3fc[]> extents, Matrix4fc matrix, ItemTransform transform) {
            return this.extents == extents && this.matrix.equals(matrix)
                && rotation.equals(transform.rotation()) && translation.equals(transform.translation())
                && scale.equals(transform.scale());
        }
    }
}
