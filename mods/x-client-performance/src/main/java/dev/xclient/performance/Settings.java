package dev.xclient.performance;

import com.google.gson.Gson;
import net.fabricmc.loader.api.FabricLoader;
import org.slf4j.LoggerFactory;
import java.nio.file.Files;
import java.nio.file.Path;

public final class Settings {
    public boolean enabled = true;
    public boolean monitorSync = false;
    public boolean itemBoundsCache = true;
    public boolean decouplePresentation = true;
    public boolean telemetry = true;
    public boolean benchmark = false;
    public int benchmarkPhaseSeconds = 30;

    public static Settings load() {
        Settings result = new Settings();
        Path path = FabricLoader.getInstance().getConfigDir().resolve("x-client-performance.json");
        try {
            Gson gson = new Gson();
            if (Files.exists(path)) {
                Settings parsed = gson.fromJson(Files.readString(path), Settings.class);
                if (parsed != null) result = parsed;
            } else {
                Files.createDirectories(path.getParent());
                Files.writeString(path, new com.google.gson.GsonBuilder().setPrettyPrinting().create().toJson(result) + "\n");
            }
        } catch (Exception error) {
            LoggerFactory.getLogger("X-Client Performance").warn("Could not load settings; using safe defaults", error);
        }
        result.benchmarkPhaseSeconds = Math.max(5, Math.min(600, result.benchmarkPhaseSeconds));
        result.enabled = Boolean.parseBoolean(System.getProperty("xclient.performance.enabled", Boolean.toString(result.enabled)));
        result.telemetry = Boolean.parseBoolean(System.getProperty("xclient.performance.telemetry", Boolean.toString(result.telemetry)));
        result.benchmark = Boolean.parseBoolean(System.getProperty("xclient.performance.benchmark", Boolean.toString(result.benchmark)));
        return result;
    }
}
