package dev.xclient.probe;

import dev.xclient.performance.PerformanceClient;
import dev.xclient.performance.mixin.ItemLayerAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.AABB;
import java.lang.reflect.Field;
import java.util.Arrays;
import java.util.Locale;

/** Test fixture only: real loaded item models and transformed classes, never shipped. */
public final class ItemBoundsProbe {
    private static volatile double sink;
    public static void run(Minecraft client) throws Exception {
        int items = 0, mobs = 0;
        for (var entity : client.level.entitiesForRendering()) {
            if (entity instanceof net.minecraft.world.entity.item.ItemEntity) items++;
            if (entity instanceof net.minecraft.world.entity.monster.zombie.Zombie) mobs++;
        }
        java.nio.file.Files.writeString(client.gameDirectory.toPath().resolve("scene.txt"), "items=" + items + "\nmobs=" + mobs + "\nplayer=" + client.player.position());
        if (items < 150 || mobs < 30) throw new AssertionError("World fixture missing entities: " + items + "/" + mobs);
        Object target;
        try { target = client.gameRenderer.getClass().getMethod("mainRenderTarget").invoke(client.gameRenderer); }
        catch (NoSuchMethodException early) { target = client.getClass().getMethod("getMainRenderTarget").invoke(client); }
        net.minecraft.client.Screenshot.grab(client.gameDirectory, "world.png", (com.mojang.blaze3d.pipeline.RenderTarget) target, 1, message -> {});
        Field enabled = PerformanceClient.class.getDeclaredField("optimizing"); enabled.setAccessible(true);
        Field box = ItemStackRenderState.class.getDeclaredField("cachedModelBoundingBox"); box.setAccessible(true);
        Field layers = ItemStackRenderState.class.getDeclaredField("layers"); layers.setAccessible(true);
        boolean previous = enabled.getBoolean(null);
        try {
            enabled.setBoolean(null, true);
            ItemStackRenderState state = new ItemStackRenderState();
            for (var item : new net.minecraft.world.item.Item[] { Items.STONE, Items.DIAMOND, Items.OAK_SAPLING, Items.TORCH, Items.DIAMOND_SWORD }) {
                client.getItemModelResolver().updateForTopItem(state, new ItemStack(item), ItemDisplayContext.GROUND, null, null, 0);
                compare(state, enabled, box);
                ItemLayerAccess layer = (ItemLayerAccess) ((Object[])layers.get(state))[0];
                // Another mod changing geometry must miss the old cache, including in-place matrix edits.
                layer.xclient$matrix().translate(0.125f, -0.5f, 0.25f);
                compare(state, enabled, box);
                state.newLayer(); // Composite models must use the complete vanilla calculation.
                compare(state, enabled, box);
                state.setAnimated();
                compare(state, enabled, box);
            }
            client.getItemModelResolver().updateForTopItem(state, new ItemStack(Items.STONE), ItemDisplayContext.GUI, null, null, 0);
            compare(state, enabled, box);
            state.clear(); compare(state, enabled, box);
            client.getItemModelResolver().updateForTopItem(state, new ItemStack(Items.STONE), ItemDisplayContext.GROUND, null, null, 0);
            // Alternating order, repeated samples, consume results to prevent dead-code elimination.
            for (int i = 0; i < 4; i++) { sample(state, enabled, box, false); sample(state, enabled, box, true); }
            long[] vanilla = new long[12], cached = new long[12];
            for (int i = 0; i < vanilla.length; i++) {
                if ((i & 1) == 0) { vanilla[i] = sample(state, enabled, box, false); cached[i] = sample(state, enabled, box, true); }
                else { cached[i] = sample(state, enabled, box, true); vanilla[i] = sample(state, enabled, box, false); }
            }
            Arrays.sort(vanilla); Arrays.sort(cached);
            double baseline = (vanilla[5] + vanilla[6]) / 2.0 / 30000;
            double optimized = (cached[5] + cached[6]) / 2.0 / 30000;
            String result = String.format(Locale.ROOT, "vanilla_ns_per_bounds=%.3f\ncached_ns_per_bounds=%.3f\nspeedup=%.3f\n", baseline, optimized, baseline / optimized);
            var threads = (com.sun.management.ThreadMXBean) java.lang.management.ManagementFactory.getThreadMXBean();
            if (threads.isThreadAllocatedMemorySupported()) {
                threads.setThreadAllocatedMemoryEnabled(true);
                long id = Thread.currentThread().threadId();
                long allocated = threads.getThreadAllocatedBytes(id);
                sample(state, enabled, box, false);
                double baselineBytes = (threads.getThreadAllocatedBytes(id) - allocated) / 30000.0;
                allocated = threads.getThreadAllocatedBytes(id);
                sample(state, enabled, box, true);
                double cachedBytes = (threads.getThreadAllocatedBytes(id) - allocated) / 30000.0;
                result += String.format(Locale.ROOT, "vanilla_bytes_per_bounds=%.3f\ncached_bytes_per_bounds=%.3f\n", baselineBytes, cachedBytes);
                if (cachedBytes >= baselineBytes) throw new AssertionError("Cache did not reduce allocation");
            }
            java.nio.file.Files.writeString(client.gameDirectory.toPath().resolve("item-bounds-probe.txt"), result);
            if (optimized >= baseline) throw new AssertionError("Cache has no measured benefit: " + result);
            java.nio.file.Files.writeString(client.gameDirectory.toPath().resolve("world-benchmark-start-ns.txt"), Long.toString(System.nanoTime()));
        } finally { enabled.setBoolean(null, previous); }
    }
    private static long sample(ItemStackRenderState state, Field enabled, Field box, boolean active) throws Exception {
        enabled.setBoolean(null, active);
        long started = System.nanoTime();
        double sum = 0;
        for (int i = 0; i < 30000; i++) { box.set(state, null); sum += state.getModelBoundingBox().minY; }
        sink = sum;
        return System.nanoTime() - started;
    }
    private static void compare(ItemStackRenderState state, Field enabled, Field box) throws Exception {
        enabled.setBoolean(null, false); box.set(state, null); AABB vanilla = state.getModelBoundingBox();
        enabled.setBoolean(null, true); box.set(state, null); AABB optimized = state.getModelBoundingBox();
        if (!vanilla.equals(optimized)) throw new AssertionError("Changed item bounds: " + vanilla + " vs " + optimized);
        box.set(state, null);
        if (!vanilla.equals(state.getModelBoundingBox())) throw new AssertionError("Wrong cache hit");
    }
}
