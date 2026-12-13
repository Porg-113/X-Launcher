# X-Client Performance 1.1.0

Standalone Fabric mod with 49 version-specific JARs for regular Java releases from 1.14 through 26.4. No Forge, Legacy Fabric, or snapshots. This mod does not require Fabric API. The launcher installs the matching file in the standard Fabric profile when the “X-Client” profile option is selected.

## Changes

The default cap on fully rendered frames at monitor refresh rate has been removed. The mod does not override Minecraft's FPS limit or VSync by default. Older configurations without the new fields also use these defaults.

**26.x: decoupled OpenGL presentation.** Minecraft continues to calculate and render complete frames. Only excess native GLFW/SDL window swaps are skipped. Acquire, blit, GPU surface management, input, ticks, sound, and world/shader rendering remain intact. Load and reload frames pass through unchanged. Monitor assignment and refresh rate are checked when the window moves and at least four times per second. Unknown refresh rates and enabled Minecraft VSync use native presentation unchanged. Vulkan is unchanged. This optimization reduces presentation overhead; GPU-bound systems may see little benefit.

**26.x: static ground-item bounding-box cache.** Repeated bounds for the same baked cuboid item model are reused. Animated, special, and layered models stay on the vanilla path. The cache belongs to the loaded model and holds no world or entity references. Resource reloads use new caches.

**1.14–1.21.11:** Existing compatibility ports remain available. Forced native VSync is also off by default. The two new 26.x optimizations are not implemented there. A compatible port alone does not guarantee an FPS increase.

The Minecraft 26.4 port has been built and bytecode-validated. It has not been runtime-tested.
