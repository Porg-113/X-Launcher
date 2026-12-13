package dev.xclient.performance;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.JarFile;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.tree.ClassNode;

public final class PortableBytecodeTest {
    private static void check(boolean value, String message) { if (!value) throw new AssertionError(message); }
    private static ClassNode read(JarFile jar, String name) throws Exception {
        var entry = jar.getJarEntry(name + ".class");
        check(entry != null, "Missing actual class " + name);
        ClassNode node = new ClassNode();
        try (var input = jar.getInputStream(entry)) { new ClassReader(input).accept(node, 0); }
        return node;
    }
    private static void method(JarFile jar, JsonObject member) throws Exception {
        ClassNode node = read(jar, member.get("officialOwner").getAsString());
        String name = member.get("officialName").getAsString(), desc = member.get("officialDesc").getAsString();
        check(node.methods.stream().filter(method -> method.name.equals(name) && method.desc.equals(desc)).count() == 1,
            "Mixin/reflection method missing: " + name + desc);
    }
    private static void field(JarFile jar, JsonObject member) throws Exception {
        ClassNode node = read(jar, member.get("officialOwner").getAsString());
        String name = member.get("officialName").getAsString(), desc = member.get("officialDesc").getAsString();
        check(node.fields.stream().filter(field -> field.name.equals(name) && field.desc.equals(desc)).count() == 1,
            "Reflection field missing: " + name + desc);
    }
    public static void main(String[] args) throws Exception {
        JsonObject port = JsonParser.parseString(Files.readString(Path.of(args[0]))).getAsJsonObject();
        try (JarFile jar = new JarFile(port.getAsJsonObject("clientInput").get("client").getAsString())) {
            method(jar, port.getAsJsonObject("frame"));
            method(jar, port.getAsJsonObject("tick"));
            if (port.has("close") && !port.get("close").isJsonNull()) method(jar, port.getAsJsonObject("close"));
            field(jar, port.getAsJsonObject("options"));
            field(jar, port.getAsJsonObject("vsync"));
            if (port.has("optionValue") && !port.get("optionValue").isJsonNull()) method(jar, port.getAsJsonObject("optionValue"));
        }
        try (JarFile jar = new JarFile(args[1])) {
            try (var input = jar.getInputStream(jar.getJarEntry("x-client-performance.port.json"))) {
                String runtimeMetadata = new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
                check(!runtimeMetadata.contains("clientInput") && !runtimeMetadata.contains("officialOwner"), "Validation-only data must not enter the runtime JAR");
                check(JsonParser.parseString(runtimeMetadata).getAsJsonObject().get("version").getAsString().equals(port.get("version").getAsString()), "Wrong runtime version");
            }
            for (var entries = jar.entries(); entries.hasMoreElements();) {
                var entry = entries.nextElement();
                check(!entry.getName().startsWith("net/") && !entry.getName().startsWith("org/"), "Foreign classes packaged");
                if (entry.getName().endsWith(".class")) {
                    byte[] bytes;
                    try (var input = jar.getInputStream(entry)) { bytes = input.readAllBytes(); }
                    int major = ((bytes[6] & 255) << 8) | (bytes[7] & 255);
                    check(major == 52, "Classic backend must keep Java 8 bytecode");
                    ClassNode node = new ClassNode(); new ClassReader(bytes).accept(node, 0);
                    for (var m : node.methods) for (var instruction : m.instructions)
                        if (instruction instanceof org.objectweb.asm.tree.MethodInsnNode call)
                            check(!(call.owner.equals("org/spongepowered/asm/mixin/injection/callback/CallbackInfo") && call.name.equals("cancel")),
                                "Portable backend must not cancel an old render pipeline");
                }
            }
        }
        System.out.println("PASS: " + port.get("version").getAsString() + " exact game bytecode, VSync reflection mappings, Java 8 output, no render cancellation");
    }
}
