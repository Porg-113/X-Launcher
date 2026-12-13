package dev.xclient.performance;

import java.io.InputStream;
import java.util.jar.JarFile;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.tree.*;

public final class BytecodeTest {
    private static void require(boolean value, String message) { if (!value) throw new AssertionError(message); }
    private static ClassNode read(JarFile jar, String name) throws Exception {
        try (InputStream stream = jar.getInputStream(jar.getJarEntry(name + ".class"))) {
            ClassNode node = new ClassNode(); new ClassReader(stream).accept(node, 0); return node;
        }
    }
    public static void main(String[] args) throws Exception {
        String version = args[1];
        try (JarFile jar = new JarFile(args[0]); InputStream input = jar.getInputStream(jar.getJarEntry("net/minecraft/client/Minecraft.class"))) {
            ClassNode client = new ClassNode();
            new ClassReader(input).accept(client, 0);
            int ticks = 0, closes = 0, frames = 0, presents = 0, polls = 0;
            for (MethodNode method : client.methods) {
                if (method.name.equals("tick") && method.desc.equals("()V")) ticks++;
                if (method.name.equals("close") && method.desc.equals("()V")) closes++;
                if (method.name.equals("renderFrame") && method.desc.equals("(Z)V")) frames++;
                boolean gameTick = false, mouse = false;
                int regularCalls = 0;
                for (AbstractInsnNode instruction : method.instructions) if (instruction instanceof MethodInsnNode call) {
                    if (method.name.equals("run") && call.name.equals("pollEvents")) polls++;
                    if (method.name.equals("runTick")) {
                        if (call.name.equals("tick") && call.owner.equals("net/minecraft/client/Minecraft")) gameTick = true;
                        if (call.name.equals("handleAccumulatedMovement")) mouse = true;
                        if (call.name.equals("renderFrame") && call.desc.equals("(Z)V")) {
                            require(gameTick && mouse, "Admission must occur after game ticks and mouse input");
                            regularCalls++;
                        }
                    }
                    boolean early26 = version.startsWith("26.1");
                    if (method.name.equals("renderFrame") && call.name.equals(early26 ? "flipFrame" : "present")) {
                        String owner = early26 ? "com/mojang/blaze3d/systems/RenderSystem" : version.equals("26.2") ? "com/mojang/blaze3d/systems/GpuSurface" : "com/mojang/renderpearl/api/device/GpuSurface";
                        require(call.owner.equals(owner) && call.desc.equals(early26 ? "(Lcom/mojang/blaze3d/TracyFrameCapture;)V" : "()V"), "Present target changed");
                        presents++;
                    }
                }
                if (method.name.equals("runTick")) require(regularCalls == 1, "Expected exactly one regular render call");
            }
            require(ticks == 1 && closes == 1 && frames == 1 && presents == 1 && polls == 1, "Mixin targets changed");
            String backend = version.startsWith("26.1") ? "com/mojang/blaze3d/opengl/GlDevice"
                : version.equals("26.2") ? "com/mojang/blaze3d/opengl/GlSurface" : "com/mojang/renderpearl/backend/opengl/GlSurface";
            String nativeMethod = version.startsWith("26.1") ? "presentFrame" : "present";
            MethodNode swap = read(jar, backend).methods.stream().filter(m -> m.name.equals(nativeMethod) && m.desc.equals("()V")).findFirst().orElseThrow();
            int swaps = 0;
            for (AbstractInsnNode instruction : swap.instructions) if (instruction instanceof MethodInsnNode call) {
                require(call.owner.equals(version.equals("26.3") ? "org/lwjgl/sdl/SDLVideo" : "org/lwjgl/glfw/GLFW")
                    && call.name.equals(version.equals("26.3") ? "SDL_GL_SwapWindow" : "glfwSwapBuffers")
                    && call.desc.equals(version.equals("26.3") ? "(J)Z" : "(J)V"), "Unexpected cleanup in native swap target");
                swaps++;
            }
            require(swaps == 1, "Native swap target changed");
            ClassNode state = read(jar, "net/minecraft/client/renderer/item/ItemStackRenderState");
            for (String name : new String[] {"clear", "newLayer", "setAnimated", "getModelBoundingBox"})
                require(state.methods.stream().filter(m -> m.name.equals(name)).count() == 1, "Item state hook changed: " + name);
            for (String name : new String[] {"activeLayerCount", "animated", "cachedModelBoundingBox", "displayContext", "layers"})
                require(state.fields.stream().anyMatch(f -> f.name.equals(name)), "Item state field changed: " + name);
            int stores = 0;
            for (MethodNode method : state.methods) if (method.name.equals("getModelBoundingBox"))
                for (AbstractInsnNode instruction : method.instructions)
                    if (instruction instanceof FieldInsnNode field && field.getOpcode() == org.objectweb.asm.Opcodes.PUTFIELD
                        && field.name.equals("cachedModelBoundingBox") && field.desc.equals("Lnet/minecraft/world/phys/AABB;")) stores++;
            require(stores == 1, "Expected one vanilla bounds-cache store");
            ClassNode layer = read(jar, "net/minecraft/client/renderer/item/ItemStackRenderState$LayerRenderState");
            for (String name : new String[] {"extents", "localTransform", "itemTransform", "specialRenderer"})
                require(layer.fields.stream().anyMatch(f -> f.name.equals(name)), "Layer accessor changed: " + name);
            require(read(jar, "net/minecraft/client/renderer/item/CuboidItemModelWrapper").methods.stream()
                .filter(m -> m.name.equals("update")).count() == 1, "Baked item model hook changed");
            System.out.println("PASS: Minecraft " + version + " actual bytecode matches every injection target; ticks, mouse and event polling precede admission");
        }
    }
}
