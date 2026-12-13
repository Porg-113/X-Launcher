package dev.xlauncher.client;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import net.minecraft.client.Minecraft;

final class ResourcePackRelease {
    private static final String REQUEST_FILE = System.getenv("X_LAUNCHER_RESOURCE_PACK_RELEASE_FILE");
    private static long nextPoll;
    private static boolean ready;
    private static boolean reloading;
    private static String lastRequestId = "";

    private ResourcePackRelease() {}

    static void tick(Minecraft client) {
        if (REQUEST_FILE == null || REQUEST_FILE.isEmpty() || reloading || !client.isGameLoadFinished()) return;
        long now = System.nanoTime();
        if (now < nextPoll) return;
        nextPoll = now + 200_000_000L;
        Path request = Path.of(REQUEST_FILE);
        try {
            if (!ready) {
                Files.writeString(Path.of(REQUEST_FILE + ".ready"), "ready");
                ready = true;
            }
            if (!Files.isRegularFile(request) || Files.size(request) > 4096) return;
            String[] lines = Files.readString(request).split("\n", 2);
            if (lines.length != 2 || lines[0].equals(lastRequestId)) return;
            String requestId = lines[0];
            String fileName = lines[1];
            if (fileName.isEmpty() || fileName.indexOf('/') >= 0 || fileName.indexOf('\\') >= 0) return;
            lastRequestId = requestId;
            release(client, requestId, "file/" + fileName);
        } catch (IOException ignored) {
            // The launcher may clear the request while Minecraft is reading it.
        }
    }

    private static void release(Minecraft client, String requestId, String packId) {
        try {
            var repository = client.getResourcePackRepository();
            var selected = new ArrayList<>(repository.getSelectedIds());
            if (!selected.removeIf(packId::equalsIgnoreCase)) {
                respond(requestId, "ok");
                return;
            }
            repository.setSelected(selected);
            client.options.resourcePacks = new ArrayList<>(client.options.resourcePacks);
            client.options.resourcePacks.removeIf(packId::equalsIgnoreCase);
            client.options.incompatibleResourcePacks = new ArrayList<>(client.options.incompatibleResourcePacks);
            client.options.incompatibleResourcePacks.removeIf(packId::equalsIgnoreCase);
            client.options.save();
            reloading = true;
            client.reloadResourcePacks().whenComplete((unused, error) -> client.execute(() -> {
                reloading = false;
                respond(requestId, error == null ? "ok" : "error");
            }));
        } catch (RuntimeException error) {
            reloading = false;
            respond(requestId, "error");
        }
    }

    private static void respond(String requestId, String result) {
        try {
            Files.writeString(Path.of(REQUEST_FILE + ".result"), requestId + "\n" + result);
        } catch (IOException ignored) {
            // The launcher may have closed the session during the reload.
        }
    }
}
