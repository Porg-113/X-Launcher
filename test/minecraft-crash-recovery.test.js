const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const mainSource = readSplitSource(path.join(__dirname, '..', 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(__dirname, '..', 'app.js'));

test('post-ready Minecraft crashes are repaired before another launch is allowed', () => {
  const startProcess = mainSource.slice(
    mainSource.indexOf('async function startMinecraftProcess'),
    mainSource.indexOf('function monitorMinecraftExit')
  );
  assert.match(startProcess, /const exitMonitor = monitorMinecraftExit\([\s\S]*?\);\s*const readyResult = await waitForMinecraftReady/);
  assert.match(startProcess, /exitMonitor\.markReadyForCrashRepair\(\)/);
  assert.match(mainSource, /if \(minecraftLaunchReserved \|\| minecraftCrashRepairPromise \|\| isMinecraftProcessActive\(\)\)/);
});

test('crash repair waits for diagnostics, uses the active game directory, and informs the user', () => {
  const repair = mainSource.slice(
    mainSource.indexOf('async function repairMinecraftCrashAfterExit'),
    mainSource.indexOf('function parseMissingFabricDependencies')
  );
  assert.match(repair, /await delay\(MINECRAFT_CRASH_DIAGNOSTICS_FLUSH_DELAY_MS\)/);
  assert.match(repair, /const crashReportDiagnostics = readNewCrashReportDiagnostics\(minecraftDir, crashReportBaseline\)/);
  assert.match(repair, /repairMinecraftLaunchFailure\(error, \{[\s\S]*?crashReportDiagnostics[\s\S]*?\}\)/);
  assert.match(repair, /sendMinecraftLifecycleEvent\('minecraft-crash-repaired'/);
  assert.match(mainSource, /function repairMinecraftOptionsFromLaunchDiagnostics\(diagnostics, error, minecraftDir = DEFAULT_MINECRAFT_DIR\)/);
  assert.match(rendererSource, /onGameEvent\('minecraft-crash-repaired'/);
});

test('crash repair preserves the selected resource packs', () => {
  const repairOptions = mainSource.slice(
    mainSource.indexOf('function repairMinecraftOptionsFromLaunchDiagnostics'),
    mainSource.indexOf('function getNewestCrashReportInfo')
  );
  assert.doesNotMatch(repairOptions, /resourcePacks:\[\]|incompatibleResourcePacks:\[\]/u);
});

test('all mod repair runs in the central preflight before process creation', () => {
  const launch = mainSource.slice(
    mainSource.indexOf('async function launchMinecraftOnce'),
    mainSource.indexOf('async function startMinecraftProcess')
  );
  assert.ok(launch.indexOf('MODS_ENGINE.syncManagedModsForVersion') < launch.indexOf('assertLaunchRequiredModsSynced'));
  assert.ok(launch.indexOf('assertLaunchRequiredModsSynced') < launch.indexOf('startMinecraftProcess('));
  assert.match(launch, /quarantineCorruptedModsForLaunch/);
  assert.match(launch, /quarantineCorruptedModsForLaunch\(modContext, \{ launchPreflight: true \}\)/);
  assert.match(launch, /launchPreflight: true/);
  assert.doesNotMatch(launch, /Launch mod preflight skipped so Minecraft can start/);
  assert.match(mainSource, /function isNonRepairableLaunchError\(error\)[\s\S]*?error\?\.code === 'MOD_RESOLUTION_BLOCKED'/);
});

test('legacy X-Client keybindings are normalized to unknown before launch', () => {
  assert.match(mainSource, /key\.keyboard\.unknown/);
  assert.match(mainSource, /repairLegacyXClientKeybindings\s*\(/);
});

test('Play-Check progress does not open the full-screen action spinner', () => {
  assert.match(rendererSource, /if \(operation === 'Play-Check'\) return;/);
});

test('post-start crash repair does not install or disable mods', () => {
  const repair = mainSource.slice(
    mainSource.indexOf('async function repairMinecraftLaunchFailure'),
    mainSource.indexOf('function isUnexpectedMinecraftExit')
  );
  assert.doesNotMatch(repair, /installMissingFabricDependencies|disableFabricIncompatibleMods|disableKnownCrashModsLocally|disableSuspectModsFromLaunchDiagnostics/);
  assert.doesNotMatch(repair, /syncManagedModsForVersion|setInstalledModEnabled/);
});

test('crash report repair no longer triggers mod mutation or an automatic relaunch', () => {
  const afterExitRepair = mainSource.slice(
    mainSource.indexOf('async function repairMinecraftCrashAfterExit'),
    mainSource.indexOf('function parseMissingFabricDependencies')
  );
  const monitor = mainSource.slice(
    mainSource.indexOf('function monitorMinecraftExit'),
    mainSource.indexOf('function normalizeArguments')
  );
  assert.doesNotMatch(afterExitRepair, /repairFabricMinecraftVersionConflicts|installMissingFabricDependencies|minecraft-crash-auto-retry/);
  assert.doesNotMatch(monitor, /repairResult\?\.shouldRetry|repairShouldRetry/);
  assert.match(mainSource, /function readNewCrashReportDiagnostics\(minecraftDir, baseline = null\)[\s\S]*?if \(!isNewPath && !isUpdatedReport\)[\s\S]*?return '';/u);
  assert.match(monitor, /const crashReportBaseline = getNewestCrashReportInfo\(minecraftDir\)/u);
  assert.doesNotMatch(rendererSource, /minecraft-crash-auto-retry/);
});
