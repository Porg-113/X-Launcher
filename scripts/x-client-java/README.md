# Copied Freecam source

Camera, movement, position helpers and core mixins are copied and adapted from
MinecraftFreecam/Freecam v1.5.1, the source version of the supplied
`freecam-fabric-1.5.1+mc26.3.jar`.

Upstream: https://github.com/MinecraftFreecam/Freecam/tree/v1.5.1
Authors: hashalite and Matt Sturgeon. MIT license: `assets/licenses/Freecam.LICENSE`,
also included in the built X Client JARs as `Freecam.LICENSE`.

Changes: package relocated to `dev.xlauncher.client.freecam`; activation and
configuration use X Client controls; standalone bindings, tripod controls and
configuration GUI are omitted. The camera entity, movement calculation, dummy
player input and core camera/input/collision mixins are compiled into X Client.
The build adapts the movement simulation, swing and piston APIs for 26.2.
No Freecam mod JAR, entrypoint, mod manifest or runtime dependency is included.

The camera forwards `getSkin()` to the current local player, so the launcher skin,
cape textures and model type follow the real player while retaining a separate
entity UUID.
