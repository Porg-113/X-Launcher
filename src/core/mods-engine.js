const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const nativeFileLoader = require('./native-file-loader');
const nativeBackgroundService = require('./native-background-service');
const { readZipEntry } = require('./zip-entry-reader');
const hashFileInChunks = require('./hash-file');
const createFileHashCache = require('./file-hash-cache');
const compareFabricVersions = require('./compare-fabric-versions');
const { migrateContentPackSelection } = require('./content-pack-state');
const { backgroundTasks } = require('./background-tasks');
const { isBundledModSelected } = require('./bundled-mod-policy');

const MODRINTH_API_BASE_URL = 'https://api.modrinth.com/v2';
const MODRINTH_HEADERS = { 'User-Agent': 'XClient/2.0 (Fabric Mods Engine)' };
const CACHE_TTL_MS = 5 * 60 * 1000;
const COMPAT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30000;
const VERBOSE_MOD_LOGGING = process.env.X_LAUNCHER_DEBUG_MODS === '1';
const STATE_VERSION = 1;
const LAUNCH_PREFLIGHT_CACHE_SCHEMA = `${require('../../package.json').version || 'dev'}:3`;
const NO_COMPATIBLE_VERSION_REASON = 'Keine passende Version verfügbar';
function createModsEngine(options) {
  const verifiedFileHashes = createFileHashCache();
  const successfulLaunchPreflightSnapshots = new Map();
  let launchPreflightCacheLoaded = false;
  const {
    fsModule = fs,
    pathModule = path,
    fetchImpl,
    logger = console,
    serializeError = (error) => ({ message: error?.message || String(error) }),
    configDir,
    getActiveModContext,
    getModrinthInstallContext,
    getEffectiveSelectedVersionId,
    persistEffectiveSelectedVersionId,
    getCurrentMinecraftVersion,
    getModrinthTargetChangeWarning,
    installDownloadableModrinthProject,
    installModrinthModpack,
    updateDownloadableModrinthProjects,
    getInstalledDownloadableModrinthEntries,
    removeDownloadableModrinthEntry,
    requiredBundledMods = [],
    requiredManagedProjectIds = [],
    launchRequiredManagedProjectIds = requiredManagedProjectIds,
    projectDisplayNames = {},
    hiddenProjectIds = [],
    hiddenSlugs = [],
    protectedProjectIds = [],
    fabricApiProjectId = 'P7dR8mSH',
    shouldPurgeModFile = () => false,
    hasBlockedModPurgeRules = () => true,
    disabledModsDirName = '.x-disabled-mods',
    modrinthProjectIdAliases = {},
    knownFabricModProjectIds = {},
    resourcepacksDir,
    shaderpacksDir,
    releaseResourcePackForRemoval = async () => false,
    onOperationProgress = () => {},
    onVersionChangeLock = () => {},
    onOperationProfilesChanged = () => {}
  } = options || {};

  const isMinecraftRunning = typeof options?.isMinecraftRunning === 'function'
    ? options.isMinecraftRunning
    : () => false;
  const getFileDeletionBlockReason = typeof options?.getFileDeletionBlockReason === 'function'
    ? options.getFileDeletionBlockReason
    : () => '';
  async function removePathsWithoutBlocking(paths) {
    const validPaths = paths.filter(Boolean);
    if (!validPaths.length) return;
    if (fsModule === fs) {
      try {
        await nativeBackgroundService.request('remove-paths', { paths: validPaths });
        return;
      } catch (_error) { /* Keep file removal available if the Rust helper is not installed. */ }
      for (const filePath of validPaths) await fs.promises.rm(filePath, { recursive: true, force: true });
      return;
    }
    for (const filePath of validPaths) {
      if (!fsModule.existsSync(filePath)) continue;
      const stats = fsModule.lstatSync(filePath);
      if (stats.isDirectory() && !stats.isSymbolicLink()) fsModule.rmSync(filePath, { recursive: true });
      else fsModule.unlinkSync(filePath);
    }
  }
  async function copyFileWithoutBlocking(source, destination) {
    if (fsModule === fs) {
      try {
        await nativeBackgroundService.request('copy-file', { source, destination });
        return;
      } catch (_error) { /* Keep installs available if the Rust helper is not installed. */ }
      await fs.promises.copyFile(source, destination);
      return;
    }
    fsModule.copyFileSync(source, destination);
  }
  const updateDownloadableProjects = typeof updateDownloadableModrinthProjects === 'function'
    ? updateDownloadableModrinthProjects
    : async () => ({ updated: 0, total: 0, warnings: [] });

  if (!fetchImpl) {
    throw new Error('Mods engine requires fetch.');
  }

  const stateFile = pathModule.join(configDir, 'mods-state.json');
  const launchPreflightCacheFile = pathModule.join(configDir, 'launch-preflight-cache.json');
  const apiCache = new Map();
  const pendingApiRequests = new Map();
  const pendingSyncs = new Map();
  const requiredManagedSet = normalizeSet(requiredManagedProjectIds);
  const launchRequiredManagedSet = normalizeSet(launchRequiredManagedProjectIds);
  const projectDisplayNameMap = new Map(Object.entries(projectDisplayNames || {})
    .map(([key, value]) => [normalizeId(key), String(value || '').trim()])
    .filter(([key, value]) => key && value));
  const hiddenProjectSet = normalizeSet(hiddenProjectIds);
  const hiddenSlugSet = new Set([...normalizeSet(hiddenSlugs)].map((entry) => String(entry || '').trim().toLowerCase()).filter(Boolean));
  const protectedProjectSet = new Set([...normalizeSet(protectedProjectIds), ...requiredManagedSet]);
  const normalizedFabricApiProjectId = String(fabricApiProjectId || 'P7dR8mSH').trim();
  const aliasMap = new Map(Object.entries(modrinthProjectIdAliases || {}).map(([key, value]) => [normalizeId(key), String(value || '').trim()]));
  const fabricModProjectMap = new Map(Object.entries(knownFabricModProjectIds || {})
    .map(([key, value]) => [normalizeId(key), String(value || '').trim()])
    .filter(([key, value]) => key && value));
  const modOperationLocks = new Map();
  const activeOperations = new Map();
  const localArchiveMetadataCache = new Map();
  const installedModsCache = new Map();
  let installedModsCacheRevision = 0;
  const startupAvailabilityChecks = new Map();
  const INSTALLED_MODS_CACHE_TTL_MS = 5 * 60 * 1000;
  const OPERATION_STATUS_VERSION = 1;
  const OPERATION_STATUS_DIR = pathModule.join(configDir, 'status');
  const MODS_OPERATION_STATUS_FILE = '.x-launcher-operation.json';

  function getOperationKey(modContext) {
    return normalizePath(modContext?.modsDir || modContext?.stateFile || configDir);
  }

  function getOperationStatusFiles(modContext) {
    const key = crypto.createHash('sha1').update(getOperationKey(modContext)).digest('hex').slice(0, 16);
    return uniqueStrings([
      pathModule.join(OPERATION_STATUS_DIR, `mods-${key}.json`),
      modContext?.modsDir ? pathModule.join(modContext.modsDir, MODS_OPERATION_STATUS_FILE) : ''
    ]);
  }

  function readOperationStatus(filePath) {
    const status = readJson(filePath, null);
    return status && typeof status === 'object' && status.version === OPERATION_STATUS_VERSION
      ? status
      : null;
  }

  function writeOperationStatus(status, modContext) {
    for (const filePath of getOperationStatusFiles(modContext)) {
      writeJson(filePath, status);
    }
  }

  function createOperationContextSnapshot(modContext) {
    return {
      type: String(modContext?.type || '').trim(),
      name: String(modContext?.name || '').trim(),
      packId: String(modContext?.packId || '').trim(),
      versionId: String(modContext?.versionId || '').trim(),
      minecraftVersion: String(modContext?.minecraftVersion || '').trim(),
      loader: String(modContext?.loader || 'fabric').trim(),
      loaderVersion: String(modContext?.loaderVersion || '').trim(),
      installStandardMods: Boolean(modContext?.installStandardMods),
      gameDir: String(modContext?.gameDir || '').trim(),
      modsDir: String(modContext?.modsDir || '').trim(),
      resourcepacksDir: String(modContext?.resourcepacksDir || '').trim(),
      shaderpacksDir: String(modContext?.shaderpacksDir || '').trim(),
      hiddenModsBackupDir: String(modContext?.hiddenModsBackupDir || '').trim(),
      stateFile: String(modContext?.stateFile || '').trim(),
      libraryDir: String(modContext?.libraryDir || '').trim(),
      runtimeDependencyArchives: uniqueStrings(modContext?.runtimeDependencyArchives || [])
    };
  }

  function getOperationProgress(stage, completed = 0, total = 0) {
    const normalizedStage = String(stage || '').trim();
    const boundedRatio = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
    if (normalizedStage === 'PreparingMinecraftVersion') return 6;
    if (normalizedStage === 'CheckingMods') return 8;
    if (normalizedStage === 'CheckingCompatibility') return 18;
    if (normalizedStage === 'CheckingDependencies') return 28;
    if (normalizedStage === 'InstallingMods') return 30 + Math.round(boundedRatio * 42);
    if (normalizedStage === 'VerifyingDownloads') return 74;
    if (normalizedStage === 'RemovingIncompatibleMods') return 86;
    if (normalizedStage === 'FinalVerification') return 94;
    if (normalizedStage === 'Finished') return 100;
    return 4;
  }

  function emitOperationProgress(status) {
    if (status?.Silent) {
      return;
    }
    try {
      onOperationProgress({
        ...status,
        progress: getOperationProgress(status.Stage, Number(status.Completed) || 0, Number(status.Total) || 0)
      });
    } catch (error) {
      warn('Could not report mod operation progress.', { error: serializeError(error) });
    }
  }

  function createOperationTracker(operation, modContext, details = {}) {
    const status = {
      version: OPERATION_STATUS_VERSION,
      Operation: String(operation || 'Sync'),
      MinecraftVersion: String(modContext?.minecraftVersion || '').trim(),
      VersionId: String(modContext?.versionId || '').trim(),
      Stage: 'Starting',
      CurrentMod: '',
      Completed: 0,
      Total: 0,
      Status: 'Running',
      StartedAt: new Date().toISOString(),
      UpdatedAt: new Date().toISOString(),
      Context: createOperationContextSnapshot(modContext),
      ...details
    };

    const update = (patch = {}) => {
      Object.assign(status, patch, {
        UpdatedAt: new Date().toISOString(),
        Context: createOperationContextSnapshot(modContext)
      });
      writeOperationStatus(status, modContext);
      if (status.Operation === 'VersionChange' || status.OriginalOperation === 'VersionChange') {
        try {
          const otherRunning = [...activeOperations.values()].some(({ tracker }) => tracker.status !== status
            && tracker.status.Status === 'Running'
            && (tracker.status.Operation === 'VersionChange' || tracker.status.OriginalOperation === 'VersionChange'));
          onVersionChangeLock(status.Status === 'Running' || otherRunning);
        } catch (error) { warn('Could not update profile migration lock.', { error: error.message }); }
      }
      emitOperationProgress(status);
      return status;
    };

    update({});
    return { status, update };
  }

  async function runOperation(operation, modContext, work, details = {}) {
    const key = getOperationKey(modContext);
    if (activeOperations.has(key)) {
      const active = activeOperations.get(key)?.tracker?.status;
      const error = new Error(`${active?.Operation || 'Eine Mod-Operation'} läuft bereits.`);
      error.code = 'MOD_OPERATION_IN_PROGRESS';
      throw error;
    }

    const tracker = createOperationTracker(operation, modContext, details);
    const promise = Promise.resolve().then(async () => {
      try {
        const result = await work(tracker);
        // A resolver can complete its inspection while still being unable to
        // install a required replacement.  That is not a finished operation:
        // keep the previous verified files and persist an interrupted status.
        if (result?.blocked) {
          const error = new Error(result.blockedReason || 'Die Mod-Operation konnte nicht vollständig abgeschlossen werden.');
          error.code = 'MOD_RESOLUTION_BLOCKED';
          throw error;
        }
        tracker.update({
          Stage: 'Finished',
          CurrentMod: '',
          Status: 'Finished',
          Completed: Math.max(Number(tracker.status.Completed) || 0, Number(tracker.status.Total) || 0),
          Error: ''
        });
        return result;
      } catch (error) {
        tracker.update({
          Status: 'Interrupted',
          Error: error?.message || String(error),
          Retryable: tracker.status.Operation === 'VersionChange'
            || tracker.status.OriginalOperation === 'VersionChange'
        });
        throw error;
      } finally {
        activeOperations.delete(key);
        onOperationProfilesChanged(getOperationProfiles());
      }
    });
    activeOperations.set(key, { promise, tracker });
    onOperationProfilesChanged(getOperationProfiles());
    return promise;
  }

  function getOperationProfiles() {
    return [...new Set([...activeOperations.values()].map(({ tracker }) => tracker.status.Context.packId))];
  }

  function getOperationConflict(modContext) {
    const active = activeOperations.get(getOperationKey(modContext))?.tracker?.status;
    return active ? `${active.Operation || 'Eine Mod-Operation'} läuft bereits.` : '';
  }

  function isVersionChangeActive() {
    return [...activeOperations.values()].some(({ tracker }) => (
      tracker.status.Status === 'Running'
        && (tracker.status.Operation === 'VersionChange' || tracker.status.OriginalOperation === 'VersionChange')
    ));
  }

  function invalidateInstalledModsCache(versionId = '') {
    installedModsCacheRevision += 1;
    const normalizedVersionId = String(versionId || '').trim();
    if (!normalizedVersionId) {
      installedModsCache.clear();
      return;
    }
    for (const key of installedModsCache.keys()) {
      if (key.startsWith(`${normalizedVersionId}:`)) installedModsCache.delete(key);
    }
  }

  function getInstalledModsCacheSignature(modContext) {
    const paths = [
      modContext.modsDir,
      getDisabledDir(modContext),
      modContext.resourcepacksDir,
      modContext.shaderpacksDir,
      modContext.stateFile || stateFile,
      pathModule.join(configDir, 'modrinth-downloads.json'),
      ...(modContext.gameDir ? [
        pathModule.join(modContext.gameDir, 'options.txt'),
        pathModule.join(modContext.gameDir, 'optionsshaders.txt'),
        pathModule.join(modContext.gameDir, 'config', 'iris.properties')
      ] : [])
    ].filter(Boolean);
    return paths.map((filePath) => {
      try {
        const stats = fsModule.statSync(filePath);
        return `${normalizePath(filePath)}:${stats.mtimeMs}:${stats.size}`;
      } catch (_error) {
        return `${normalizePath(filePath)}:missing`;
      }
    }).join('|');
  }

  function getArchiveCacheKey(filePath) {
    try {
      const stat = fsModule.statSync(filePath);
      return `${normalizePath(filePath)}:${stat.size}:${stat.mtimeMs}`;
    } catch (_error) {
      return '';
    }
  }

  function withModOperationLock(modId, operation) {
    const lockKey = String(modId || '').trim() || '__global__';
    const previous = modOperationLocks.get(lockKey) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => operation());
    modOperationLocks.set(lockKey, next.catch(() => {}));
    return next;
  }

  function info(message, details = {}) {
    if (!VERBOSE_MOD_LOGGING) {
      return;
    }
    logger.info ? logger.info(`[mods-engine] ${message}`, details) : console.info(`[mods-engine] ${message}`, details);
  }

  function warn(message, details = {}) {
    logger.warn ? logger.warn(`[mods-engine] ${message}`, details) : console.warn(`[mods-engine] ${message}`, details);
  }

  function errorLog(message, details = {}) {
    logger.error ? logger.error(`[mods-engine] ${message}`, details) : console.error(`[mods-engine] ${message}`, details);
  }

  function ensureDir(dir) {
    if (!dir) {
      return;
    }
    fsModule.mkdirSync(dir, { recursive: true });
  }

  function readJson(file, fallback) {
    try {
      if (!fsModule.existsSync(file)) {
        return fallback;
      }
      return JSON.parse(fsModule.readFileSync(file, 'utf8'));
    } catch (error) {
      warn('Could not read JSON state file, using fallback.', { file, error: serializeError(error) });
      return fallback;
    }
  }

  function writeJson(file, data) {
    ensureDir(pathModule.dirname(file));
    const tmp = `${file}.tmp`;
    fsModule.writeFileSync(tmp, `${JSON.stringify(data)}\n`, 'utf8');
    fsModule.renameSync(tmp, file);
  }

  function defaultState() {
    return {
      version: STATE_VERSION,
      projects: {},
      disabledProjects: [],
      autoDisabledProjects: [],
      disabledProjectReasons: {},
      pendingStandardMods: [],
      pendingHiddenMods: [],
      keptLocalMods: [],
      modAliases: {},
      activeSync: { minecraftVersion: '', files: [] },
      observedMods: [],
      operationLog: []
    };
  }

  function normalizeState(raw) {
    const state = { ...defaultState(), ...(raw && typeof raw === 'object' ? raw : {}) };
    state.version = STATE_VERSION;
    state.projects = state.projects && typeof state.projects === 'object' ? state.projects : {};
    state.modAliases = state.modAliases && typeof state.modAliases === 'object' ? state.modAliases : {};
    state.keptLocalMods = Array.isArray(state.keptLocalMods)
      ? state.keptLocalMods.filter((entry) => entry && typeof entry === 'object').map((entry) => ({
          identity: String(entry.identity || '').trim().toLowerCase(),
          fileName: String(entry.fileName || '').trim(),
          sha1: String(entry.sha1 || '').trim().toLowerCase(),
          keptAt: String(entry.keptAt || '').trim()
        })).filter((entry) => entry.identity || entry.sha1 || entry.fileName)
      : [];
    for (const project of Object.values(state.projects)) {
      if (!project || typeof project !== 'object') continue;
      // Older state files predate dependency ownership. Existing top-level
      // installations are deliberately treated as manual so an upgrade can
      // never remove user content accidentally.
      project.installationSource = project.installationSource === 'dependency' ? 'dependency' : 'manual';
    }

    for (const [aliasKey, canonicalProjectId] of aliasMap.entries()) {
      const aliasProjectId = Object.keys(state.projects).find((projectId) => normalizeId(projectId) === aliasKey);
      const canonicalId = String(canonicalProjectId || '').trim();
      if (!aliasProjectId || !canonicalId || normalizeId(aliasProjectId) === normalizeId(canonicalId)) {
        continue;
      }
      const aliasProject = state.projects[aliasProjectId] || {};
      const canonicalProject = state.projects[canonicalId] || {};
      state.projects[canonicalId] = {
        ...aliasProject,
        ...canonicalProject,
        projectId: canonicalId,
        slug: canonicalProject.slug || aliasProject.slug || '',
        title: canonicalProject.title || aliasProject.title || canonicalId,
        description: canonicalProject.description || aliasProject.description || '',
        iconUrl: canonicalProject.iconUrl || aliasProject.iconUrl || '',
        versions: {
          ...(aliasProject.versions || {}),
          ...(canonicalProject.versions || {})
        }
      };
      delete state.projects[aliasProjectId];
    }

    const canonicalizeProjectList = (entries) => uniqueStrings((Array.isArray(entries) ? entries : [])
      .map((projectId) => aliasMap.get(normalizeId(projectId)) || projectId));
    state.disabledProjects = uniqueStrings(state.disabledProjects);
    state.autoDisabledProjects = uniqueStrings(state.autoDisabledProjects);
    state.disabledProjects = canonicalizeProjectList(state.disabledProjects);
    state.autoDisabledProjects = canonicalizeProjectList(state.autoDisabledProjects);
    state.disabledProjectReasons = state.disabledProjectReasons && typeof state.disabledProjectReasons === 'object'
      ? state.disabledProjectReasons
      : {};
    state.pendingStandardMods = Array.isArray(state.pendingStandardMods)
      ? state.pendingStandardMods.filter((entry) => entry && typeof entry === 'object').map((entry) => ({
          projectId: aliasMap.get(normalizeId(entry.projectId)) || String(entry.projectId || '').trim(),
          minecraftVersion: String(entry.minecraftVersion || '').trim(),
          reason: String(entry.reason || NO_COMPATIBLE_VERSION_REASON).trim(),
          checkedAt: String(entry.checkedAt || '').trim()
        })).filter((entry) => (
          entry.projectId
          && entry.minecraftVersion
          && entry.reason !== 'Neuinstallation durch Clean ausstehend.'
        ))
      : [];
    state.pendingStandardMods = [...new Map(state.pendingStandardMods.map((entry) => (
      [`${normalizeId(entry.projectId)}:${entry.minecraftVersion}`, entry]
    ))).values()];
    state.pendingHiddenMods = Array.isArray(state.pendingHiddenMods)
      ? state.pendingHiddenMods.filter((entry) => entry && typeof entry === 'object').map((entry) => ({
          projectId: aliasMap.get(normalizeId(entry.projectId)) || String(entry.projectId || '').trim(),
          minecraftVersion: String(entry.minecraftVersion || '').trim(),
          reason: String(entry.reason || NO_COMPATIBLE_VERSION_REASON).trim(),
          checkedAt: String(entry.checkedAt || '').trim()
        })).filter((entry) => entry.projectId && entry.minecraftVersion)
      : [];
    // Remove voice chat names from pending hidden mods
    state.pendingHiddenMods = state.pendingHiddenMods.filter((entry) => {
      const normalizedProjectId = normalizeId(entry.projectId);
      return normalizedProjectId !== 'AcHVdC8l' && normalizedProjectId !== 'voicechat-names';
    });
    state.pendingHiddenMods = [...new Map(state.pendingHiddenMods.map((entry) => (
      [`${normalizeId(entry.projectId)}:${entry.minecraftVersion}`, entry]
    ))).values()];
    state.activeSync = state.activeSync && typeof state.activeSync === 'object' ? state.activeSync : defaultState().activeSync;
    state.activeSync.files = Array.isArray(state.activeSync.files) ? state.activeSync.files : [];
    state.activeSync.files = state.activeSync.files.map((entry) => ({
      ...entry,
      projectId: aliasMap.get(normalizeId(entry?.projectId)) || entry?.projectId || ''
    }));
    state.observedMods = Array.isArray(state.observedMods) ? state.observedMods : [];
    state.operationLog = Array.isArray(state.operationLog) ? state.operationLog.slice(-250) : [];
    return state;
  }

  function readState(modContext) {
    const file = modContext?.stateFile || stateFile;
    return normalizeState(readJson(file, defaultState()));
  }

  function writeState(state, modContext) {
    const file = modContext?.stateFile || stateFile;
    writeJson(file, normalizeState(state));
  }

  function recordDecision(state, event, details = {}) {
    state.operationLog = [
      ...state.operationLog,
      {
        at: new Date().toISOString(),
        event,
        ...details
      }
    ].slice(-250);
  }

  async function fetchWithTimeout(requestUrl, init = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || FETCH_TIMEOUT_MS)) : null;
    try {
      return await fetchImpl(requestUrl, {
        ...init,
        ...(controller ? { signal: controller.signal } : {})
      });
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  async function fetchJson(url, options = {}) {
    const requestUrl = String(url || '').startsWith('http')
      ? String(url)
      : `${MODRINTH_API_BASE_URL}${String(url)}`;
    const cacheKey = `${requestUrl}:${JSON.stringify(options.query || {})}`;
    if (!options.forceRefresh && apiCache.has(cacheKey)) {
      const cached = apiCache.get(cacheKey);
      if (Date.now() - cached.at < CACHE_TTL_MS) {
        return cached.value;
      }
    }

    const pendingKey = `${cacheKey}:${Boolean(options.forceRefresh)}`;
    if (pendingApiRequests.has(pendingKey)) return pendingApiRequests.get(pendingKey);
    const request = (async () => {
    const response = await fetchWithTimeout(requestUrl, {
      headers: { ...MODRINTH_HEADERS, ...(options.headers || {}) }
    });
    if (!response.ok) {
      const error = new Error(`Modrinth responded with HTTP ${response.status} for ${requestUrl}.`);
      error.statusCode = response.status;
      throw error;
    }
    const value = await response.json();
    apiCache.set(cacheKey, { at: Date.now(), value });
    return value;
    })();
    pendingApiRequests.set(pendingKey, request);
    try { return await request; }
    finally { pendingApiRequests.delete(pendingKey); }
  }

  function resolveProjectId(projectRef) {
    if (!projectRef) {
      return '';
    }
    const raw = typeof projectRef === 'string'
      ? projectRef
      : projectRef.projectId || projectRef.project_id || projectRef.id || projectRef.slug || '';
    const normalized = String(raw || '').trim();
    const normalizedId = normalizeId(normalized);
    return aliasMap.get(normalizedId)
      || fabricModProjectMap.get(normalizedId)
      || normalized;
  }

  function projectType(projectRef) {
    const type = typeof projectRef === 'string'
      ? 'mod'
      : String(projectRef.projectType || projectRef.project_type || 'mod').trim().toLowerCase();
    return ['mod', 'modpack', 'resourcepack', 'shader'].includes(type) ? type : 'mod';
  }

  async function fetchProject(projectRef, options = {}) {
    const projectId = resolveProjectId(projectRef);
    if (!projectId) {
      throw new Error('Modrinth project id is required.');
    }
    return fetchJson(`/project/${encodeURIComponent(projectId)}`, options);
  }

  async function fetchVersions(projectId, options = {}) {
    return fetchJson(`/project/${encodeURIComponent(projectId)}/version`, options);
  }

  async function fetchVersion(versionId, options = {}) {
    return fetchJson(`/version/${encodeURIComponent(versionId)}`, options);
  }

  async function fetchVersionByHash(sha1, options = {}) {
    if (!sha1) {
      throw new Error('SHA1 hash is required for version lookup.');
    }
    return fetchJson(`/version_file/${encodeURIComponent(sha1)}?algorithm=sha1`, options);
  }

  function selectPrimaryJarFile(versionEntry) {
    const files = Array.isArray(versionEntry?.files) ? versionEntry.files : [];
    return files.find((file) => file?.filename?.toLowerCase().endsWith('.jar') && file?.primary)
      || files.find((file) => file?.filename?.toLowerCase().endsWith('.jar'))
      || null;
  }

  function versionSupportsLoader(versionEntry, loader = 'fabric') {
    const loaders = Array.isArray(versionEntry?.loaders)
      ? versionEntry.loaders.map((entry) => String(entry || '').trim().toLowerCase())
      : [];
    return loaders.includes(String(loader || 'fabric').trim().toLowerCase());
  }

  function versionSupportsMinecraft(versionEntry, minecraftVersion) {
    const versions = Array.isArray(versionEntry?.game_versions)
      ? versionEntry.game_versions.map((entry) => String(entry || '').trim())
      : [];
    return versions.includes(String(minecraftVersion));
  }

  function cachedVersionSupportsMinecraft(versionEntry, minecraftVersion) {
    const versions = versionEntry?.gameVersions;
    return !Array.isArray(versions) || !versions.length || versions.includes(minecraftVersion);
  }

  function versionDateMs(versionEntry) {
    return Date.parse(versionEntry?.date_published || versionEntry?.datePublished || '') || 0;
  }

  function normalizeComparableVersion(version) {
    return String(version || '').trim().replace(/^[v=]+/iu, '');
  }

  function compareModVersions(left, right) {
    return compareFabricVersions(left, right);
  }

  function modVersionSatisfies(requirement, actual) {
    if (Array.isArray(requirement)) {
      return requirement.some((entry) => modVersionSatisfies(entry, actual));
    }
    if (requirement && typeof requirement === 'object') {
      const alternatives = Object.values(requirement).filter((entry) => entry !== null && entry !== undefined && entry !== '');
      return alternatives.length === 0 || alternatives.some((entry) => modVersionSatisfies(entry, actual));
    }
    const expression = String(requirement || '').trim().replace(/\s+or\s+/giu, ' || ');
    if (!expression || expression === '*') return true;
    const normalizedActual = normalizeComparableVersion(actual);
    return expression.split(/\s*\|\|\s*/u).some((alternative) => alternative.trim().split(/\s+/u).filter(Boolean).every((token) => {
      const match = token.match(/^(>=|<=|>|<|=|==|~|\^)?\s*v?(.+)$/u);
      if (!match) return false;
      const operator = match[1] || '=';
      const required = match[2];
      const normalizedRequired = normalizeComparableVersion(required);
      if ((operator === '=' || operator === '==') && /[xX*]/u.test(normalizedRequired)) {
        const wildcard = normalizedRequired.replace(/[xX*]/gu, '');
        return wildcard ? normalizedActual.startsWith(wildcard.replace(/\.$/u, '')) : true;
      }
      const difference = compareModVersions(normalizedActual, normalizedRequired);
      if (operator === '>') return difference > 0;
      if (operator === '>=') return difference >= 0;
      if (operator === '<') return difference < 0;
      if (operator === '<=') return difference <= 0;
      if (operator === '^') return difference >= 0 && normalizedActual.split(/[+-]/u)[0].split('.')[0] === normalizedRequired.split(/[+-]/u)[0].split('.')[0];
      if (operator === '~') return difference >= 0 && normalizedActual.split(/[+-]/u)[0].split('.').slice(0, 2).join('.') === normalizedRequired.split(/[+-]/u)[0].split('.').slice(0, 2).join('.');
      return difference === 0;
    }));
  }

  function getActiveManifestRecords(modContext, archivePaths = listActiveModJarPaths(modContext), runtimeNamespace = '') {
    const records = [];
    const visitArchive = (filePath, manifest, archiveBuffer = null, visitedEntries = new Set(), source = 'mod') => {
      const modId = String(manifest?.id || '').trim().toLowerCase();
      if (modId) {
        records.push({
          filePath,
          manifest,
          modId,
          version: String(manifest.version || '').trim(),
          runtimeProvided: source === 'runtime',
          classTweakerIssue: runtimeNamespace && getClassTweakerIssue(archiveBuffer || filePath, manifest, runtimeNamespace)
        });
      }

      const nestedJars = Array.isArray(manifest?.jars) ? manifest.jars : [];
      const nativeEntries = fsModule === fs && !archiveBuffer && nestedJars.length
        ? nativeFileLoader.getEntries(filePath) : null;
      for (const nestedJar of nestedJars) {
        const entryName = String(nestedJar?.file || '').replace(/\\/g, '/').trim();
        if (!entryName || visitedEntries.has(entryName)) continue;
        visitedEntries.add(entryName);
        try {
          if (fsModule === fs && !archiveBuffer) {
            const nativeManifest = nativeEntries?.get(`${entryName}!/fabric.mod.json`);
            if (nativeManifest) {
              const parsed = parseFabricManifest(nativeManifest.toString('utf8'));
              if ((!Array.isArray(parsed.jars) || !parsed.jars.length) && !(runtimeNamespace && parsed.accessWidener)) {
                visitArchive(filePath, parsed, null, visitedEntries, source);
                continue;
              }
            }
          }
          const nestedBuffer = archiveBuffer
            ? readZipBufferEntry(archiveBuffer, entryName)
            : readZipBufferEntry(filePath, entryName);
          if (!Buffer.isBuffer(nestedBuffer)) continue;
          const nestedManifest = readFabricManifestFromBuffer(nestedBuffer);
          if (nestedManifest) visitArchive(filePath, nestedManifest, nestedBuffer, visitedEntries, source);
        } catch (error) {
          warn('Could not inspect nested Fabric mod JAR.', { filePath, entryName, error: serializeError(error) });
        }
      }
    };

    for (const filePath of archivePaths) {
      const manifest = readFabricManifest(filePath);
      if (manifest) visitArchive(filePath, manifest);
    }
    for (const filePath of uniqueStrings(modContext?.runtimeDependencyArchives || [])) {
      if (!filePath || !fsModule.existsSync(filePath)) continue;
      const manifest = readFabricManifest(filePath);
      if (manifest) visitArchive(filePath, manifest, null, new Set(), 'runtime');
    }
    return records;
  }

  function findCompatibleActiveDependency(projectId, minecraftVersion, modContext, options = {}) {
    if (options.requiredVersionId) return null;
    const normalizedProjectId = normalizeId(resolveProjectId(projectId));
    const requirements = Array.isArray(options.requiredVersionRequirements)
      ? options.requiredVersionRequirements
      : [];
    return getActiveManifestRecords(modContext).find((record) => {
      const mappedProjectId = fabricModProjectMap.get(record.modId)
        || aliasMap.get(record.modId)
        || (record.modId === 'fabric-api' ? normalizedFabricApiProjectId : record.modId);
      if (normalizeId(mappedProjectId) !== normalizedProjectId) return false;
      if (requirements.some((requirement) => !modVersionSatisfies(requirement, record.version))) return false;
      const manifest = record.manifest || {};
      const requiredMinecraft = manifest.depends?.minecraft;
      const brokenMinecraft = manifest.breaks?.minecraft;
      const requiredLoader = manifest.depends?.fabricloader;
      const brokenLoader = manifest.breaks?.fabricloader;
      if ((requiredMinecraft && !modVersionSatisfies(requiredMinecraft, minecraftVersion))
          || (brokenMinecraft && modVersionSatisfies(brokenMinecraft, minecraftVersion))
          || (requiredLoader && modContext?.loaderVersion && !modVersionSatisfies(requiredLoader, modContext.loaderVersion))
          || (brokenLoader && modContext?.loaderVersion && modVersionSatisfies(brokenLoader, modContext.loaderVersion))) return false;
      try {
        assertArchiveProfileCompatibility(record.filePath, modContext, normalizedProjectId);
        return true;
      } catch (error) {
        logger.info('[MOD-RESOLVER] Active dependency is not compatible with the selected profile', {
          projectId: normalizedProjectId,
          modId: record.modId,
          version: record.version,
          minecraftVersion,
          error: error.message
        });
        return false;
      }
    }) || null;
  }

  function resolveDependencyProjectReference(state, fabricModId) {
    const normalizedId = normalizeId(fabricModId);
    const mappedProjectId = fabricModProjectMap.get(normalizedId) || aliasMap.get(normalizedId);
    if (mappedProjectId) return mappedProjectId;
    const existingProject = Object.values(state.projects || {}).find((project) => [
      project?.projectId,
      project?.slug,
      project?.title
    ].some((value) => normalizeId(value) === normalizedId));
    return existingProject?.projectId || fabricModId;
  }

  async function resolveActiveManifestDependencies(modContext, state, options = {}) {
    const ignoredIds = new Set(['minecraft', 'java', 'fabricloader']);
    const records = getActiveManifestRecords(modContext).filter(record => {
      if (record.runtimeProvided) return true;
      const parent = readFabricManifest(record.filePath) || {};
      if (parent.depends?.minecraft && !modVersionSatisfies(parent.depends.minecraft, modContext.minecraftVersion)) return false;
      if (parent.breaks?.minecraft && modVersionSatisfies(parent.breaks.minecraft, modContext.minecraftVersion)) return false;
      const manifest = record.manifest || {};
      return (!manifest.depends?.minecraft || modVersionSatisfies(manifest.depends.minecraft, modContext.minecraftVersion))
        && (!manifest.breaks?.minecraft || !modVersionSatisfies(manifest.breaks.minecraft, modContext.minecraftVersion));
    });
    const installedById = new Map();
    for (const record of records) {
      const installedKeys = new Set([
        normalizeId(record.modId),
        normalizeId(fabricModProjectMap.get(record.modId) || aliasMap.get(record.modId) || '')
      ].filter(Boolean));
      for (const key of installedKeys) {
        const installed = installedById.get(key) || [];
        installed.push(record);
        installedById.set(key, installed);
      }
    }
    const requirements = new Map();
    for (const record of records) {
      const depends = record.manifest?.depends && typeof record.manifest.depends === 'object'
        ? record.manifest.depends
        : {};
      for (const [rawId, requirement] of Object.entries(depends)) {
        const rawDependencyId = normalizeId(rawId);
        if (!rawDependencyId || ignoredIds.has(rawDependencyId)) continue;
        const dependencyId = normalizeId(fabricModProjectMap.get(rawDependencyId) || aliasMap.get(rawDependencyId) || rawDependencyId);
        const list = requirements.get(dependencyId) || [];
        list.push({ requirement: requirement || '*', parent: record.modId, rawDependencyId });
        requirements.set(dependencyId, list);
      }
    }

    const resolved = [];
    const projectRequirements = new Map();
    for (const [dependencyId, entries] of requirements.entries()) {
      const installedRecords = installedById.get(dependencyId) || [];
      const dependencyLabel = entries[0]?.rawDependencyId || dependencyId;
      const validInstalled = installedRecords.find((record) => (
        entries.every((entry) => modVersionSatisfies(entry.requirement, record.version))
      ));
      if (validInstalled) {
        logger.info('[MOD-RESOLVER] Kept', {
          modId: dependencyLabel,
          version: validInstalled.version,
          source: validInstalled.runtimeProvided ? 'fabric-loader-runtime' : 'mods-directory',
          requiredBy: entries.map((entry) => entry.parent)
        });
        continue;
      }

      const incompatibleRuntime = installedRecords.find((record) => record.runtimeProvided);
      if (incompatibleRuntime) {
        throw createIncompatibleModError(
          `${dependencyLabel} wird vom Fabric Loader in Version ${incompatibleRuntime.version || 'unbekannt'} bereitgestellt, `
          + `erfüllt aber ${entries.map((entry) => entry.requirement).join(' + ')} nicht.`
        );
      }

      const projectReference = resolveDependencyProjectReference(state, dependencyId);
      const versionRequirements = entries.map((entry) => entry.requirement);
      projectRequirements.set(resolveProjectId(projectReference), versionRequirements);
      const previousVersion = installedRecords[0]?.version || '';
      try {
        await ensureProjectInstalled(projectReference, modContext.minecraftVersion, modContext, state, {
          ...options,
          requiredVersionRequirements: versionRequirements,
          visited: new Set(),
          installationSource: 'dependency'
        });
        const selected = state.projects?.[resolveProjectId(projectReference)]?.versions?.[modContext.minecraftVersion];
        logger.info(`[MOD-RESOLVER] ${dependencyLabel} ${previousVersion || 'missing'} -> ${selected?.versionNumber || selected?.versionId || 'unknown'}`, {
          reason: `required by ${entries.map((entry) => entry.parent).join(' + ')}`
        });
        logger.info('[MOD-RESOLVER] Dependency selected', {
          modId: dependencyLabel,
          version: selected?.versionNumber || selected?.versionId || '',
          requiredBy: entries.map((entry) => entry.parent),
          requirements: versionRequirements
        });
        // A dependency that violates the combined requirements must not stay
        // active beside the selected replacement. Archive only those
        // incompatible copies; unrelated/manual duplicates remain user-owned.
        for (const installedRecord of records.filter((record) => (
          normalizeId(fabricModProjectMap.get(record.modId) || aliasMap.get(record.modId) || record.modId) === dependencyId
          && !entries.every((entry) => modVersionSatisfies(entry.requirement, record.version))
        ))) {
          if (!installedRecord.filePath || !fsModule.existsSync(installedRecord.filePath)) {
            continue;
          }
          const archivedPath = movePreserving(
            installedRecord.filePath,
            pathModule.join(getRemovedDir(modContext), 'dependency-replaced')
          );
          logger.info('[MOD-RESOLVER] Removing old', {
            projectId: resolveProjectId(projectReference),
            filePath: installedRecord.filePath,
            archivedPath,
            reason: `does not satisfy ${versionRequirements.join(' + ')}`
          });
        }
        resolved.push(dependencyId);
      } catch (error) {
        if (options.adaptToVersion && !options.keepEnabledOnFailure) {
          const consumerRecords = records.filter((record) => entries.some((entry) => (
            record.modId === entry.parent
            || record.manifest?.provides?.includes(entry.parent)
          )));
          const requiredConsumer = consumerRecords.find((record) => {
            const projectId = findManagedProjectIdForFile(state, record.filePath)
              || fabricModProjectMap.get(record.modId)
              || aliasMap.get(record.modId)
              || '';
            return launchRequiredManagedSet.has(projectId);
          });
          if (requiredConsumer) {
            throw new Error(`${dependencyLabel} is required by ${requiredConsumer.modId}, a launch-required mod: ${error.message}`);
          }
          const disabledPaths = new Set();
          for (const record of consumerRecords) {
            const filePath = record.filePath;
            if (!filePath || record.runtimeProvided || !isInside(modContext.modsDir, filePath)
                || !fsModule.existsSync(filePath) || disabledPaths.has(normalizePath(filePath))) continue;
            const projectId = findManagedProjectIdForFile(state, filePath)
              || fabricModProjectMap.get(record.modId)
              || aliasMap.get(record.modId)
              || '';
            const disabledReason = `${record.modId} requires unavailable dependency ${dependencyLabel}: ${error.message}`;
            movePreserving(filePath, getDisabledDir(modContext));
            disabledPaths.add(normalizePath(filePath));
            if (projectId) {
              disableManagedProject(modContext, state, projectId, disabledReason);
            } else {
              const fileName = pathModule.basename(filePath);
              state.disabledFileReasons = state.disabledFileReasons || {};
              state.disabledFileReasons[fileName.toLowerCase()] = {
                reason: disabledReason,
                checkedAt: new Date().toISOString(),
                automated: true,
                source: 'dependency-repair'
              };
            }
            recordDecision(state, 'disabled-mod-with-unavailable-dependency', {
              projectId, modId: record.modId, dependencyId, filePath, error: error.message
            });
            logger.warn('[MOD-RESOLVER] Disabled mod with unavailable dependency', {
              projectId, modId: record.modId, dependencyId, minecraftVersion: modContext.minecraftVersion
            });
          }
          if (disabledPaths.size) {
            state.activeSync = state.activeSync || { minecraftVersion: modContext.minecraftVersion, files: [] };
            state.activeSync.files = (state.activeSync.files || []).filter(entry => (
              !disabledPaths.has(normalizePath(entry.targetPath))
            ));
            writeState(state, modContext);
            resolved.push(dependencyId);
            return { resolved, projectRequirements };
          }
        }
        throw new Error(`${dependencyLabel} wird benötigt von ${entries.map((entry) => entry.parent).join(', ')}: ${error.message}`);
      }
    }
    return { resolved, projectRequirements };
  }

  function assertArchiveLoaderCompatibility(filePath, modContext, projectId) {
    const loaderVersion = String(modContext?.loaderVersion || '').trim();
    if (!loaderVersion) return;
    const manifest = readFabricManifest(filePath);
    const requiredLoader = manifest?.depends?.fabricloader;
    const brokenLoader = manifest?.breaks?.fabricloader;
    if (requiredLoader && !modVersionSatisfies(requiredLoader, loaderVersion)) {
      throw createIncompatibleModError(`${projectId} benötigt Fabric Loader ${requiredLoader}, installiert ist ${loaderVersion}.`);
    }
    if (brokenLoader && modVersionSatisfies(brokenLoader, loaderVersion)) {
      throw createIncompatibleModError(`${projectId} ist mit Fabric Loader ${loaderVersion} inkompatibel.`);
    }
  }

  function filterCompatibleFabricVersions(versions, minecraftVersion, options = {}) {
    const loader = String(options.loader || 'fabric').trim().toLowerCase();
    const requiredVersionId = String(options.requiredVersionId || '').trim();
    return (Array.isArray(versions) ? versions : [])
      .filter((versionEntry) => versionSupportsLoader(versionEntry, loader) && selectPrimaryJarFile(versionEntry))
      .filter((versionEntry) => !requiredVersionId || String(versionEntry?.id || '').trim() === requiredVersionId)
      .map((versionEntry) => ({
        versionEntry,
        isExactMinecraftVersion: versionSupportsMinecraft(versionEntry, minecraftVersion)
      }))
      .sort((a, b) => {
        if (a.isExactMinecraftVersion !== b.isExactMinecraftVersion) {
          return a.isExactMinecraftVersion ? -1 : 1;
        }
        const aPriority = String(a.versionEntry?.version_type || '').toLowerCase() === 'release' ? 2 : 0;
        const bPriority = String(b.versionEntry?.version_type || '').toLowerCase() === 'release' ? 2 : 0;
        if (!options.preferLatest && aPriority !== bPriority) {
          return bPriority - aPriority;
        }
        return versionDateMs(b.versionEntry) - versionDateMs(a.versionEntry);
      })
      .map((item) => item.versionEntry);
  }

  function chooseCompatibleVersion(versions, minecraftVersion, options = {}) {
    const compatible = filterCompatibleFabricVersions(versions, minecraftVersion, options)
      .filter((entry) => versionSupportsMinecraft(entry, minecraftVersion))
      .filter((entry) => (options.requiredVersionRequirements || []).every((requirement) => (
        modVersionSatisfies(requirement, entry.version_number || entry.name || '')
      )));
    const selected = compatible[0] || null;
    const rejections = (Array.isArray(versions) ? versions : [])
      .filter((entry) => !compatible.includes(entry))
      .map((entry) => ({
        versionId: String(entry?.id || ''),
        versionNumber: String(entry?.version_number || ''),
        reason: versionSupportsLoader(entry, options.loader)
          ? (selectPrimaryJarFile(entry) ? `Minecraft ${minecraftVersion} ist nicht in game_versions enthalten.` : 'Keine JAR-Datei gefunden.')
          : `Loader ist nicht ${options.loader || 'Fabric'}.`
      }));

    return { selected, compatible, rejections };
  }

  function hashFile(filePath) {
    if (fsModule === fs) return verifiedFileHashes.readSync(filePath);
    return hashFileInChunks(filePath, 'sha1', fsModule);
  }

  function verifyHash(filePath, expectedSha1) {
    if (!expectedSha1) {
      return true;
    }
    try {
      return hashFile(filePath).toLowerCase() === String(expectedSha1).toLowerCase();
    } catch (_error) {
      return false;
    }
  }

  function readZipBufferEntry(zipPath, entryName) {
    try {
      if (fsModule === fs && !Buffer.isBuffer(zipPath)) {
        const cached = nativeFileLoader.getEntry(zipPath, entryName);
        if (cached !== undefined) return cached;
        const entry = readZipEntry(zipPath, entryName);
        if (entry !== undefined) return entry || '';
      }
      const buffer = Buffer.isBuffer(zipPath) ? zipPath : fsModule.readFileSync(zipPath);
      const normalizedEntryName = String(entryName || '').replace(/\\/g, '/');
      const minimumEndRecordSize = 22;
      const searchStart = Math.max(0, buffer.length - 0xffff - minimumEndRecordSize);
      let endRecordOffset = -1;

      for (let offset = buffer.length - minimumEndRecordSize; offset >= searchStart; offset -= 1) {
        if (buffer.readUInt32LE(offset) === 0x06054b50) {
          endRecordOffset = offset;
          break;
        }
      }
      if (endRecordOffset < 0) {
        return '';
      }

      const centralDirectorySize = buffer.readUInt32LE(endRecordOffset + 12);
      const centralDirectoryOffset = buffer.readUInt32LE(endRecordOffset + 16);
      const centralDirectoryEnd = Math.min(buffer.length, centralDirectoryOffset + centralDirectorySize);
      let cursor = centralDirectoryOffset;

      while (cursor + 46 <= centralDirectoryEnd && buffer.readUInt32LE(cursor) === 0x02014b50) {
        const compressionMethod = buffer.readUInt16LE(cursor + 10);
        const compressedSize = buffer.readUInt32LE(cursor + 20);
        const fileNameLength = buffer.readUInt16LE(cursor + 28);
        const extraLength = buffer.readUInt16LE(cursor + 30);
        const commentLength = buffer.readUInt16LE(cursor + 32);
        const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
        const fileNameStart = cursor + 46;
        const fileName = buffer.toString('utf8', fileNameStart, fileNameStart + fileNameLength).replace(/\\/g, '/');

        if (fileName === normalizedEntryName) {
          if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
            return '';
          }
          const localFileNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
          const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + localFileNameLength + localExtraLength;
          const dataEnd = dataStart + compressedSize;
          if (dataStart > buffer.length || dataEnd > buffer.length) {
            return '';
          }
          const data = buffer.subarray(dataStart, dataEnd);
          if (compressionMethod === 0) {
            return Buffer.from(data);
          }
          if (compressionMethod === 8) {
            return zlib.inflateRawSync(data);
          }
          return '';
        }

        cursor += 46 + fileNameLength + extraLength + commentLength;
      }
    } catch (_error) {
      return '';
    }
    return '';
  }

  function readZipTextEntry(zipPath, entryName) {
    const data = readZipBufferEntry(zipPath, entryName);
    return Buffer.isBuffer(data) ? data.toString('utf8') : '';
  }

  function parseFabricManifest(text) {
    try {
      return JSON.parse(text);
    } catch {
      // Fabric accepts literal control characters in quoted manifest strings.
      return JSON.parse(text.replace(/"(?:[^"\\]|\\[\s\S])*"/gu, value => (
        value.replace(/[\u0000-\u001f]/gu, character => JSON.stringify(character).slice(1, -1))
      )));
    }
  }

  function getClassTweakerIssue(archive, manifest, runtimeNamespace) {
    if (typeof manifest.accessWidener !== 'string' || !manifest.accessWidener) return '';
    const header = readZipTextEntry(archive, manifest.accessWidener).split(/\r?\n/u, 1)[0].trim();
    const [format, , namespace] = header.split(/\s+/u);
    if (!namespace || !['accessWidener', 'classTweaker'].includes(format)) {
      return `${manifest.id}: Could not read the Fabric class tweaker header.`;
    }
    return namespace === runtimeNamespace ? ''
      : `${manifest.id}: Fabric class tweaker uses ${namespace}; Minecraft requires ${runtimeNamespace}.`;
  }

  function getArchiveClassTweakerIssue(filePath, modContext) {
    if (modContext.loader && modContext.loader !== 'fabric') return '';
    const major = Number(/^([0-9]+)\./u.exec(modContext.minecraftVersion || '')?.[1]);
    const namespace = major >= 26 ? 'official' : major === 1 ? 'intermediary' : '';
    const manifest = namespace ? readFabricManifest(filePath) : null;
    if (!manifest || (!manifest.accessWidener && !manifest.jars?.length)) return '';
    const cacheKey = getArchiveCacheKey(filePath);
    const cached = cacheKey ? localArchiveMetadataCache.get(cacheKey) : null;
    if (cached?.classTweakerIssues && Object.hasOwn(cached.classTweakerIssues, namespace)) {
      return cached.classTweakerIssues[namespace];
    }
    const issue = getActiveManifestRecords({}, [filePath], namespace).find(record => record.classTweakerIssue)?.classTweakerIssue || '';
    if (cacheKey) localArchiveMetadataCache.set(cacheKey, {
      ...cached, manifest, classTweakerIssues: { ...cached?.classTweakerIssues, [namespace]: issue }
    });
    return issue;
  }

  function getFabricManifestIconDataUrl(filePath, manifest) {
    const iconPath = typeof manifest?.icon === 'string'
      ? manifest.icon
      : (manifest?.icon && typeof manifest.icon === 'object' ? Object.values(manifest.icon)[0] : '');
    if (!iconPath) return '';
    const data = readZipBufferEntry(filePath, iconPath);
    if (!Buffer.isBuffer(data) || !data.length) return '';
    const extension = pathModule.extname(iconPath).toLowerCase();
    const mimeType = extension === '.jpg' || extension === '.jpeg'
      ? 'image/jpeg'
      : extension === '.webp' ? 'image/webp' : extension === '.gif' ? 'image/gif' : 'image/png';
    return `data:${mimeType};base64,${data.toString('base64')}`;
  }

  function readFabricManifest(filePath) {
    const cacheKey = getArchiveCacheKey(filePath);
    const cached = cacheKey ? localArchiveMetadataCache.get(cacheKey) : null;
    if (cached?.manifest) return cached.manifest;
    try {
      const text = readZipTextEntry(filePath, 'fabric.mod.json');
      const manifest = text ? parseFabricManifest(text) : null;
      if (cacheKey) localArchiveMetadataCache.set(cacheKey, { ...(cached || {}), manifest });
      return manifest;
    } catch (_error) {
      return null;
    }
  }

  function readFabricManifestFromBuffer(archiveBuffer) {
    try {
      const text = readZipBufferEntry(archiveBuffer, 'fabric.mod.json');
      return Buffer.isBuffer(text) ? parseFabricManifest(text.toString('utf8')) : null;
    } catch (_error) {
      return null;
    }
  }

  function getLocalModIdentity(filePath, projectId = '') {
    const manifest = readFabricManifest(filePath);
    const fabricId = String(manifest?.id || '').trim().toLowerCase();
    if (fabricId) {
      return `fabric:${fabricId}`;
    }
    if (projectId) {
      return `project:${normalizeId(projectId)}`;
    }
    try {
      const stem = pathModule.basename(filePath, pathModule.extname(filePath))
        .toLowerCase()
        .replace(/(?:^|[-_. ])(?:fabric|forge|quilt|neoforge)(?=$|[-_. ])/gu, '-')
        .replace(/(?:^|[-_. ])v?\d+(?:[._-]\d+)+(?:[-_.][a-z]+\d*)*/giu, '-')
        .replace(/(?:^|[-_. ])(?:copy|final|new|old|updated?|\d+)(?=$|[-_. ])/gu, '-')
        .replace(/[-_. ]+/gu, '-')
        .replace(/^-+|-+$/gu, '');
      return stem ? `name:${stem}` : `sha1:${hashFile(filePath).toLowerCase()}`;
    } catch (_error) {
      return `file:${pathModule.basename(filePath).toLowerCase()}`;
    }
  }

  async function downloadFile(url, targetPath, expectedSha1 = '') {
    ensureDir(pathModule.dirname(targetPath));
    if (fsModule.existsSync(targetPath) && await verifyHashAsync(targetPath, expectedSha1)) {
      return { downloaded: false, path: targetPath };
    }
    const tmp = `${targetPath}.${crypto.randomUUID()}.download`;
    const response = await fetchWithTimeout(url, { headers: MODRINTH_HEADERS });
    if (!response.ok) {
      throw new Error(`Download failed: HTTP ${response.status}`);
    }
    const total = Number(response.headers?.get?.('content-length') || 0);
    let buffer;
    if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
      const chunks = [];
      let received = 0;
      for await (const chunk of response.body) {
        const bytes = Buffer.from(chunk);
        chunks.push(bytes);
        received += bytes.length;
        backgroundTasks.downloadProgress(targetPath, received, total);
      }
      buffer = Buffer.concat(chunks);
    } else buffer = Buffer.from(await response.arrayBuffer());
    backgroundTasks.downloadProgress(targetPath, buffer.length, total || buffer.length);
    // Check downloaded bytes directly, without writing and rereading the JAR.
    if (expectedSha1 && crypto.createHash('sha1').update(buffer).digest('hex') !== String(expectedSha1).toLowerCase()) {
      throw new Error('Download checksum mismatch.');
    }
    if (fsModule === fs) {
      await fsModule.promises.writeFile(tmp, buffer);
      await fsModule.promises.rename(tmp, targetPath);
    } else {
      fsModule.writeFileSync(tmp, buffer);
      fsModule.renameSync(tmp, targetPath);
    }
    return { downloaded: true, path: targetPath };
  }

  async function verifyHashAsync(filePath, expectedSha1) {
    if (fsModule !== fs) return verifyHash(filePath, expectedSha1);
    try {
      if (!expectedSha1) return (await fsModule.promises.stat(filePath)).isFile();
      return (await verifiedFileHashes.read(filePath)).toLowerCase() === String(expectedSha1).toLowerCase();
    } catch { return false; }
  }

  function getLibraryDir(modContext) {
    return modContext?.libraryDir || pathModule.join(configDir, 'mods-library');
  }

  function getDisabledDir(modContext) {
    return modContext?.disabledModsDir || pathModule.join(modContext.modsDir, disabledModsDirName);
  }

  function getRemovedDir(modContext) {
    return pathModule.join(getLibraryDir(modContext), '.removed');
  }

  function safeName(value, fallback = 'file') {
    return String(value || fallback)
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180) || fallback;
  }

  function safeJarName(value, fallback = 'mod.jar') {
    const name = safeName(value || fallback, fallback);
    return name.toLowerCase().endsWith('.jar') ? name : `${name}.jar`;
  }

  function normalizePath(value) {
    return pathModule.resolve(String(value || '')).toLowerCase();
  }

  function uniquePath(targetPath) {
    if (!fsModule.existsSync(targetPath)) {
      return targetPath;
    }
    const parsed = pathModule.parse(targetPath);
    let index = 2;
    let candidate = targetPath;
    while (fsModule.existsSync(candidate)) {
      candidate = pathModule.join(parsed.dir, `${parsed.name}-${index}${parsed.ext}`);
      index += 1;
    }
    return candidate;
  }

  function copyModFileWithoutDuplicate(sourcePath, targetPath) {
    ensureDir(pathModule.dirname(targetPath));
    if (fsModule.existsSync(targetPath)) {
      if (hashFile(sourcePath) === hashFile(targetPath)) {
        return { path: targetPath, copied: false };
      }
      throw new Error(`Im Zielordner liegt bereits eine andere Datei namens ${pathModule.basename(targetPath)}.`);
    }
    fsModule.copyFileSync(sourcePath, targetPath);
    return { path: targetPath, copied: true };
  }

  function isInside(parent, child) {
    const relative = pathModule.relative(pathModule.resolve(parent), pathModule.resolve(child));
    return Boolean(relative) && !relative.startsWith('..') && !pathModule.isAbsolute(relative)
      || pathModule.resolve(parent) === pathModule.resolve(child);
  }

  function listJarFiles(dir) {
    if (!dir || !fsModule.existsSync(dir)) {
      return [];
    }
    return fsModule.readdirSync(dir).filter((fileName) => fileName.toLowerCase().endsWith('.jar'));
  }

  function listJarFilePaths(dir) {
    return listJarFiles(dir).map((fileName) => pathModule.join(dir, fileName));
  }

  function getFileSize(filePath) {
    try {
      return filePath && fsModule.existsSync(filePath) ? fsModule.statSync(filePath).size : 0;
    } catch (_error) {
      return 0;
    }
  }

  function getFileMtime(filePath) {
    try {
      return filePath && fsModule.existsSync(filePath) ? fsModule.statSync(filePath).mtime.toISOString() : new Date().toISOString();
    } catch (_error) {
      return new Date().toISOString();
    }
  }

  function movePreserving(filePath, targetDir) {
    ensureDir(targetDir);
    const destination = uniquePath(pathModule.join(targetDir, pathModule.basename(filePath)));
    try {
      fsModule.renameSync(filePath, destination);
    } catch (_error) {
      fsModule.copyFileSync(filePath, destination);
      tryUnlink(filePath);
    }
    return destination;
  }

  function tryUnlink(filePath) {
    try {
      if (filePath && fsModule.existsSync(filePath)) {
        fsModule.unlinkSync(filePath);
      }
    } catch (_error) {
      // ignore
    }
  }

  function cleanupStagingDirectory(stagingDir) {
    try { fsModule.rmSync?.(stagingDir, { recursive: true, force: true }); } catch (_error) { /* best effort */ }
    try { fsModule.rmdirSync?.(pathModule.dirname(stagingDir)); } catch (_error) { /* other staging transactions may still be active */ }
  }

  function purgeBlockedModFiles(modContext, warnings = []) {
    const requiredByActiveMods = new Set(getActiveManifestRecords(modContext)
      .flatMap((entry) => Object.keys(entry.manifest?.depends || {}))
      .map(normalizeId));
    const candidates = [
      ...listActiveModJarPaths(modContext),
      ...listJarFilePathsRecursive(getDisabledDir(modContext)),
      ...listJarFilePathsRecursive(getLibraryDir(modContext))
    ];
    const removed = [];
    for (const filePath of candidates) {
      if (!shouldPurgeModFile(filePath)) {
        continue;
      }
      const manifest = readFabricManifest(filePath);
      const modId = normalizeId(manifest?.id || '');
      if (modId && requiredByActiveMods.has(modId)) {
        logger.info('[MOD-RESOLVER] Kept', {
          modId,
          filePath,
          reason: 'required by active mod dependency'
        });
        continue;
      }
      try {
        try {
          fsModule.chmodSync(filePath, 0o666);
        } catch (_error) {
          // Continue with normal deletion.
        }
        fsModule.unlinkSync(filePath);
        removed.push(filePath);
        logger.info('[MOD-RESOLVER] Removing old', { filePath, reason: 'blocked cleanup rule' });
      } catch (error) {
        warnings.push(`${pathModule.basename(filePath)} konnte nicht dauerhaft gelöscht werden (${error.message}).`);
      }
    }
    return removed;
  }

  function listJarFilePathsRecursive(dir, options = {}, visitedDirectories = new Set(), seenFiles = new Set()) {
    if (!dir || !fsModule.existsSync(dir)) {
      return [];
    }
    let canonicalDir;
    try {
      canonicalDir = normalizePath(fsModule.realpathSync(dir));
    } catch (_error) {
      canonicalDir = normalizePath(dir);
    }
    if (visitedDirectories.has(canonicalDir)) {
      return [];
    }
    visitedDirectories.add(canonicalDir);

    const excludedDirectories = new Set((options.excludeDirectories || []).map(normalizePath));
    const files = [];
    let entries = [];
    try {
      entries = fsModule.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      warn('Could not read mods directory', { directory: dir, error: serializeError(error) });
      return files;
    }
    for (const entry of entries) {
      const entryPath = pathModule.join(dir, entry.name);
      let stats;
      try {
        stats = entry.isSymbolicLink() ? fsModule.statSync(entryPath) : null;
      } catch (error) {
        warn('Ignored unreadable mod path', { path: entryPath, error: serializeError(error) });
        continue;
      }
      if (entry.isDirectory() || stats?.isDirectory()) {
        let canonicalEntry;
        try {
          canonicalEntry = normalizePath(fsModule.realpathSync(entryPath));
        } catch (_error) {
          canonicalEntry = normalizePath(entryPath);
        }
        if (!excludedDirectories.has(canonicalEntry)) {
          files.push(...listJarFilePathsRecursive(entryPath, options, visitedDirectories, seenFiles));
        }
      } else if ((entry.isFile() || stats?.isFile()) && entry.name.toLowerCase().endsWith('.jar')) {
        let canonicalFile;
        try {
          canonicalFile = normalizePath(fsModule.realpathSync(entryPath));
        } catch (_error) {
          canonicalFile = normalizePath(entryPath);
        }
        if (seenFiles.has(canonicalFile)) {
          info('Ignored duplicate JAR path (same file or symbolic link)', { path: entryPath, canonicalFile });
          continue;
        }
        seenFiles.add(canonicalFile);
        files.push(entryPath);
      }
    }
    return files;
  }

  function listActiveModJarPaths(modContext) {
    return listJarFilePathsRecursive(modContext.modsDir, {
      excludeDirectories: [
        getDisabledDir(modContext),
        pathModule.join(modContext.modsDir, '.x-launcher-staging')
      ]
    });
  }

  function deleteStoredCopies(modContext, identity, excludedPaths = []) {
    const excluded = new Set(excludedPaths.map(normalizePath));
    let removedCount = 0;
    for (const filePath of listJarFilePathsRecursive(getLibraryDir(modContext))) {
      if (excluded.has(normalizePath(filePath))) {
        continue;
      }
      if (getLocalModIdentity(filePath) !== identity) {
        continue;
      }
      tryUnlink(filePath);
      if (!fsModule.existsSync(filePath)) {
        removedCount += 1;
      }
    }
    return removedCount;
  }

  function getStoredCopiesForIdentity(modContext, identity) {
    return listJarFilePathsRecursive(getLibraryDir(modContext))
      .filter((filePath) => getLocalModIdentity(filePath) === identity);
  }

  function reconcileExternallyDeletedMods(modContext, state, warnings) {
    const currentPaths = listActiveModJarPaths(modContext)
      .concat(listJarFilePaths(getDisabledDir(modContext)));
    const currentIdentities = new Set(currentPaths.map((filePath) => getLocalModIdentity(filePath)));
    const missing = (state.observedMods || []).filter((entry) => (
      entry?.path && !fsModule.existsSync(entry.path) && entry.identity && !currentIdentities.has(entry.identity)
    ));

    for (const entry of missing) {
      const projectId = String(entry.projectId || '').trim();
      if (projectId && isProtectedProject(projectId, state.projects?.[projectId], modContext)) {
        continue;
      }
      const removedBackups = deleteStoredCopies(modContext, entry.identity);
      if (projectId) {
        delete state.projects[projectId];
        state.disabledProjects = (state.disabledProjects || []).filter((id) => id !== projectId);
        state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
        delete state.disabledProjectReasons[projectId];
        state.activeSync.files = (state.activeSync.files || []).filter((item) => item.projectId !== projectId);
      }
      recordDecision(state, 'recognized-external-mod-removal', {
        identity: entry.identity,
        fileName: entry.fileName,
        projectId,
        removedBackups
      });
      warnings.push(`${entry.fileName || 'Mod'}: externe Löschung erkannt; ${removedBackups} gespeicherte Kopie(n) entfernt.`);
    }
  }

  function rememberObservedMods(modContext, state) {
    const managedByPath = new Map((state.activeSync?.files || []).map((entry) => [normalizePath(entry.targetPath), entry]));
    state.observedMods = listActiveModJarPaths(modContext)
      .concat(listJarFilePaths(getDisabledDir(modContext)))
      .map((filePath) => {
        const managed = managedByPath.get(normalizePath(filePath));
        return {
          path: filePath,
          fileName: pathModule.basename(filePath),
          identity: getLocalModIdentity(filePath, managed?.projectId),
          projectId: String(managed?.projectId || '').trim()
        };
      });
  }

  function normalizeId(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeSet(values) {
    return new Set((Array.isArray(values) ? values : [...(values || [])])
      .map((entry) => String(entry || '').trim())
      .filter(Boolean));
  }

  function uniqueStrings(values) {
    return [...new Set((Array.isArray(values) ? values : []).map((entry) => String(entry || '').trim()).filter(Boolean))];
  }

  function getStandardProjectIds(modContext = null) {
    if (String(modContext?.loader || '').trim().toLowerCase() === 'vanilla') {
      return new Set();
    }
    if (modContext?.type === 'pack') {
      return new Set([
        ...(modContext.installStandardMods ? requiredManagedSet : (normalizedFabricApiProjectId ? [normalizedFabricApiProjectId] : [])),
        ...requiredBundledMods.filter((mod) => isBundledModSelected(mod, modContext)).map((mod) => mod.projectId)
      ]);
    }
    return new Set([
      ...requiredManagedSet,
      ...requiredBundledMods.map((entry) => String(entry?.projectId || '').trim()).filter(Boolean)
    ]);
  }

  function isStandardProject(projectId, modContext = null) {
    const normalizedProjectId = String(projectId || '').trim();
    return normalizedProjectId && getStandardProjectIds(modContext).has(normalizedProjectId);
  }

  function markPendingStandardMod(state, projectId, minecraftVersion, reason, modContext = null) {
    const normalizedProjectId = String(projectId || '').trim();
    const normalizedMinecraftVersion = String(minecraftVersion || '').trim();
    if (!normalizedProjectId || !normalizedMinecraftVersion || !isStandardProject(normalizedProjectId, modContext)) {
      return;
    }
    state.pendingStandardMods = [
      ...(state.pendingStandardMods || []).filter((entry) => !(
        String(entry?.projectId || '').trim() === normalizedProjectId
        && String(entry?.minecraftVersion || '').trim() === normalizedMinecraftVersion
      )),
      {
        projectId: normalizedProjectId,
        minecraftVersion: normalizedMinecraftVersion,
        reason: String(reason || NO_COMPATIBLE_VERSION_REASON).trim(),
        checkedAt: new Date().toISOString()
      }
    ];
  }

  function clearPendingStandardMod(state, projectId, minecraftVersion) {
    const normalizedProjectId = String(projectId || '').trim();
    const normalizedMinecraftVersion = String(minecraftVersion || '').trim();
    state.pendingStandardMods = (state.pendingStandardMods || []).filter((entry) => !(
      String(entry?.projectId || '').trim() === normalizedProjectId
      && String(entry?.minecraftVersion || '').trim() === normalizedMinecraftVersion
    ));
  }

  function markPendingHiddenMod(state, projectId, minecraftVersion, reason, modContext = null) {
    const normalizedProjectId = String(projectId || '').trim();
    const normalizedMinecraftVersion = String(minecraftVersion || '').trim();
    const project = state?.projects?.[normalizedProjectId] || {};
    if (!normalizedProjectId || !normalizedMinecraftVersion || !isHiddenProject(normalizedProjectId, project, modContext)) {
      return;
    }
    state.pendingHiddenMods = [
      ...(state.pendingHiddenMods || []).filter((entry) => !(
        String(entry?.projectId || '').trim() === normalizedProjectId
        && String(entry?.minecraftVersion || '').trim() === normalizedMinecraftVersion
      )),
      { projectId: normalizedProjectId, minecraftVersion: normalizedMinecraftVersion, reason: String(reason || NO_COMPATIBLE_VERSION_REASON).trim(), checkedAt: new Date().toISOString() }
    ];
  }

  function clearPendingHiddenMod(state, projectId, minecraftVersion) {
    const normalizedProjectId = String(projectId || '').trim();
    const normalizedMinecraftVersion = String(minecraftVersion || '').trim();
    state.pendingHiddenMods = (state.pendingHiddenMods || []).filter((entry) => !(
      String(entry?.projectId || '').trim() === normalizedProjectId
      && String(entry?.minecraftVersion || '').trim() === normalizedMinecraftVersion
    ));
  }

  function getPendingStandardMods(state, minecraftVersion, modContext = null) {
    const normalizedMinecraftVersion = String(minecraftVersion || '').trim();
    return (state.pendingStandardMods || []).filter((entry) => (
      String(entry?.minecraftVersion || '').trim() === normalizedMinecraftVersion
      && isStandardProject(entry?.projectId, modContext)
    ));
  }

  function isPendingStandardMod(state, projectId, minecraftVersion, modContext = null) {
    return getPendingStandardMods(state, minecraftVersion, modContext)
      .some((entry) => String(entry.projectId || '').trim() === String(projectId || '').trim());
  }

  function isProtectedProject(projectId, project = {}, modContext = null) {
    if (modContext?.type === 'pack') {
      return protectedProjectSet.has(projectId)
        || requiredManagedSet.has(projectId)
        || projectId === normalizedFabricApiProjectId
        || normalizeId(project?.slug || '') === 'fabric-api'
        || requiredBundledMods.some((mod) => mod.projectId === projectId && isBundledModSelected(mod, modContext));
    }
    return protectedProjectSet.has(projectId)
      || requiredManagedSet.has(projectId)
      || requiredBundledMods.some((entry) => String(entry?.projectId || '').trim() === projectId);
  }

  function isFabricApiProject(projectId, project = {}) {
    return projectId === normalizedFabricApiProjectId || normalizeId(project?.slug || projectId) === 'fabric-api';
  }

  function canDisableProject(projectId, project = {}, modContext = null) {
    return !isFabricApiProject(projectId, project)
      && (requiredBundledMods.some((mod) => mod.projectId === projectId && mod.canDisable)
        || isHiddenProject(projectId, project, modContext) || !isProtectedProject(projectId, project, modContext));
  }

  function canDisableLocalFile(filePath, state, modContext) {
    const manifestId = normalizeId(readFabricManifest(filePath)?.id || '');
    const projectId = findManagedProjectIdForFile(state, filePath) || getRequiredProjectIdForLocalFile(filePath);
    return manifestId !== 'fabric-api' && (!projectId || canDisableProject(projectId, state.projects?.[projectId], modContext));
  }

  function comparableModId(value) {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function requiredProjectMatchesLocalIdentity(projectId, identity) {
    const normalizedProjectId = String(projectId || '').trim();
    const rawIdentity = String(identity || '').trim().toLowerCase();
    const localId = rawIdentity.startsWith('fabric:')
      ? rawIdentity.slice('fabric:'.length)
      : rawIdentity;
    const localComparable = comparableModId(localId);
    if (!normalizedProjectId || !localComparable) {
      return false;
    }
    if (comparableModId(normalizedProjectId) === localComparable) {
      return true;
    }
    for (const [alias, canonicalProjectId] of aliasMap.entries()) {
      if (String(canonicalProjectId || '').trim() === normalizedProjectId && comparableModId(alias) === localComparable) {
        return true;
      }
    }
    return false;
  }

  function getRequiredProjectIdForLocalFile(filePath) {
    const identity = getLocalModIdentity(filePath);
    const fabricModId = String(identity || '').startsWith('fabric:')
      ? String(identity).slice('fabric:'.length)
      : '';
    const mappedProjectId = fabricModProjectMap.get(normalizeId(fabricModId));
    if (mappedProjectId && requiredManagedSet.has(mappedProjectId)) {
      return mappedProjectId;
    }
    for (const projectId of requiredManagedSet) {
      if (requiredProjectMatchesLocalIdentity(projectId, identity)) {
        return projectId;
      }
    }
    return '';
  }

  function isHiddenProject(projectId, project = {}, modContext = null) {
    if (modContext?.type === 'pack') {
      if (!modContext.installStandardMods) {
        return false;
      }
      if (isStandardProject(projectId, modContext)) {
        return true;
      }
    }
    if (isXClientModEntry({ projectId, slug: project?.slug, name: project?.title })) {
      return true;
    }
    if (project?.showInModsTab === true) {
      return false;
    }
    // Voice Chat Names should never be hidden
    const normalizedProjectId = normalizeId(projectId);
    const slug = normalizeId(project?.slug || '');
    if (normalizedProjectId === 'AcHVdC8l' || slug === 'voicechat-names' || slug === 'voice-chat-names') {
      return false;
    }
    return project?.installationSource === 'dependency'
      || hiddenProjectSet.has(projectId)
      || hiddenSlugSet.has(slug);
  }

  function getProjectDisplayName(projectId, project = {}, fallback = '') {
    const canonicalName = [projectId, project?.slug, project?.title]
      .map(normalizeId)
      .map((key) => projectDisplayNameMap.get(key) || '')
      .find(Boolean);
    return canonicalName || String(project?.title || fallback || projectId || '').trim();
  }

  function createManagedListEntry(projectId, fullPath, fileName, enabled, state, minecraftVersion, modContext = null) {
    const project = state.projects?.[projectId] || {};
    const versionEntry = project?.versions?.[minecraftVersion] || {};
    const compatibilityCheck = project?.compatibilityChecks?.[minecraftVersion] || {};
    const hidden = isHiddenProject(projectId, project, modContext);
    const originalName = getProjectDisplayName(projectId, project, fileName.replace(/\.jar$/i, ''));
    const alias = String(state.modAliases?.[`project:${normalizeId(projectId)}`] || '').trim();
    const manifest = readFabricManifest(fullPath) || {};
    const cacheKey = getArchiveCacheKey(fullPath);
    const cached = cacheKey ? localArchiveMetadataCache.get(cacheKey) : null;
    const archiveIconUrl = cached && Object.prototype.hasOwnProperty.call(cached, 'iconUrl')
      ? cached.iconUrl
      : getFabricManifestIconDataUrl(fullPath, manifest);
    if (cacheKey && (!cached || !Object.prototype.hasOwnProperty.call(cached, 'iconUrl'))) {
      localArchiveMetadataCache.set(cacheKey, { ...(cached || {}), manifest, iconUrl: archiveIconUrl });
    }

    const requiredBy = getRequiredByProjectIds(state, projectId, minecraftVersion);
    return {
      id: `project:${projectId}`,
      projectId,
      modId: manifest.id || '',
      slug: project.slug || '',
      name: alias || originalName,
      originalName,
      description: project.description || '',
      iconUrl: archiveIconUrl || project.iconUrl || '',
      isProtected: isProtectedProject(projectId, project, modContext),
      canDelete: !isProtectedProject(projectId, project, modContext) && requiredBy.length === 0,
      deleteBlockedReason: requiredBy.length
        ? `Required by ${requiredBy.map((id) => state.projects?.[id]?.title || id).join(', ')}`
        : '',
      requiredBy,
      installationSource: project.installationSource || 'manual',
      canDisable: canDisableProject(projectId, project, modContext),
      path: fullPath,
      size: getFileSize(fullPath),
      enabled: enabled && !(state.autoDisabledProjects || []).includes(projectId),
      autoDisabled: (state.autoDisabledProjects || []).includes(projectId),
      disabledReason: state.disabledProjectReasons?.[projectId]?.reason || '',
      managed: true,
      source: project.bundled ? 'bundled' : 'modrinth',
      sourceLabel: hidden ? 'Pflichtmod' : 'Modrinth',
      hiddenInModsTab: hidden,
      fileName,
      minecraftVersion,
      versionName: versionEntry.versionName || '',
      versionNumber: versionEntry.versionNumber || '',
      compatibleVersionAvailable: Boolean(compatibilityCheck.versionId && compatibilityCheck.fileName),
      compatibleVersionNumber: String(compatibilityCheck.versionNumber || ''),
      lastUpdated: getFileMtime(fullPath)
    };
  }

  function createLocalListEntry(fullPath, fileName, enabled, state, modContext = null) {
    const manifest = readFabricManifest(fullPath) || {};
    const cacheKey = getArchiveCacheKey(fullPath);
    const cached = cacheKey ? localArchiveMetadataCache.get(cacheKey) : null;
    const manifestName = String(manifest.name || '').trim();
    const manifestDescription = typeof manifest.description === 'string'
      ? manifest.description.trim()
      : '';
    const manifestVersion = String(manifest.version || '').trim();
    const manifestId = normalizeId(manifest.id || '');
    const hidden = modContext?.type !== 'pack' && hiddenSlugSet.has(manifestId);
    const originalName = manifestName || fileName.replace(/\.jar$/i, '');
    const alias = String(state?.modAliases?.[getLocalModIdentity(fullPath)] || '').trim();
    const keptLocal = isKeptLocalMod(state, fullPath, fileName);
    return {
      id: `file:${fullPath}`,
      projectId: '',
      modId: manifestId,
      slug: '',
      name: alias || originalName,
      originalName,
      description: manifestDescription,
      iconUrl: cached && Object.prototype.hasOwnProperty.call(cached, 'iconUrl')
        ? cached.iconUrl
        : (() => {
            const iconUrl = getFabricManifestIconDataUrl(fullPath, manifest);
            if (cacheKey) localArchiveMetadataCache.set(cacheKey, { ...(cached || {}), manifest, iconUrl });
            return iconUrl;
          })(),
      isProtected: hidden,
      canDisable: canDisableLocalFile(fullPath, state, modContext),
      path: fullPath,
      size: getFileSize(fullPath),
      enabled,
      autoDisabled: false,
      disabledReason: enabled ? '' : 'Ausgeschaltet.',
      managed: false,
      source: 'manual',
      sourceLabel: hidden ? 'Pflichtmod' : (keptLocal ? 'Behalten' : 'Manuell'),
      keptLocal,
      hiddenInModsTab: hidden,
      fileName,
      minecraftVersion: '',
      versionName: manifestVersion,
      versionNumber: manifestVersion,
      lastUpdated: getFileMtime(fullPath)
    };
  }

  function isLauncherManagedPath(modContext, state, filePath) {
    const normalized = normalizePath(filePath);
    if ((state?.activeSync?.files || []).some((entry) => (
      normalizePath(entry?.targetPath || '') === normalized
      || normalizePath(entry?.libraryPath || '') === normalized
    ))) {
      return true;
    }
    if (isInside(getLibraryDir(modContext), filePath)) {
      return true;
    }
    for (const project of Object.values(state?.projects || {})) {
      for (const versionEntry of Object.values(project?.versions || {})) {
        if (normalizePath(versionEntry?.libraryPath || '') === normalized) {
          return true;
        }
      }
    }
    return false;
  }

  function isUserImportedModFile(modContext, state, filePath) {
    if (!filePath || !fsModule.existsSync(filePath)) {
      return false;
    }
    if (isLauncherManagedPath(modContext, state, filePath)) {
      return false;
    }
    if (isInside(getLibraryDir(modContext), filePath) || isInside(getRemovedDir(modContext), filePath)) {
      return false;
    }
    return true;
  }

  function findManagedProjectIdForFile(state, filePath) {
    const normalized = normalizePath(filePath);
    let sha1 = '';
    try { sha1 = hashFile(filePath).toLowerCase(); } catch (_error) { /* identity fallback */ }
    for (const [projectId, project] of Object.entries(state?.projects || {})) {
      for (const versionEntry of Object.values(project?.versions || {})) {
        if (normalizePath(versionEntry?.libraryPath || '') === normalized) {
          return projectId;
        }
        if (sha1 && versionEntry?.sha1 && String(versionEntry.sha1).toLowerCase() === sha1) {
          return projectId;
        }
      }
    }
    const activeMatch = (state?.activeSync?.files || []).find((entry) => (
      normalizePath(entry?.targetPath || '') === normalized
      || normalizePath(entry?.libraryPath || '') === normalized
    ));
    return String(activeMatch?.projectId || '').trim();
  }

  function isKeptLocalMod(state, filePath, fileName = '') {
    const identity = getLocalModIdentity(filePath);
    let sha1 = '';
    try { sha1 = hashFile(filePath).toLowerCase(); } catch (_error) { /* identity/name fallback */ }
    const name = String(fileName || pathModule.basename(filePath)).toLowerCase();
    return (state?.keptLocalMods || []).some((entry) => (
      entry.identity && entry.identity === identity
      || entry.sha1 && sha1 && entry.sha1 === sha1
      || entry.fileName && entry.fileName.toLowerCase() === name
    ));
  }

  function rememberKeptLocalMod(state, filePath) {
    const entry = {
      identity: getLocalModIdentity(filePath),
      fileName: pathModule.basename(filePath),
      sha1: hashFile(filePath).toLowerCase(),
      keptAt: new Date().toISOString()
    };
    state.keptLocalMods = [
      ...(state.keptLocalMods || []).filter((item) => item.identity !== entry.identity && item.sha1 !== entry.sha1),
      entry
    ];
    recordDecision(state, 'kept-local-mod', { identity: entry.identity, fileName: entry.fileName });
  }

  function getRequiredBundledMod(projectId) {
    return requiredBundledMods.find((entry) => String(entry?.projectId || '').trim() === projectId);
  }

  function listManagedFilesForProject(modContext, projectId, minecraftVersion, state) {
    return (state.activeSync?.files || []).filter((entry) => entry.projectId === projectId && entry.minecraftVersion === minecraftVersion);
  }

  function isStaleManagedVersion(versionEntry, minecraftVersion) {
    if (!versionEntry?.libraryPath || !fsModule.existsSync(versionEntry.libraryPath)) {
      return true;
    }
    if (versionEntry.sha1 && !verifyHash(versionEntry.libraryPath, versionEntry.sha1)) {
      return true;
    }
    const updatedAt = Date.parse(versionEntry.updatedAt || '');
    if (!updatedAt) {
      return false;
    }
    return Date.now() - updatedAt > COMPAT_CACHE_TTL_MS;
  }

  async function resolveRequiredDependencies(versionEntry, minecraftVersion, modContext, state, options = {}) {
    const dependencyEntries = [];
    const visited = options.visited instanceof Set ? options.visited : new Set();
    const dependencies = Array.isArray(versionEntry?.dependencyConstraints)
      ? versionEntry.dependencyConstraints
      : (Array.isArray(versionEntry?.dependencies) ? versionEntry.dependencies : []);
    for (const dependency of dependencies) {
      const dependencyType = String(dependency?.dependency_type || dependency?.dependencyType || '').trim().toLowerCase();
      if (dependencyType !== 'required') {
        continue;
      }

      let dependencyProjectId = String(dependency.project_id || dependency.projectId || '').trim();
      if (!dependencyProjectId && (dependency.version_id || dependency.versionId)) {
        try {
          const dependencyVersion = await fetchVersion(dependency.version_id || dependency.versionId, options);
          dependencyProjectId = String(dependencyVersion?.project_id || '').trim();
        } catch (error) {
          warn('Failed to resolve dependency project id from version id', { dependency, error: serializeError(error) });
        }
      }

      dependencyProjectId = aliasMap.get(normalizeId(dependencyProjectId)) || dependencyProjectId;
      if (!dependencyProjectId || visited.has(dependencyProjectId)) {
        continue;
      }
      visited.add(dependencyProjectId);

      try {
        await ensureProjectInstalled(dependencyProjectId, minecraftVersion, modContext, state, {
          ...options,
          repairInPlace: false,
          keepEnabledOnFailure: Boolean(options.repairInPlace || options.keepEnabledOnFailure),
          replacementModId: undefined,
          replacementPaths: undefined,
          validateCandidate: undefined,
          visited,
          requiredVersionId: String(dependency.version_id || '').trim(),
          requiredVersionRequirements: [],
          forceRefresh: false,
          parentProjectId: options.parentProjectId || '',
          installationSource: 'dependency'
        });
        dependencyEntries.push({
          projectId: dependencyProjectId,
          versionId: String(dependency.version_id || dependency.versionId || '').trim(),
          dependencyType: 'required'
        });
      } catch (error) {
        if (!options.repairInPlace && !options.keepEnabledOnFailure
          && !isProtectedProject(dependencyProjectId, state.projects?.[dependencyProjectId], modContext)) {
          state.autoDisabledProjects = uniqueStrings([...(state.autoDisabledProjects || []), dependencyProjectId]);
          state.disabledProjectReasons = {
            ...(state.disabledProjectReasons || {}),
            [dependencyProjectId]: {
              reason: error.message,
              checkedAt: new Date().toISOString()
            }
          };
        }
        throw new Error(`Dependency ${dependencyProjectId} could not be installed: ${error.message}`);
      }
    }

    for (const dependency of dependencies) {
      if (String(dependency?.dependency_type || dependency?.dependencyType || '').trim().toLowerCase() !== 'incompatible') {
        continue;
      }
      const dependencyProjectId = aliasMap.get(normalizeId(dependency.project_id || dependency.projectId || '')) || String(dependency.project_id || dependency.projectId || '').trim();
      if (dependencyProjectId && state.projects?.[dependencyProjectId]
          && !(state.disabledProjects || []).includes(dependencyProjectId)
          && !(state.autoDisabledProjects || []).includes(dependencyProjectId)) {
        throw new Error(`Konflikt mit inkompatibler Mod ${dependencyProjectId}.`);
      }
    }

    return dependencyEntries;
  }

  async function ensureProjectInstalled(projectReference, minecraftVersion, modContext, state, options = {}) {
    const requestedProjectId = resolveProjectId(projectReference);
    if ((options.migrationDownload || options.preserveManualDisables) && (state.disabledProjects || []).includes(requestedProjectId)) {
      throw createIncompatibleModError(`${requestedProjectId} is manually disabled.`);
    }
    if (options.installationSource === 'dependency') {
      const installedDependency = findCompatibleActiveDependency(requestedProjectId, minecraftVersion, modContext, options);
      if (installedDependency) {
        const existingState = state.projects[requestedProjectId];
        logger.info('[MOD-RESOLVER] Kept', {
          projectId: requestedProjectId,
          modId: installedDependency.modId,
          version: installedDependency.version,
          reason: 'compatible dependency already active'
        });
        return existingState || { projectId: requestedProjectId, installedLocally: true };
      }
    }
    const project = await fetchProject(projectReference, options);
    if (projectType(project) !== 'mod') {
      throw new Error(`${project.title || resolveProjectId(projectReference)} is not a mod.`);
    }

    const projectId = resolveProjectId(project);
    const projectState = state.projects[projectId] || { projectId, versions: {} };
    const visitedProjects = options.visited instanceof Set ? new Set(options.visited) : new Set();
    visitedProjects.add(projectId);
    const requestedSource = options.installationSource === 'dependency' ? 'dependency' : 'manual';
    // A direct install permanently promotes a dependency to manual ownership.
    // Dependency installs never demote an existing manual installation.
    projectState.installationSource = projectState.installationSource === 'manual' || requestedSource === 'manual'
      ? 'manual'
      : 'dependency';
    const existingVersion = projectState.versions?.[minecraftVersion];
    let needsInstall = !existingVersion
      || !existingVersion.libraryPath
      || !fsModule.existsSync(existingVersion.libraryPath)
      || !cachedVersionSupportsMinecraft(existingVersion, minecraftVersion)
      || (existingVersion.sha1 && !await verifyHashAsync(existingVersion.libraryPath, existingVersion.sha1))
      || options.forceRefresh
      || (options.requiredVersionId && String(existingVersion.versionId || '').trim() !== String(options.requiredVersionId).trim())
      || (Array.isArray(options.requiredVersionRequirements) && options.requiredVersionRequirements.some((requirement) => (
        !modVersionSatisfies(requirement, existingVersion.versionNumber || existingVersion.versionName || '')
      )));

    if (!needsInstall) {
      try {
        assertArchiveProfileCompatibility(existingVersion.libraryPath, modContext, projectId);
        await resolveRequiredDependencies(existingVersion, minecraftVersion, modContext, state, {
          ...options,
          visited: visitedProjects
        });
        const enrichedProjectState = {
          ...projectState,
          projectId,
          slug: String(project.slug || projectState.slug || '').trim(),
          title: String(project.title || projectState.title || projectId).trim(),
          description: String(project.description || projectState.description || '').trim(),
          iconUrl: String(project.icon_url || projectState.iconUrl || '').trim(),
          projectType: 'mod'
        };
        state.projects[projectId] = enrichedProjectState;
        state.autoDisabledProjects = (state.autoDisabledProjects || []).filter(id => id !== projectId);
        if (!(state.disabledProjects || []).includes(projectId)) delete state.disabledProjectReasons[projectId];
        clearPendingStandardMod(state, projectId, minecraftVersion);
        clearPendingHiddenMod(state, projectId, minecraftVersion);
        return enrichedProjectState;
      } catch (error) {
        if (error?.code !== 'INCOMPATIBLE_MOD' && !options.adaptToVersion) {
          throw error;
        }
        needsInstall = true;
      }
    }

    const versions = await fetchVersions(projectId, options);
    const selection = chooseCompatibleVersion(versions, minecraftVersion, {
      loader: modContext?.loader || 'fabric',
      preferLatest: Boolean(options.repairInPlace),
      requiredVersionId: options.requiredVersionId,
      requiredVersionRequirements: options.requiredVersionRequirements
    });
    if (!selection.selected) {
      if (!options.repairInPlace && !options.keepEnabledOnFailure) {
        disableManagedProject(modContext, state, projectId, NO_COMPATIBLE_VERSION_REASON);
        markPendingStandardMod(state, projectId, minecraftVersion, NO_COMPATIBLE_VERSION_REASON, modContext);
      }
      recordDecision(state, 'no-compatible-version', {
        projectId,
        reason: NO_COMPATIBLE_VERSION_REASON,
        minecraftVersion
      });
      if (options.allowUnavailableMods) {
        return state.projects[projectId] || projectState;
      }
      throw createMissingVersionError(`${project.title || projectId}: ${NO_COMPATIBLE_VERSION_REASON}`);
    }

    let selected = null;
    let fileEntry = null;
    let expectedSha1 = '';
    let targetLibraryPath = '';
    if (options.operationTracker) {
      options.operationTracker.update({
        Stage: 'InstallingMods',
        CurrentMod: String(project.title || projectId),
        Status: 'Running'
      });
    }
    for (const candidate of selection.compatible) {
      const candidateFile = selectPrimaryJarFile(candidate);
      if (!candidateFile || shouldPurgeModFile(candidateFile.filename)) {
        continue;
      }
      const candidateSha1 = String(candidateFile.hashes?.sha1 || '').trim();
      if (candidateSha1 && options.excludedFileSha1s?.includes(candidateSha1)) continue;
      const candidateLibraryPath = pathModule.join(
        getLibraryDir(modContext),
        safeName(projectId),
        safeName(String(candidate.id || candidate.version_number || minecraftVersion)),
        ...(options.repairInPlace ? [`.repair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`] : []),
        safeJarName(candidateFile.filename)
      );
      ensureDir(pathModule.dirname(candidateLibraryPath));
      logger.info('[MOD-RESOLVER] Installing', {
        projectId,
        version: candidate.version_number || candidate.name || candidate.id,
        reason: options.requiredVersionRequirements?.length ? 'shared dependency constraints' : 'selected compatible version'
      });
      await downloadFile(candidateFile.url, candidateLibraryPath, candidateSha1);
      try {
        const specialized = options.repairInPlace
          ? await selectCompatibleBundleVariants(candidateLibraryPath, minecraftVersion) : false;
        assertArchiveProfileCompatibility(candidateLibraryPath, modContext, projectId);
        options.validateCandidate?.(candidateLibraryPath);
        if (options.repairInPlace) {
          assertRepairCandidateCompatible(candidateLibraryPath, modContext, options);
        }
        selected = candidate;
        fileEntry = candidateFile;
        expectedSha1 = (!specialized && candidateSha1) || (fsModule === fs
          ? await verifiedFileHashes.read(candidateLibraryPath)
          : hashFile(candidateLibraryPath));
        targetLibraryPath = candidateLibraryPath;
        break;
      } catch (error) {
        logger.warn('[MOD-RESOLVER] Rejected internally incompatible Modrinth JAR', {
          projectId,
          version: candidate.version_number || candidate.name || candidate.id,
          minecraftVersion,
          error: error.message
        });
        if (!options.migrationDownload && !options.validateCandidate) tryUnlink(candidateLibraryPath);
      }
    }
    if (!selected || !fileEntry || !targetLibraryPath) {
      if (!options.repairInPlace && !options.keepEnabledOnFailure) {
        disableManagedProject(modContext, state, projectId, NO_COMPATIBLE_VERSION_REASON);
        markPendingStandardMod(state, projectId, minecraftVersion, NO_COMPATIBLE_VERSION_REASON, modContext);
      }
      throw createMissingVersionError(`${project.title || projectId}: Keine intern kompatible Fabric-JAR für Minecraft ${minecraftVersion} verfügbar.`);
    }

    const dependencies = options.skipRequiredDependencies ? [] : await resolveRequiredDependencies(selected, minecraftVersion, modContext, state, {
      ...options,
      visited: visitedProjects
    });

    state.projects[projectId] = {
      ...projectState,
      projectId,
      slug: String(project.slug || projectState.slug || '').trim(),
      title: String(project.title || projectState.title || projectId).trim(),
      description: String(project.description || projectState.description || '').trim(),
      iconUrl: String(project.icon_url || projectState.iconUrl || '').trim(),
      projectType: 'mod',
      installationSource: projectState.installationSource,
      versions: {
        ...(projectState.versions || {}),
        [minecraftVersion]: {
          versionId: String(selected.id || '').trim(),
          versionName: String(selected.name || selected.version_number || '').trim(),
          versionNumber: String(selected.version_number || '').trim(),
          versionType: String(selected.version_type || '').trim(),
          fileName: safeJarName(fileEntry.filename),
          libraryPath: targetLibraryPath,
          sha1: expectedSha1,
          sourceSha1: String(fileEntry.hashes?.sha1 || '').trim(),
          loaders: Array.isArray(selected.loaders) ? selected.loaders : [],
          gameVersions: Array.isArray(selected.game_versions) ? selected.game_versions : [],
          dependencies,
          dependencyConstraints: Array.isArray(selected.dependencies)
            ? selected.dependencies.map((dependency) => ({
                projectId: String(dependency.project_id || '').trim(),
                versionId: String(dependency.version_id || '').trim(),
                dependencyType: String(dependency.dependency_type || '').trim().toLowerCase()
              })).filter((dependency) => dependency.projectId || dependency.versionId)
            : [],
          updatedAt: new Date().toISOString()
        }
      }
    };
    clearPendingStandardMod(state, projectId, minecraftVersion);
    clearPendingHiddenMod(state, projectId, minecraftVersion);

    state.disabledProjects = (state.disabledProjects || []).filter((id) => id !== projectId);
    state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
    delete state.disabledProjectReasons[projectId];
    recordDecision(state, 'installed-managed-project', { projectId, minecraftVersion, libraryPath: targetLibraryPath });
    if (typeof options.onProjectInstalled === 'function') {
      options.onProjectInstalled(projectId, project.title || projectId);
    }
    logger.info('[MOD-RESOLVER] Validation passed', {
      projectId,
      version: selected.version_number || selected.name || selected.id,
      minecraftVersion,
      loader: modContext?.loader || 'fabric'
    });
    return state.projects[projectId];
  }

  function disableManagedProject(modContext, state, projectId, reason) {
    const project = state.projects?.[projectId] || {};
    if (launchRequiredManagedSet.has(projectId)) {
      markPendingStandardMod(state, projectId, modContext?.minecraftVersion, reason, modContext);
      recordDecision(state, 'required-project-unavailable', { projectId, reason });
      logger.warn('[MOD-RESOLVER] Required mod unavailable', { projectId, reason });
      return project.title || projectId;
    }
    state.autoDisabledProjects = uniqueStrings([...(state.autoDisabledProjects || []), projectId]);
    state.disabledProjectReasons = {
      ...(state.disabledProjectReasons || {}),
      [projectId]: { reason, checkedAt: new Date().toISOString() }
    };
    markPendingHiddenMod(state, projectId, modContext?.minecraftVersion, reason, modContext);
    recordDecision(state, 'disabled-incompatible-project', { projectId, reason });
    logger.warn('[MOD-RESOLVER] Disabled', { projectId, reason: reason || NO_COMPATIBLE_VERSION_REASON });
    return project.title || projectId;
  }

  async function selectCompatibleBundleVariants(filePath, minecraftVersion) {
    const manifest = readFabricManifest(filePath);
    const jars = Array.isArray(manifest?.jars) ? manifest.jars : [];
    if (jars.length < 2) return false;
    const byId = new Map();
    for (const jar of jars) {
      const name = jar?.file;
      if (typeof name !== 'string') continue;
      const bytes = readZipBufferEntry(filePath, name);
      const nested = bytes && readFabricManifestFromBuffer(bytes);
      if (!nested?.id) continue;
      const variants = byId.get(nested.id) || [];
      const compatible = (!nested.depends?.minecraft || modVersionSatisfies(nested.depends.minecraft, minecraftVersion))
        && (!nested.breaks?.minecraft || !modVersionSatisfies(nested.breaks.minecraft, minecraftVersion));
      variants.push({ name, compatible });
      byId.set(nested.id, variants);
    }
    const excluded = new Set();
    for (const variants of byId.values()) {
      // Only substitute alternatives of the SAME mod ID. An incompatible
      // dependency with no compatible alternative must still fail validation.
      if (variants.length < 2 || !variants.some(variant => variant.compatible)) continue;
      for (const variant of variants) if (!variant.compatible) excluded.add(variant.name);
    }
    if (!excluded.size) return false;
    const keep = jars.map(jar => jar.file).filter(name => !excluded.has(name));
    const temporary = `${filePath}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.variants`;
    try {
      await nativeFileLoader.selectBundleVariants(filePath, temporary, keep);
      const result = readFabricManifest(temporary);
      if (JSON.stringify(result?.jars?.map(jar => jar.file)) !== JSON.stringify(keep)) {
        throw new Error('Die Auswahl der enthaltenen Mod-Varianten konnte nicht verifiziert werden.');
      }
      fsModule.renameSync(temporary, filePath);
      logger.info('[MOD-RESOLVER] Selected compatible bundled variants', {
        filePath, minecraftVersion, excludedEntries: [...excluded], keptEntries: keep
      });
      return true;
    } finally {
      tryUnlink(temporary);
    }
  }

  function cookeryEventApiRequired(records) {
    const consumer = records.find(record => record.modId === 'kaleidoscope_nether');
    if (!consumer) return false;
    const subscriber = readZipBufferEntry(consumer.filePath, 'com/bmt/kaleidoscope_nether/event/KNEventSubscriber.class');
    return Boolean(subscriber?.includes(Buffer.from('com/github/ysbbbbbb/kaleidoscopecookery/util/event/IKCEvent')));
  }

  async function inspectModRepair(modContext, minecraftVersion, state, { activeOnly = false, preserveManualDisables = false } = {}) {
    const activeFiles = listActiveModJarPaths(modContext);
    const activeIds = new Set(activeFiles.map(file => readFabricManifest(file)?.id).filter(Boolean));
    const archived = activeOnly ? [] : listJarFilePaths(getDisabledDir(modContext)).filter(file => {
      const id = readFabricManifest(file)?.id;
      if (!id || activeIds.has(id)) return false;
      const projectId = findManagedProjectIdForFile(state, file);
      if (preserveManualDisables && state.disabledProjects.includes(projectId)) return false;
      const wasAutomaticallyDisabled = state.autoDisabledProjects?.includes(projectId)
        || state.operationLog?.some(entry => entry.event === 'disabled-incompatible-mod'
          && pathModule.basename(entry.filePath || '') === pathModule.basename(file));
      return wasAutomaticallyDisabled;
    });
    activeFiles.push(...archived);
    const records = getActiveManifestRecords(modContext, activeFiles);
    const cookeryApiRequired = cookeryEventApiRequired(records);
    const providersFor = (id) => records.filter(record => record.modId === id
      || (Array.isArray(record.manifest.provides) && record.manifest.provides.includes(id)));
    const nodes = activeFiles.map(filePath => {
      const manifest = readFabricManifest(filePath) || {};
      const projectId = findManagedProjectIdForFile(state, filePath) || manifest.id || '';
      // Protection from user deletion does not make a mod mandatory for game
      // startup. Only launch-required projects (currently Fabric API) block
      // the repair planner from disabling an incompatible file.
      const protectedMod = launchRequiredManagedSet.has(projectId)
        || projectId === normalizedFabricApiProjectId;
      let reason = getArchiveClassTweakerIssue(filePath, modContext)
        || (archived.includes(filePath) ? 'Zuvor automatisch deaktivierte Mod wird neu installiert.' : '');
      const requires = [];
      for (const record of records.filter(record => record.filePath === filePath && !record.runtimeProvided)) {
        const metadata = record.manifest;
        if (record.modId === 'kaleidoscope_cookery' && cookeryApiRequired
          && !readZipBufferEntry(filePath, 'com/github/ysbbbbbb/kaleidoscopecookery/util/event/IKCEvent.class')) {
          reason = 'Kaleidoscope Nether benötigt die IKCEvent-API einer neueren Cookery-Version.';
        }
        if (minecraftVersion === '26.2' && record.modId === 'voicechat-names' && record.version === '1.0.0'
          && providersFor('voicechat').some(provider => /^2\.6\./u.test(provider.version))) {
          reason = 'Voice Chat Names 1.0.0 ist mit Simple Voice Chat 2.6.x inkompatibel.';
        }
        if (metadata.depends?.minecraft && !modVersionSatisfies(metadata.depends.minecraft, minecraftVersion)) {
          reason = `${record.modId} benötigt Minecraft ${JSON.stringify(metadata.depends.minecraft)}; ausgewählt: ${minecraftVersion}.`;
        }
        for (const [id, requirement] of Object.entries(metadata.breaks || {})) {
          const conflicting = id === 'minecraft'
            ? modVersionSatisfies(requirement, minecraftVersion)
            : providersFor(id).some(provider => modVersionSatisfies(requirement, provider.version));
          if (conflicting) reason = `${record.modId}: Konflikt mit ${id} (${JSON.stringify(requirement)}).`;
        }
        for (const [id, requirement] of Object.entries(metadata.depends || {})) {
          if (['minecraft', 'java', 'fabricloader'].includes(id)) continue;
          const providers = providersFor(id).filter(provider => modVersionSatisfies(requirement, provider.version));
          if (providers.length && !providers.some(provider => provider.runtimeProvided)) {
            requires.push([...new Set(providers.map(provider => provider.filePath))]);
          }
        }
      }
      return { path: filePath, protected: protectedMod, reason, requires };
    });
    const repairPlan = await nativeFileLoader.planModRepair(nodes);
    return { nodes, records, repairPlan };
  }

  function assertRepairCandidateCompatible(filePath, modContext, options) {
    const root = readFabricManifest(filePath);
    if (!root || (options.replacementModId && root.id !== options.replacementModId)) {
      throw createIncompatibleModError('Die Ersatzdatei enthält eine andere Mod-ID.');
    }
    const candidates = getActiveManifestRecords({ ...modContext, runtimeDependencyArchives: [] },
      uniqueStrings([filePath, ...(options.additionalArchives || [])]));
    const retained = getActiveManifestRecords(modContext).filter(record =>
      !options.replacementPaths?.includes(record.filePath));
    const all = [...retained, ...candidates];
    if (cookeryEventApiRequired(all)) {
      const cookery = all.find(record => record.modId === 'kaleidoscope_cookery');
      if (cookery && candidates.includes(cookery)
        && !readZipBufferEntry(cookery.filePath, 'com/github/ysbbbbbb/kaleidoscopecookery/util/event/IKCEvent.class')) {
        throw createIncompatibleModError('Kaleidoscope Nether benötigt die IKCEvent-API; diese Cookery-Datei enthält sie nicht.');
      }
    }
    const provides = (record, id) => record.modId === id || record.manifest.provides?.includes(id);
    for (const record of candidates) {
      const metadata = record.manifest;
      const mc = modContext.minecraftVersion;
      if (mc === '26.2' && record.modId === 'voicechat-names' && record.version === '1.0.0'
        && retained.some(other => other.modId === 'voicechat' && /^2\.6\./u.test(other.version))) {
        throw createIncompatibleModError('Voice Chat Names 1.0.0 ist mit Simple Voice Chat 2.6.x inkompatibel.');
      }
      if ((metadata.depends?.minecraft && !modVersionSatisfies(metadata.depends.minecraft, mc))
        || (metadata.breaks?.minecraft && modVersionSatisfies(metadata.breaks.minecraft, mc))) {
        throw createIncompatibleModError(`${record.modId} im Ersatz-JAR ist mit Minecraft ${mc} inkompatibel.`);
      }
      const loader = modContext.loaderVersion;
      if (loader && ((metadata.depends?.fabricloader && !modVersionSatisfies(metadata.depends.fabricloader, loader))
          || (metadata.breaks?.fabricloader && modVersionSatisfies(metadata.breaks.fabricloader, loader)))) {
        throw createIncompatibleModError(`${record.modId} is incompatible with Fabric Loader ${loader}.`);
      }
    }
    for (const record of all) {
      const isCandidate = candidates.includes(record);
      for (const [id, requirement] of Object.entries(record.manifest.breaks || {})) {
        if (all.some(other => (isCandidate || candidates.includes(other))
          && provides(other, id) && modVersionSatisfies(requirement, other.version))) {
          throw createIncompatibleModError(`${record.modId}: Konflikt mit ${id}.`);
        }
      }
      for (const [id, requirement] of Object.entries(record.manifest.depends || {})) {
        if (['minecraft', 'java', 'fabricloader'].includes(id)) continue;
        const providers = all.filter(other => provides(other, id));
        // Missing dependencies are installed by the existing dependency resolver.
        if (!options.pendingRepairModIds?.includes(id)
          && (providers.length || (isCandidate && options.requirePresentDependencies))
          && (isCandidate || candidates.some(other => provides(other, id)))
          && !providers.some(other => modVersionSatisfies(requirement, other.version))) {
          throw createIncompatibleModError(`${record.modId} benötigt ${id} ${JSON.stringify(requirement)}.`);
        }
      }
    }
  }

  async function reinstallIncompatibleMods(modContext, minecraftVersion, state, warnings, options = {}) {
    const repaired = [];
    const attempted = new Set();
    const visitedConfigurations = new Set();
    for (let pass = 0; pass < 32; pass += 1) {
      const { nodes, records, repairPlan } = await inspectModRepair(modContext, minecraftVersion, state, options);
      const broken = nodes.filter(node => node.reason && Object.hasOwn(repairPlan.disabled, node.path));
      if (!broken.length) return repaired;
      const configuration = nodes.map(node => `${node.path}:${hashFile(node.path)}`).sort().join('\n');
      if (visitedConfigurations.has(configuration)) break;
      visitedConfigurations.add(configuration);
      let installed = false;
      const failures = [];
      for (const issue of broken) {
        // Prefer replacing the reporting mod; if no compatible build exists,
        // try upgrading the other endpoint of its hard conflict instead.
        const paths = [issue.path];
        for (const record of records.filter(record => record.filePath === issue.path)) {
          for (const [id, requirement] of Object.entries(record.manifest.breaks || {})) {
            paths.push(...records.filter(other => !other.runtimeProvided
              && (other.modId === id || other.manifest.provides?.includes(id))
              && modVersionSatisfies(requirement, other.version)).map(other => other.filePath));
          }
          if (record.modId === 'kaleidoscope_cookery' && cookeryEventApiRequired(records)) {
            paths.push(...records.filter(other => other.manifest.depends?.kaleidoscope_cookery && !other.runtimeProvided)
              .map(other => other.filePath));
          }
        }
        // Upgrade hard-conflict partners before falling back to an older base
        // mod: addons may rely on APIs omitted by their loose manifest ranges.
        const orderedPaths = records.some(record => record.filePath === issue.path
          && Object.entries(record.manifest.breaks || {}).some(([id, requirement]) => id !== 'minecraft'
            && records.some(other => (other.modId === id || other.manifest.provides?.includes(id))
              && modVersionSatisfies(requirement, other.version))))
          ? [...paths.slice(1), paths[0]] : paths;
        for (const sourcePath of [...new Set(orderedPaths)]) {
          const manifest = readFabricManifest(sourcePath);
          if (!manifest?.id) continue;
          const signature = `${sourcePath}:${hashFile(sourcePath)}`;
          if (attempted.has(signature)) continue;
          attempted.add(signature);
          const draft = JSON.parse(JSON.stringify(state));
          let reference = findManagedProjectIdForFile(state, sourcePath)
            || fabricModProjectMap.get(normalizeId(manifest.id)) || aliasMap.get(normalizeId(manifest.id));
          try {
            if (!reference) {
              try { reference = (await fetchVersionByHash(hashFile(sourcePath))).project_id; }
              catch { /* Locally built files can still be resolved by their mod ID. */ }
            }
            reference = reference || resolveDependencyProjectReference(state, manifest.id);
            options.operationTracker?.update({ Stage: 'InstallingMods', CurrentMod: manifest.name || manifest.id,
              CurrentModStatus: 'Passende Mod-Version wird neu installiert...', Status: 'Running' });
            const replacementPaths = uniqueStrings([sourcePath, ...listActiveModJarPaths(modContext)
              .filter(file => readFabricManifest(file)?.id === manifest.id)]);
            const candidateOptions = { replacementModId: manifest.id, replacementPaths,
              pendingRepairModIds: sourcePath !== issue.path ? [readFabricManifest(issue.path)?.id].filter(Boolean) : [] };
            const cached = draft.projects?.[resolveProjectId(reference)]?.versions?.[minecraftVersion];
            let useVerifiedCache = false;
            if (sourcePath === issue.path && cached?.libraryPath && fsModule.existsSync(cached.libraryPath)
              && cachedVersionSupportsMinecraft(cached, minecraftVersion)
              && await verifyHashAsync(cached.libraryPath, cached.sha1 || '')) {
              try {
                assertArchiveProfileCompatibility(cached.libraryPath, modContext, resolveProjectId(reference));
                assertRepairCandidateCompatible(cached.libraryPath, modContext, candidateOptions);
                useVerifiedCache = true;
              } catch { /* A stale cached build must be downloaded again. */ }
            }
            const project = await ensureProjectInstalled(reference, minecraftVersion, modContext, draft, {
              ...options, forceRefresh: !useVerifiedCache, repairInPlace: true, allowUnavailableMods: false,
              ...candidateOptions,
              excludedFileSha1s: sourcePath !== issue.path ? [hashFile(sourcePath)] : [],
              visited: new Set()
            });
            const selectedVersion = project.versions[minecraftVersion];
            if (replacementPaths.length === 1 && normalizePath(pathModule.dirname(sourcePath)) === normalizePath(modContext.modsDir)
              && selectedVersion.sha1 === hashFile(sourcePath)) {
              throw new Error('Diese Mod-Version ist bereits installiert und löst den Konflikt nicht.');
            }
            const scope = new Set([project.projectId]);
            for (const id of scope) for (const dependency of getProjectDependencyIds(draft, id, minecraftVersion)) scope.add(dependency);
            // Adopt imported files into the transaction so they are replaced,
            // even when no managed state entry existed for them before.
            for (const file of replacementPaths) {
              if (!(draft.activeSync?.files || []).some(entry => normalizePath(entry.targetPath) === normalizePath(file))) {
                draft.activeSync.files.push({ projectId: project.projectId, targetPath: file, fileName: pathModule.basename(file), minecraftVersion });
              }
            }
            const repairWarnings = [];
            await copyManagedFiles(modContext, minecraftVersion, draft, repairWarnings, {
              projectScope: scope, preserveMods: false, operationTracker: options.operationTracker
            });
            await retireSupersededManagedFiles(modContext, draft, repairWarnings, { repairInPlace: true });
            Object.assign(state, draft);
            writeState(state, modContext);
            repaired.push(sourcePath);
            warnings.push(`${manifest.name || manifest.id}: passende Version für Minecraft ${minecraftVersion} neu installiert.`);
            recordDecision(state, 'reinstalled-incompatible-mod', { sourcePath, projectId: project.projectId, minecraftVersion });
            installed = true;
            attempted.clear();
            break;
          } catch (error) {
            failures.push(`${state.projects?.[reference]?.title || manifest.name || manifest.id}: ${error.message}`);
          }
        }
        if (installed) break;
      }
        if (!installed) {
          const blockedPaths = Array.isArray(repairPlan.blocked) ? repairPlan.blocked : [];
          const blockedPathSet = new Set(blockedPaths.map(path => normalizePath(path)));
          const plannedDisabledPaths = Object.entries(repairPlan.disabled || {})
            .filter(([filePath]) => !blockedPathSet.has(normalizePath(filePath)));
          if (plannedDisabledPaths.length) {
            for (const [filePath, reason] of plannedDisabledPaths) {
              const projectId = findManagedProjectIdForFile(state, filePath)
                || getRequiredProjectIdForLocalFile(filePath)
                || '';
              if (projectId && launchRequiredManagedSet.has(projectId)) continue;
              const insideActiveMods = isInside(modContext.modsDir, filePath);
              if (insideActiveMods && fsModule.existsSync(filePath)) {
                try {
                  movePreserving(filePath, getDisabledDir(modContext));
                } catch (moveError) {
                  warnings.push(`${pathModule.basename(filePath)} could not be disabled: ${moveError.message}`);
                  continue;
                }
              }
              if (projectId) {
                disableManagedProject(modContext, state, projectId, reason || 'No compatible build is available for the selected Minecraft version.');
              } else {
                const fileName = pathModule.basename(filePath);
                state.disabledFileReasons = state.disabledFileReasons || {};
                state.disabledFileReasons[fileName.toLowerCase()] = {
                  reason: reason || 'No compatible build is available for the selected Minecraft version.',
                  checkedAt: new Date().toISOString(),
                  automated: true,
                  source: 'version-compatibility'
                };
              }
              recordDecision(state, 'disabled-incompatible-mod', { filePath, projectId, reason });
              warnings.push(`${pathModule.basename(filePath)} was disabled because no compatible version is available.`);
            }
            if (plannedDisabledPaths.length) {
              state.activeSync = state.activeSync || { minecraftVersion, files: [] };
              state.activeSync.files = (state.activeSync?.files || []).filter(entry => (
                !plannedDisabledPaths.some(([filePath]) => normalizePath(filePath) === normalizePath(entry.targetPath))
              ));
              writeState(state, modContext);
              if (!blockedPaths.length) return repaired;
            }
          }
          if (blockedPaths.length) {
            const blockedNames = blockedPaths.map(filePath => pathModule.basename(filePath)).join(', ');
            const error = new Error(`Minecraft's required mod combination is incompatible with ${minecraftVersion}: ${blockedNames}`);
            error.code = 'MOD_RESOLUTION_BLOCKED';
            throw error;
          }
        const error = new Error(`Keine passende Mod-Kombination für Minecraft ${minecraftVersion} installierbar. ${failures.join(' ') || broken.map(node => node.reason).join(' ')}`);
        error.code = 'MOD_RESOLUTION_BLOCKED';
        throw error;
      }
    }
    const error = new Error('Die Mod-Neuinstallation konnte keine stabile kompatible Kombination herstellen.');
    error.code = 'MOD_RESOLUTION_BLOCKED';
    throw error;
  }

  function disableIncompatibleLocalMods(modContext, minecraftVersion, state, warnings) {
    const managedPaths = new Set((state.activeSync?.files || [])
      .map((entry) => normalizePath(entry.targetPath))
      .filter(Boolean));
    let disabled = 0;
    for (const filePath of listActiveModJarPaths(modContext)) {
      if (managedPaths.has(normalizePath(filePath))) continue;
      const manifest = readFabricManifest(filePath);
      if (!manifest?.id) continue;
      const requiredMinecraft = manifest.depends?.minecraft;
      const brokenMinecraft = manifest.breaks?.minecraft;
      const incompatible = Boolean(
        (requiredMinecraft && !modVersionSatisfies(requiredMinecraft, minecraftVersion))
        || (brokenMinecraft && modVersionSatisfies(brokenMinecraft, minecraftVersion))
      );
      if (!incompatible) continue;
      const fileName = pathModule.basename(filePath);
      try {
        movePreserving(filePath, getDisabledDir(modContext));
        state.disabledFileReasons = state.disabledFileReasons || {};
        state.disabledFileReasons[fileName.toLowerCase()] = {
          reason: `This mod does not support Minecraft ${minecraftVersion}.`,
          checkedAt: new Date().toISOString(),
          automated: true,
          source: 'version-change'
        };
        warnings.push(`${manifest.name || fileName}: disabled because it does not support Minecraft ${minecraftVersion}.`);
        disabled += 1;
      } catch (error) {
        warnings.push(`${fileName}: incompatible mod could not be disabled (${error.message}).`);
      }
    }
    if (disabled) writeState(state, modContext);
    return disabled;
  }

  function getBundledModAsset(requiredMod, minecraftVersion) {
    if (!requiredMod) {
      return null;
    }
    return {
      assetPath: requiredMod.assetPathByMinecraftVersion?.[minecraftVersion] || requiredMod.assetPath,
      fileName: requiredMod.fileNameByMinecraftVersion?.[minecraftVersion] || requiredMod.fileName
    };
  }

  function ensureRequiredBundled(modContext, minecraftVersion, state, warnings, onlyProjects) {
    if (!Array.isArray(requiredBundledMods) || !requiredBundledMods.length) {
      return;
    }
    ensureDir(modContext.modsDir);
    for (const requiredMod of requiredBundledMods) {
      if (!isBundledModSelected(requiredMod, modContext)) continue;
      if (requiredMod.skipUnsupportedVersions && !requiredMod.assetPathByMinecraftVersion?.[minecraftVersion]) continue;
      const projectId = String(requiredMod.projectId || requiredMod.fileName || 'bundled-mod').trim();
      if (onlyProjects && !onlyProjects.has(projectId)) continue;
      if ((state.disabledProjects || []).includes(projectId)
          && canDisableProject(projectId, state.projects?.[projectId], modContext)) continue;
      const supported = getBundledModAsset(requiredMod, minecraftVersion);
      if (!supported?.assetPath || !supported.fileName) {
        const reason = `Keine gebündelte Version für ${minecraftVersion}.`;
        warnings.push(`${requiredMod.title || projectId || 'Required mod'}: ${reason}`);
        markPendingStandardMod(state, projectId, minecraftVersion, reason, modContext);
        continue;
      }
      if (!fsModule.existsSync(supported.assetPath)) {
        const reason = 'Gebündelte Mod-Datei fehlt.';
        warnings.push(`${requiredMod.title || supported.fileName}: ${reason}`);
        markPendingStandardMod(state, projectId, minecraftVersion, reason, modContext);
        continue;
      }
      const targetPath = pathModule.join(modContext.modsDir, safeJarName(supported.fileName));
      if (shouldPurgeModFile(targetPath)) {
        tryUnlink(targetPath);
        markPendingStandardMod(state, projectId, minecraftVersion, 'Die Mod-Datei wird durch eine Bereinigungsregel blockiert.', modContext);
        continue;
      }
      try {
        const needsCopy = !fsModule.existsSync(targetPath) || hashFile(targetPath) !== hashFile(supported.assetPath);
        if (needsCopy) {
          if (fsModule.existsSync(targetPath)) {
            movePreserving(targetPath, pathModule.join(getRemovedDir(modContext), 'required-bundled-replacements'));
          }
          fsModule.copyFileSync(supported.assetPath, targetPath);
        }
      } catch (error) {
        warnings.push(`${supported.fileName}: Pflichtmod konnte nicht kopiert werden (${error.message}).`);
        markPendingStandardMod(state, projectId, minecraftVersion, error.message, modContext);
        continue;
      }

      state.projects[projectId] = {
        ...(state.projects[projectId] || {}),
        projectId,
        slug: String(requiredMod.slug || state.projects[projectId]?.slug || '').trim(),
        title: String(requiredMod.title || state.projects[projectId]?.title || projectId).trim(),
        description: typeof requiredMod.description === 'string'
          ? requiredMod.description.trim() : String(state.projects[projectId]?.description || '').trim(),
        iconUrl: String(requiredMod.iconUrl || state.projects[projectId]?.iconUrl || '').trim(),
        bundled: true,
        projectType: 'mod',
        versions: {
          ...(state.projects[projectId]?.versions || {}),
          [minecraftVersion]: {
            versionId: `${projectId}:${minecraftVersion}`,
            versionName: requiredMod.versionName || requiredMod.versionNumber || minecraftVersion,
            versionNumber: requiredMod.versionNumber || '',
            versionType: 'release',
            loaders: ['fabric'],
            gameVersions: [minecraftVersion],
            fileName: safeJarName(supported.fileName),
            libraryPath: targetPath,
            sha1: hashFile(targetPath),
            updatedAt: new Date().toISOString(),
            bundled: true
          }
        }
      };
      state.disabledProjects = (state.disabledProjects || []).filter((id) => id !== projectId);
      state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
      delete state.disabledProjectReasons[projectId];
      clearPendingStandardMod(state, projectId, minecraftVersion);
    }
  }

  function allocateName(fileName, reservedLowerNames) {
    const parsed = pathModule.parse(fileName);
    let candidate = fileName;
    let index = 2;
    while (reservedLowerNames.has(candidate.toLowerCase())) {
      candidate = `${parsed.name}-${index}${parsed.ext || '.jar'}`;
      index += 1;
    }
    return candidate;
  }

  function cleanupDuplicateManagedEntries(modContext, state, minecraftVersion, activeFiles, warnings) {
    const byProject = new Map();
    for (const entry of activeFiles) {
      if (!entry?.projectId) {
        continue;
      }
      const list = byProject.get(entry.projectId) || [];
      list.push(entry);
      byProject.set(entry.projectId, list);
    }

    const result = [...activeFiles];
    for (const [projectId, entries] of byProject.entries()) {
      if (entries.length <= 1) {
        continue;
      }
      let preferred = entries[0];
      const stateEntry = state.projects?.[projectId]?.versions?.[minecraftVersion];
      if (stateEntry?.libraryPath) {
        const preferredByLibrary = entries.find((entry) => normalizePath(entry.libraryPath || '') === normalizePath(stateEntry.libraryPath));
        if (preferredByLibrary) {
          preferred = preferredByLibrary;
        }
      }
      for (const entry of entries) {
        if (entry === preferred) {
          continue;
        }
        try {
          if (entry.targetPath && fsModule.existsSync(entry.targetPath)) {
            movePreserving(entry.targetPath, pathModule.join(getRemovedDir(modContext), 'duplicates'));
          }
        } catch (error) {
          throw new Error(`${entry.fileName || projectId}: Duplikat konnte nicht sicher deaktiviert werden (${error.message}).`);
        }
        const index = result.findIndex((candidate) => normalizePath(candidate.targetPath) === normalizePath(entry.targetPath));
        if (index !== -1) {
          result.splice(index, 1);
        }
        warnings.push(`${entry.fileName || projectId}: Duplikat für ${projectId} wurde archiviert.`);
        logger.info('[MOD-RESOLVER] Removing old', {
          projectId,
          filePath: entry.targetPath,
          reason: 'archived duplicate; selected shared dependency version remains active'
        });
      }
    }

    return result;
  }

  function pruneMissingActiveSyncFiles(state, warnings) {
    const previousFiles = Array.isArray(state.activeSync?.files) ? state.activeSync.files : [];
    const nextFiles = previousFiles.filter((entry) => entry?.targetPath && fsModule.existsSync(entry.targetPath));
    if (nextFiles.length !== previousFiles.length) {
      const removedCount = previousFiles.length - nextFiles.length;
      state.activeSync = {
        minecraftVersion: String(state.activeSync?.minecraftVersion || '').trim(),
        files: nextFiles
      };
      recordDecision(state, 'pruned-missing-active-sync-files', { removedCount });
      warnings.push(`${removedCount} fehlende Mod-Datei aus der internen Datenbank entfernt.`);
    }
  }

  function cleanupDuplicateFilesystemMods(modContext, state, minecraftVersion, warnings) {
    const activeFiles = Array.isArray(state.activeSync?.files) ? state.activeSync.files : [];
    const managedByPath = new Map(activeFiles.map((entry) => [normalizePath(entry.targetPath), entry]));
    const entries = [];

    for (const directory of [modContext.modsDir, getDisabledDir(modContext)]) {
      const directoryFiles = normalizePath(directory) === normalizePath(modContext.modsDir)
        ? listActiveModJarPaths(modContext)
        : listJarFilePaths(directory);
      for (const filePath of directoryFiles) {
        const managed = managedByPath.get(normalizePath(filePath));
        const projectId = String(managed?.projectId || '').trim();
        entries.push({
          filePath,
          fileName: pathModule.basename(filePath),
          enabled: normalizePath(directory) === normalizePath(modContext.modsDir),
          managed: Boolean(projectId),
          projectId,
          protected: projectId
            ? isProtectedProject(projectId, state.projects?.[projectId], modContext)
            : true,
          identity: getLocalModIdentity(filePath, projectId),
          mtimeMs: fsModule.statSync(filePath).mtimeMs
        });
        info('Found mod JAR', {
          path: filePath,
          identity: entries[entries.length - 1].identity,
          enabled: entries[entries.length - 1].enabled,
          managed: entries[entries.length - 1].managed
        });
      }
    }

    const byIdentity = new Map();
    for (const entry of entries) {
      const list = byIdentity.get(entry.identity) || [];
      list.push(entry);
      byIdentity.set(entry.identity, list);
    }

    for (const duplicates of byIdentity.values()) {
      if (duplicates.length <= 1) {
        continue;
      }

      const preferred = duplicates
        .slice()
        .sort((left, right) => {
          if (left.enabled !== right.enabled) {
            return left.enabled ? -1 : 1;
          }
          if (left.protected !== right.protected) {
            return left.protected ? -1 : 1;
          }
          if (left.managed !== right.managed) {
            return left.managed ? -1 : 1;
          }
          const leftCopyNumber = getNumberedCopySuffix(left.fileName);
          const rightCopyNumber = getNumberedCopySuffix(right.fileName);
          if ((leftCopyNumber === 0) !== (rightCopyNumber === 0)) {
            return leftCopyNumber === 0 ? -1 : 1;
          }
          if (leftCopyNumber !== rightCopyNumber) {
            return leftCopyNumber - rightCopyNumber;
          }
          return right.mtimeMs - left.mtimeMs;
        })[0];
      info('Duplicate mod identity detected', {
        identity: preferred.identity,
        kept: preferred.filePath,
        duplicates: duplicates.map((entry) => entry.filePath)
      });

      for (const duplicate of duplicates) {
        if (normalizePath(duplicate.filePath) === normalizePath(preferred.filePath)) {
          continue;
        }
        try {
          const archivedPath = movePreserving(duplicate.filePath, pathModule.join(getRemovedDir(modContext), 'duplicates'));
          warnings.push(`${duplicate.fileName}: Duplikat archiviert (${pathModule.basename(preferred.filePath)} bleibt aktiv).`);
          recordDecision(state, 'archived-duplicate-file', {
            identity: duplicate.identity,
            fileName: duplicate.fileName,
            keptFileName: pathModule.basename(preferred.filePath),
            archivedPath,
            minecraftVersion
          });
        } catch (error) {
          throw new Error(`${duplicate.fileName}: Duplikat konnte nicht sicher deaktiviert werden (${error.message}).`);
        }
      }
    }

    state.activeSync.files = (state.activeSync?.files || []).filter((entry) => (
      entry?.targetPath && fsModule.existsSync(entry.targetPath)
    ));
  }

  function getNumberedCopySuffix(fileName) {
    const stem = pathModule.parse(String(fileName || '')).name;
    const match = stem.match(/-(\d+)$/u);
    if (!match) {
      return 0;
    }
    const value = Number(match[1]);
    return Number.isSafeInteger(value) && value >= 2 ? value : 0;
  }

  function includeLocalRequiredModsInActiveSync(modContext, state, minecraftVersion) {
    const activeFiles = Array.isArray(state.activeSync?.files) ? [...state.activeSync.files] : [];
    const activeProjectIds = new Set(activeFiles.map((entry) => String(entry?.projectId || '').trim()).filter(Boolean));
    const activePaths = new Set(activeFiles.map((entry) => normalizePath(entry?.targetPath || '')).filter(Boolean));

    for (const filePath of listJarFilePaths(modContext.modsDir)) {
      const normalizedPath = normalizePath(filePath);
      if (activePaths.has(normalizedPath)) {
        continue;
      }

      const projectId = getRequiredProjectIdForLocalFile(filePath);
      if (!projectId || activeProjectIds.has(projectId)) {
        continue;
      }

      const fileName = pathModule.basename(filePath);
      activeFiles.push({
        projectId,
        fileName,
        targetPath: filePath,
        libraryPath: filePath,
        minecraftVersion,
        localRequired: true
      });
      activeProjectIds.add(projectId);
      activePaths.add(normalizedPath);
      recordDecision(state, 'accepted-local-required-mod', {
        projectId,
        fileName,
        minecraftVersion
      });
    }

    state.activeSync = {
      minecraftVersion,
      files: activeFiles
    };
  }

  async function retireSupersededManagedFiles(modContext, state, warnings, options = {}) {
    const groups = new Map();
    for (const filePath of listActiveModJarPaths(modContext)) {
      const id = String(readFabricManifest(filePath)?.id || '').trim();
      if (!id) continue;
      const files = groups.get(id) || [];
      files.push(filePath);
      groups.set(id, files);
    }
    for (const [projectId, project] of Object.entries(state.projects || {})) {
      if ((state.disabledProjects || []).includes(projectId)) continue;
      const version = project.versions?.[modContext.minecraftVersion];
      if (!version?.libraryPath || !fsModule.existsSync(version.libraryPath)
          || !cachedVersionSupportsMinecraft(version, modContext.minecraftVersion)) continue;
      const id = String(readFabricManifest(version.libraryPath)?.id || '').trim();
      const files = groups.get(id) || [];
      if (files.length < 2) continue;
      const expectedPath = pathModule.join(modContext.modsDir, pathModule.basename(version.fileName || version.libraryPath));
      const ordered = [...files].sort((a, b) => Number(normalizePath(b) === normalizePath(expectedPath)) - Number(normalizePath(a) === normalizePath(expectedPath)));
      let selected = '';
      const expectedSha1 = version.sha1 || (fsModule === fs ? await verifiedFileHashes.read(version.libraryPath) : hashFile(version.libraryPath));
      for (const file of ordered) {
        if (await verifyHashAsync(file, expectedSha1) && isArchiveProfileCompatible(file, modContext, projectId)) {
          selected = file;
          break;
        }
      }
      if (!selected) continue;
      for (const file of files) {
        if (normalizePath(file) === normalizePath(selected)) continue;
        const archivedPath = movePreserving(file, options.repairInPlace
          ? pathModule.join(getRemovedDir(modContext), 'replaced') : getDisabledDir(modContext));
        state.activeSync.files = (state.activeSync?.files || []).filter(entry => normalizePath(entry.targetPath || '') !== normalizePath(file));
        recordDecision(state, 'retired-superseded-version', { projectId, filePath: file, selectedPath: selected, archivedPath });
        warnings.push(`${project.title || projectId}: alte doppelte Version sicher deaktiviert.`);
      }
    }
  }

  async function copyManagedFiles(modContext, minecraftVersion, state, warnings, options = {}) {
    ensureDir(modContext.modsDir);
    ensureDir(getDisabledDir(modContext));
    const previousFiles = Array.isArray(state.activeSync?.files) ? state.activeSync.files : [];
    const projectScope = options.projectScope;
    const previousPaths = new Set(previousFiles.filter(entry => !projectScope || projectScope.has(entry.projectId))
      .map((entry) => normalizePath(entry.targetPath)));
    const reservedNames = new Set(
      listJarFiles(modContext.modsDir)
        .filter((fileName) => !previousPaths.has(normalizePath(pathModule.join(modContext.modsDir, fileName))))
        .map((fileName) => fileName.toLowerCase())
    );

    const plannedFiles = [];
    const disabledProjects = new Set(state.disabledProjects || []);
    const autoDisabledProjects = new Set(state.autoDisabledProjects || []);

    for (const [projectId, project] of Object.entries(state.projects || {})) {
      if (projectScope && !projectScope.has(projectId)) continue;
      const isLaunchRequired = launchRequiredManagedSet.has(projectId);
      if ((disabledProjects.has(projectId) && canDisableProject(projectId, project, modContext))
          || (autoDisabledProjects.has(projectId) && !isLaunchRequired)) {
        continue;
      }

      const versionEntry = project.versions?.[minecraftVersion];
      if (options.approvedProjects && !options.approvedProjects.has(projectId)) continue;
      if (!versionEntry?.libraryPath || !fsModule.existsSync(versionEntry.libraryPath)) {
        if (isLaunchRequired) {
          if (isPendingStandardMod(state, projectId, minecraftVersion, modContext)) {
            continue;
          }
          throw new Error(`${project.title || projectId}: Pflichtmod-Datei fehlt.`);
        }
        continue;
      }
      if (versionEntry.sha1 && !await verifyHashAsync(versionEntry.libraryPath, versionEntry.sha1)) {
        throw new Error(`${project.title || projectId}: Lokale Library-JAR ist ungültig.`);
      }

      if (versionEntry.bundled && isInside(modContext.modsDir, versionEntry.libraryPath)) {
        const bundledFileName = pathModule.basename(versionEntry.libraryPath);
        reservedNames.add(bundledFileName.toLowerCase());
        plannedFiles.push({
          projectId,
          fileName: bundledFileName,
          targetPath: versionEntry.libraryPath,
          libraryPath: versionEntry.libraryPath,
          minecraftVersion,
          bundled: true
        });
        continue;
      }

      const useShortStandardName = modContext?.type === 'pack'
        && modContext.installStandardMods
        && isStandardProject(projectId, modContext);
      const shortStandardBaseName = String(project.slug || project.title || projectId)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
      const requestedName = useShortStandardName
        ? safeJarName(shortStandardBaseName || projectId)
        : safeJarName(versionEntry.fileName || `${projectId}.jar`);
      const requestedPath = pathModule.join(modContext.modsDir, requestedName);
      // A stale/missing activeSync record must not turn an already installed,
      // byte-identical dependency into a numbered copy. Adopt the live file.
      const canReuseRequestedPath = fsModule.existsSync(requestedPath)
        && await verifyHashAsync(requestedPath, versionEntry.sha1 || '');
      const targetName = canReuseRequestedPath
        ? requestedName
        : allocateName(requestedName, reservedNames);
      const targetPath = pathModule.join(modContext.modsDir, targetName);
      if (shouldPurgeModFile(targetPath) || shouldPurgeModFile(versionEntry.libraryPath)) {
        throw new Error(`${project.title || projectId}: Die ausgewählte Mod-Datei ist gesperrt.`);
      }
      reservedNames.add(targetName.toLowerCase());
      plannedFiles.push({
        projectId,
        fileName: targetName,
        targetPath,
        libraryPath: versionEntry.libraryPath,
        minecraftVersion,
        sha1: versionEntry.sha1 || ''
      });
    }

    // Stage and verify every replacement outside the live mods folder first.
    // No old file is moved until this entire loop succeeds.
    const transactionId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stagingDir = pathModule.join(modContext.modsDir, '.x-launcher-staging', transactionId);
    const stagedPlans = [];
    try {
      ensureDir(stagingDir);
      for (let index = 0; index < plannedFiles.length; index += 1) {
        const plan = plannedFiles[index];
        if (plan.bundled || (fsModule.existsSync(plan.targetPath) && await verifyHashAsync(plan.targetPath, plan.sha1))) {
          stagedPlans.push(plan);
          continue;
        }
        const stagedPath = pathModule.join(stagingDir, `${index}-${safeJarName(plan.fileName)}`);
        await copyFileWithoutBlocking(plan.libraryPath, stagedPath);
        if (!await verifyHashAsync(stagedPath, plan.sha1)) {
          throw new Error(`${plan.fileName}: Die vorbereitete Download-Datei konnte nicht geprüft werden.`);
        }
        stagedPlans.push({ ...plan, stagedPath });
      }
    } catch (error) {
      cleanupStagingDirectory(stagingDir);
      throw error;
    }

    if (options.operationTracker) {
      options.operationTracker.update({
        Stage: 'VerifyingDownloads',
        CurrentMod: '',
        Status: 'Running'
      });
    }

    const replacedFiles = [];
    try {
      for (const plan of stagedPlans) {
        if (!plan.stagedPath) continue;
        let previousPath = '';
        if (fsModule.existsSync(plan.targetPath)) {
          previousPath = movePreserving(plan.targetPath, pathModule.join(getRemovedDir(modContext), 'replaced'));
        }
        try {
          fsModule.renameSync(plan.stagedPath, plan.targetPath);
        } catch (error) {
          if (previousPath && fsModule.existsSync(previousPath)) {
            try { fsModule.renameSync(previousPath, plan.targetPath); } catch (_restoreError) { /* best effort rollback */ }
          }
          throw error;
        }
        if (!await verifyHashAsync(plan.targetPath, plan.sha1)) {
          throw new Error(`${plan.fileName}: Die installierte Datei konnte nicht geprüft werden.`);
        }
        replacedFiles.push({ targetPath: plan.targetPath, previousPath });
      }
    } catch (error) {
      for (const replaced of replacedFiles.reverse()) {
        try {
          tryUnlink(replaced.targetPath);
          if (replaced.previousPath && fsModule.existsSync(replaced.previousPath)) {
            fsModule.renameSync(replaced.previousPath, replaced.targetPath);
          }
        } catch (_restoreError) { /* best effort rollback */ }
      }
      throw error;
    } finally {
      cleanupStagingDirectory(stagingDir);
    }

    if (options.operationTracker) {
      options.operationTracker.update({
        Stage: 'RemovingIncompatibleMods',
        CurrentMod: '',
        Status: 'Running'
      });
    }

    let finalFiles = cleanupDuplicateManagedEntries(modContext, state, minecraftVersion, stagedPlans, warnings);
    if (projectScope) finalFiles.push(...previousFiles.filter(entry => !projectScope.has(entry.projectId)));
    const activePaths = new Set(finalFiles.map((entry) => normalizePath(entry.targetPath)));

    for (const previous of previousFiles) {
      if (!previous?.targetPath || activePaths.has(normalizePath(previous.targetPath))) continue;
      if (options.cachedVersionChange) continue;
      if (!launchRequiredManagedSet.has(previous.projectId)) continue;
      if (disabledProjects.has(previous.projectId)
          && canDisableProject(previous.projectId, state.projects?.[previous.projectId], modContext)) continue;
      if (finalFiles.some(entry => entry.projectId === previous.projectId && entry.minecraftVersion === minecraftVersion)) continue;
      if (!fsModule.existsSync(previous.targetPath)) continue;
      finalFiles.push(previous);
      activePaths.add(normalizePath(previous.targetPath));
    }

    for (const previous of previousFiles) {
      if (!previous?.targetPath) {
        continue;
      }
      const normalizedPath = normalizePath(previous.targetPath);
      if (activePaths.has(normalizedPath)) {
        continue;
      }
      if (!fsModule.existsSync(previous.targetPath)) {
        continue;
      }
      try {
        movePreserving(
          previous.targetPath,
          options.preserveMods ? getDisabledDir(modContext) : getRemovedDir(modContext)
        );
      } catch (_error) {
        // ignore cleanup failures
      }
    }

    state.activeSync = { minecraftVersion, files: finalFiles };
    return finalFiles;
  }

  // This pass uses only local files. Network preparation never holds the profile
  // operation lock or writes to the live mods directory.
  function chooseVersionChangeLoader(modContext, loaders) {
    if (!loaders.length) return '';
    const state = readState(modContext);
    const manuallyDisabled = new Set(state.disabledProjects || []);
    const paths = new Set(listActiveModJarPaths(modContext));
    const activeManaged = new Set((state.activeSync?.files || []).map(entry => normalizePath(entry.targetPath)));
    for (const filePath of paths) if (activeManaged.has(normalizePath(filePath))) paths.delete(filePath);
    for (const [projectId, project] of Object.entries(state.projects)) {
      if (manuallyDisabled.has(projectId) || getRequiredBundledMod(projectId)) continue;
      const entry = project.versions?.[modContext.minecraftVersion];
      if (entry?.libraryPath && fsModule.existsSync(entry.libraryPath)) paths.add(entry.libraryPath);
    }
    const manifests = [...paths].map(readFabricManifest).filter(manifest => manifest
      && (!manifest.depends?.minecraft || modVersionSatisfies(manifest.depends.minecraft, modContext.minecraftVersion))
      && (!manifest.breaks?.minecraft || !modVersionSatisfies(manifest.breaks.minecraft, modContext.minecraftVersion)));
    const score = loader => manifests.filter(manifest =>
      (!manifest.depends?.fabricloader || modVersionSatisfies(manifest.depends.fabricloader, loader))
      && (!manifest.breaks?.fabricloader || !modVersionSatisfies(manifest.breaks.fabricloader, loader))).length;
    return [...new Set(loaders)].map(loader => ({ loader, score: score(loader) }))
      .sort((a, b) => b.score - a.score || compareModVersions(b.loader, a.loader))[0].loader;
  }

  function hasDeferredVersionChange(modContext) {
    return readState(modContext).manualUpdateVersionId === modContext.versionId;
  }

  async function applyCachedVersionChange(modContext, { operationTracker, downloads = [] } = {}) {
    const { minecraftVersion } = modContext;
    const state = readState(modContext);
    const wasDeferred = state.manualUpdateVersionId === modContext.versionId;
    delete state.manualUpdateVersionId;
    state.disabledFileReasons = state.disabledFileReasons || {};
    state.activeSync.files = (state.activeSync?.files || []).filter(entry => entry.targetPath && isInside(modContext.modsDir, entry.targetPath));
    const warnings = [];
    const candidates = new Map();
    const manuallyDisabled = new Set(state.disabledProjects || []);
    const activeBefore = new Map((state.activeSync?.files || []).map(entry => [normalizePath(entry.targetPath), entry.projectId]));
    const disabledDir = getDisabledDir(modContext);
    ensureDir(modContext.modsDir);
    ensureDir(disabledDir);
    reconcileExternallyDeletedMods(modContext, state, warnings);
    const defer = (projectId, reason) => {
      if (!projectId || manuallyDisabled.has(projectId)) return;
      disableManagedProject(modContext, state, projectId, reason);
      markPendingStandardMod(state, projectId, minecraftVersion, reason, modContext);
      if (!getRequiredBundledMod(projectId)) {
        const previous = candidates.get(projectId) || { projectId };
        if (reason.startsWith('Incompatible with ')) {
          previous.replace = true;
          previous.excludedFileSha1 = state.projects[projectId]?.versions?.[minecraftVersion]?.sha1 || '';
        }
        candidates.set(projectId, previous);
      }
    };
    const disableFile = (filePath, reason, projectId = activeBefore.get(normalizePath(filePath))) => {
      const archived = movePreserving(filePath, disabledDir);
      if (!archived) return;
      const fileName = pathModule.basename(archived);
      if (projectId && state.projects[projectId]) {
        defer(projectId, reason);
      } else {
        state.disabledFileReasons[fileName.toLowerCase()] = {
          reason, minecraftVersion, checkedAt: new Date().toISOString(), automated: true, source: 'version-change'
        };
        if (modContext.loader === 'fabric') candidates.set(archived, { filePath: archived });
      }
      warnings.push(`${fileName}: ${reason}`);
    };
    if (modContext.loader !== 'fabric') {
      for (const filePath of listActiveModJarPaths(modContext)) disableFile(filePath, 'Fabric mods are disabled on Vanilla Minecraft.');
      state.activeSync = { minecraftVersion, files: [] };
      rememberObservedMods(modContext, state);
      writeState(state, modContext);
      invalidateInstalledModsCache();
      return { warnings, candidates: [] };
    }

    for (const { project, importedFile } of downloads) {
      const projectId = project.projectId;
      if (manuallyDisabled.has(projectId)) continue;
      const current = state.projects[projectId];
      const entry = project.versions?.[minecraftVersion];
      if (!entry || !fsModule.existsSync(entry.libraryPath)) continue;
      if (!current && !importedFile && project.installationSource !== 'dependency' && !launchRequiredManagedSet.has(projectId)) continue;
      if (importedFile && !fsModule.existsSync(importedFile)) continue;
      state.projects[projectId] = { ...project, ...current, versions: { ...current?.versions, [minecraftVersion]: entry } };
      if (importedFile && state.disabledFileReasons?.[pathModule.basename(importedFile).toLowerCase()]?.source === 'version-change') {
        movePreserving(importedFile, pathModule.join(getRemovedDir(modContext), 'version-change'));
        delete state.disabledFileReasons[pathModule.basename(importedFile).toLowerCase()];
      }
    }
    operationTracker?.update({ Stage: 'CheckingCompatibility', CurrentMod: '' });
    ensureRequiredBundled(modContext, minecraftVersion, state, warnings);
    for (const projectId of requiredManagedSet) {
      if (modContext.type === 'pack' && projectId !== normalizedFabricApiProjectId && !modContext.installStandardMods) continue;
      if (!state.projects[projectId]) state.projects[projectId] = { projectId, projectType: 'mod', versions: {} };
    }
    const approvedProjects = new Set();
    await Promise.all(Object.entries(state.projects).map(async ([projectId, project]) => {
      if (manuallyDisabled.has(projectId)) return;
      const bundled = getRequiredBundledMod(projectId);
      const saved = project.versions?.[minecraftVersion];
      const entry = (cachedVersionSupportsMinecraft(saved, minecraftVersion) ? saved : null) || (!bundled
        ? Object.values(project.versions || {}).find(version => version.gameVersions?.includes(minecraftVersion)
          && version.libraryPath && fsModule.existsSync(version.libraryPath)) : null);
      const bundleAsset = bundled && getBundledModAsset(bundled, minecraftVersion)?.assetPath;
      if ((bundled && (!isBundledModSelected(bundled, modContext) || !bundleAsset || !fsModule.existsSync(bundleAsset)))
          || !entry?.libraryPath || !await verifyHashAsync(entry.libraryPath, entry.sha1 || '')
          || !isArchiveProfileCompatible(entry.libraryPath, modContext, projectId)) {
        defer(projectId, `No compatible local build for Minecraft ${minecraftVersion} and Fabric ${modContext.loaderVersion}.`);
        return;
      }
      if (entry !== saved) project.versions[minecraftVersion] = { ...entry, minecraftVersion };
      approvedProjects.add(projectId);
      state.autoDisabledProjects = (state.autoDisabledProjects || []).filter(id => id !== projectId);
      delete state.disabledProjectReasons[projectId];
      clearPendingStandardMod(state, projectId, minecraftVersion);
    }));
    await copyManagedFiles(modContext, minecraftVersion, state, warnings, { preserveMods: true, cachedVersionChange: true, approvedProjects });

    for (const filePath of listJarFilePaths(disabledDir)) {
      const key = pathModule.basename(filePath).toLowerCase();
      const previous = state.disabledFileReasons?.[key];
      const disabledByCompatibility = previous?.automated && ['version-change', 'version-compatibility', 'dependency-repair'].includes(previous.source);
      if (!disabledByCompatibility || (!wasDeferred && !downloads.length && previous.minecraftVersion === minecraftVersion)) continue;
      if (!isArchiveProfileCompatible(filePath, modContext, readFabricManifest(filePath)?.id || key)) {
        candidates.set(filePath, { filePath });
        continue;
      }
      if (state.activeSync.files.some(entry => pathModule.basename(entry.targetPath).toLowerCase() === key)) continue;
      movePreserving(filePath, modContext.modsDir);
      delete state.disabledFileReasons[key];
    }

    const active = listActiveModJarPaths(modContext);
    if (fsModule === fs) await nativeFileLoader.primeArchivesWithin(active, 400);
    const allRecords = getActiveManifestRecords(modContext, active);
    const modsByPath = new Map();
    const providers = new Map();
    const runtimeVersions = { minecraft: minecraftVersion, fabricloader: modContext.loaderVersion };
    const incompatibleRuntime = (record) => Object.entries(runtimeVersions).find(([id, actual]) => actual
      && ((record.manifest.depends?.[id] && !modVersionSatisfies(record.manifest.depends[id], actual))
        || (record.manifest.breaks?.[id] && modVersionSatisfies(record.manifest.breaks[id], actual))));
    const rootRecords = new Map();
    const compatibleVariants = new Set();
    for (const record of allRecords) {
      if (!rootRecords.has(record.filePath)) rootRecords.set(record.filePath, record);
      if (!incompatibleRuntime(record)) compatibleVariants.add(`${record.filePath}\0${record.modId}`);
    }
    const records = allRecords.filter(record => rootRecords.get(record.filePath) === record
      || !incompatibleRuntime(record) || !compatibleVariants.has(`${record.filePath}\0${record.modId}`));
    for (const record of records) {
      if (!record.runtimeProvided) {
        const group = modsByPath.get(record.filePath) || [];
        group.push(record);
        modsByPath.set(record.filePath, group);
      }
      for (const id of [record.modId, ...(Array.isArray(record.manifest.provides) ? record.manifest.provides : [])]) {
        const group = providers.get(id) || [];
        group.push(record);
        providers.set(id, group);
      }
    }
    const activeProjects = new Map(state.activeSync.files.map(entry => [normalizePath(entry.targetPath), entry.projectId]));
    const nodes = active.map(filePath => {
      const group = modsByPath.get(filePath) || [];
      const projectId = activeProjects.get(normalizePath(filePath)) || activeBefore.get(normalizePath(filePath));
      const protectedMod = launchRequiredManagedSet.has(projectId) || group[0]?.modId === 'fabric-api';
      const requires = [];
      const breaks = [];
      let reason = getArchiveClassTweakerIssue(filePath, modContext);
      for (const record of group) {
        const { manifest, modId } = record;
        const runtimeIssue = incompatibleRuntime(record);
        if (runtimeIssue) reason = `${modId} is incompatible with ${runtimeIssue.join(' ')}.`;
        for (const [id, requirement] of Object.entries(manifest.depends || {})) {
          if (id in runtimeVersions || id === 'java') continue;
          const matches = (providers.get(id) || []).filter(other => modVersionSatisfies(requirement, other.version));
          if (!matches.some(other => other.runtimeProvided)) requires.push(uniqueStrings(matches.map(other => other.filePath)));
          if (!matches.length) {
            const dependencyId = resolveProjectId(resolveDependencyProjectReference(state, id));
            if (!manuallyDisabled.has(dependencyId)) {
              const pending = candidates.get(dependencyId) || { projectId: dependencyId };
              pending.requirements = [...(pending.requirements || []), requirement];
              candidates.set(dependencyId, pending);
            }
          }
        }
        for (const [id, requirement] of Object.entries(manifest.breaks || {})) {
          for (const other of providers.get(id) || []) {
            if (other.filePath === filePath || !modVersionSatisfies(requirement, other.version)) continue;
            if (other.runtimeProvided) reason = `${modId} is incompatible with ${id} ${other.version}.`;
            else breaks.push(other.filePath);
          }
        }
      }
      const root = group[0];
      const rootDuplicates = root && (providers.get(root.modId) || []).filter(other =>
        !other.runtimeProvided && other.filePath !== filePath && modsByPath.get(other.filePath)?.[0] === other);
      for (const duplicate of rootDuplicates || []) breaks.push(duplicate.filePath);
      return { path: filePath, protected: protectedMod, label: root?.manifest.name || pathModule.basename(filePath),
        priority: activeProjects.has(normalizePath(filePath)) ? 2 : 1, reason, requires, breaks: uniqueStrings(breaks) };
    });
    const consumersByPath = new Map();
    for (const node of nodes) {
      for (const provider of new Set(node.requires.filter(group => group.length === 1).flat())) {
        if (node.path !== provider) consumersByPath.set(provider, (consumersByPath.get(provider) || 0) + 1);
      }
    }
    for (const node of nodes) node.priority += consumersByPath.get(node.path) || 0;
    const { disabled } = await nativeFileLoader.planModRepair(nodes, { timeout: 750 });
    const keptProjects = new Set(state.activeSync.files.filter(entry => !Object.hasOwn(disabled, entry.targetPath)).map(entry => entry.projectId));
    for (const [filePath, reason] of Object.entries(disabled)) {
      const projectId = activeProjects.get(normalizePath(filePath)) || activeBefore.get(normalizePath(filePath));
      if (keptProjects.has(projectId)) {
        movePreserving(filePath, pathModule.join(getRemovedDir(modContext), 'version-change'));
      } else {
        disableFile(filePath, reason, projectId);
      }
    }
    state.activeSync.files = state.activeSync.files.filter(entry => fsModule.existsSync(entry.targetPath));
    rememberObservedMods(modContext, state);
    writeState(state, modContext);
    invalidateInstalledModsCache();
    return { warnings: uniqueStrings(warnings), candidates: [...candidates.values()] };
  }

  async function downloadVersionChangeMods(modContext, candidates, isCurrent) {
    const baseline = readState(modContext);
    const output = new Map();
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, async () => {
      while (cursor < candidates.length && isCurrent()) {
        const candidate = candidates[cursor++];
        try {
          const projectId = candidate.projectId || (await fetchVersionByHash(hashFile(candidate.filePath)))?.project_id;
          if (!projectId || !isCurrent()) continue;
          const draft = JSON.parse(JSON.stringify(baseline));
          const installed = await ensureProjectInstalled(projectId, modContext.minecraftVersion, modContext, draft, {
            migrationDownload: true,
            forceRefresh: Boolean(candidate.replace),
            excludedFileSha1s: candidate.excludedFileSha1 ? [candidate.excludedFileSha1] : [],
            installationSource: baseline.projects[projectId]?.installationSource || (candidate.requirements?.length ? 'dependency' : 'manual'),
            requiredVersionRequirements: candidate.requirements || [],
            keepEnabledOnFailure: true, visited: new Set()
          });
          if (!installed?.versions?.[modContext.minecraftVersion]) continue;
          for (const project of Object.values(draft.projects)) {
            const version = project.versions?.[modContext.minecraftVersion];
            if (!version) continue;
            if (project.projectId === installed.projectId || !baseline.projects[project.projectId]?.versions?.[modContext.minecraftVersion]) {
              const importedFile = project.projectId === installed.projectId ? candidate.filePath : undefined;
              if (!output.has(project.projectId) || importedFile) output.set(project.projectId, { project, importedFile });
            }
          }
        } catch (error) {
          logger.info('[MOD-RESOLVER] No automatic replacement', { ...candidate, error: error.message });
        }
      }
    }));
    return [...output.values()];
  }

  async function syncManagedModsForVersion(versionId = getEffectiveSelectedVersionId(), options = {}) {
    const modContext = options.modContext || getActiveModContext(versionId);
    if (isMinecraftRunning({ modContext, allowLaunchReservation: Boolean(options.launchPreflight || options.allowLaunchReservation) })) {
      const currentState = readState(modContext);
      const files = currentState.activeSync.files.filter(entry => entry.targetPath && fsModule.existsSync(entry.targetPath));
      return {
        synced: files.length,
        totalProjects: Object.keys(currentState.projects).length,
        files,
        autoDisabledProjects: currentState.autoDisabledProjects,
        disabledProjects: currentState.disabledProjects,
        pendingStandardMods: getPendingStandardMods(currentState, modContext.minecraftVersion, modContext),
        warnings: ["Mods can't be changed while Minecraft is running."]
      };
    }
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    if (!minecraftVersion) {
      return { synced: 0, totalProjects: 0, files: [], warnings: ['Keine Minecraft-Version ausgewählt.'] };
    }

    const ensureStandardMods = Boolean(options.ensureStandardMods || modContext?.installStandardMods);

    if (!options.operationTracker) {
    const operation = String(options.operation || (options.launchPreflight ? 'Play-Check' : (options.adaptToVersion ? 'VersionChange' : (options.refreshAll ? 'Check-All' : 'Mod-Sync'))));
      return runOperation(operation, modContext, (operationTracker) => syncManagedModsForVersion(versionId, {
        ...options,
        ensureStandardMods,
        modContext,
        operationTracker
      }), {
        RequestedOperation: operation,
        Recovery: Boolean(options.recovery),
        Silent: Boolean(options.silent)
      });
    }

    const requestedProjectIds = options.onlyProjects instanceof Set
      ? [...options.onlyProjects].map((projectId) => String(projectId || '').trim()).filter(Boolean).sort()
      : [];
    const syncKey = `${modContext.stateFile || stateFile}:${minecraftVersion}:${Boolean(options.refreshAll)}:${Boolean(options.adaptToVersion)}:${Boolean(options.preserveMods)}:${ensureStandardMods}:${Boolean(options.standardModsOnly)}:${[...(options.refreshProjects || [])].join(',')}:${requestedProjectIds.join(',')}`;
    if (pendingSyncs.has(syncKey)) {
      return pendingSyncs.get(syncKey);
    }

    const launchPreflightCacheKey = getLaunchPreflightCacheKey(modContext, minecraftVersion, {
      ...options,
      ensureStandardMods,
      requestedProjectIds
    });
    const currentLaunchPreflightSnapshot = launchPreflightCacheKey
      ? getLaunchPreflightSnapshot(modContext, minecraftVersion)
      : '';
    if (launchPreflightCacheKey) loadLaunchPreflightCache();
    const cachedLaunchPreflightSnapshot = launchPreflightCacheKey
      ? successfulLaunchPreflightSnapshots.get(launchPreflightCacheKey)
      : '';
    if (currentLaunchPreflightSnapshot && currentLaunchPreflightSnapshot === cachedLaunchPreflightSnapshot) {
      const cachedState = readState(modContext);
      const files = cachedState.activeSync?.minecraftVersion === minecraftVersion
        ? cachedState.activeSync.files || []
        : [];
      return {
        synced: files.length,
        totalProjects: Object.keys(cachedState.projects || {}).length,
        files,
        autoDisabledProjects: cachedState.autoDisabledProjects || [],
        disabledProjects: cachedState.disabledProjects || [],
        pendingStandardMods: getPendingStandardMods(cachedState, minecraftVersion, modContext),
        warnings: [],
        cachedPreflight: true
      };
    }

    const promise = (async () => {
      ensureDir(modContext.modsDir);
      ensureDir(getDisabledDir(modContext));
      ensureDir(getLibraryDir(modContext));
      const state = readState(modContext);
      let nativePreparation = Promise.resolve();
      if (fsModule === fs) {
        const archivePaths = [
          ...listActiveModJarPaths(modContext),
          ...Object.values(state.projects || {}).map(project => project.versions?.[minecraftVersion]?.libraryPath).filter(Boolean),
          ...listJarFiles(getDisabledDir(modContext)).map((name) => pathModule.join(getDisabledDir(modContext), name))
        ];
        if (options.adaptToVersion) nativePreparation = nativeFileLoader.primeArchivesWithin(archivePaths);
        // Launch validation reads the manifests it needs directly. Priming the
        // UI archive cache here starts a Rust helper that competes with the JVM
        // for disk and CPU during Fabric initialization, and Minecraft never
        // consumes that cache. Keep this work for background/UI sync operations.
        else if (!options.launchPreflight) void nativeFileLoader.primeArchives(archivePaths);
      }
      const warnings = [];
      if (options.adaptToVersion) {
        // Only prefetch immutable API metadata concurrently. Dependency resolution
        // and filesystem commits remain ordered inside the operation lock.
        const projects = Object.entries(state.projects || {}).filter(([projectId, project]) => {
          const entry = project.versions?.[minecraftVersion];
          const optionalDeferredProject = options.deferIncompatibleDownloads
            && !isProtectedProject(project.projectId || projectId, project, modContext);
          if (optionalDeferredProject) return false;
          return !entry?.libraryPath || !fsModule.existsSync(entry.libraryPath);
        });
        let nextProject = 0;
        // Start bounded lookahead without waiting for the slowest project's API.
        // fetchJson shares in-flight requests with the ordered installer below.
        void Promise.all([
          ...Array.from({ length: Math.min(4, projects.length) }, async () => {
            while (nextProject < projects.length) {
              const [projectId] = projects[nextProject++];
              await Promise.allSettled([fetchProject(projectId), fetchVersions(projectId)]);
            }
          })
        ]);
        await nativePreparation;
      }
      const standardModsOnly = Boolean(options.standardModsOnly);
      const onlyProjects = requestedProjectIds.length ? new Set(requestedProjectIds) : null;
      const standardProjectIds = getStandardProjectIds(modContext);
      let resolverBlocked = '';
      const operationTracker = options.operationTracker;
      const updateOperation = (patch) => operationTracker?.update({ Status: 'Running', ...patch });
      const plannedProjectIds = new Set([
        ...Object.keys(state.projects || {}),
        ...requiredManagedSet
      ]);
      let completedProjects = 0;
      const totalProjects = Math.max(1, plannedProjectIds.size);
      const markProjectInstalled = (_projectId, title) => {
        completedProjects += 1;
        const label = String(title || _projectId || '');
        updateOperation({
          Stage: 'InstallingMods',
          CurrentMod: label,
          CurrentModStatus: label ? `${label} wird angepasst...` : '',
          Completed: completedProjects,
          Total: Math.max(totalProjects, completedProjects)
        });
      };
      updateOperation({
        Stage: 'CheckingMods',
        CurrentMod: '',
        Completed: 0,
        Total: totalProjects
      });
      if (!standardModsOnly) {
        if (hasBlockedModPurgeRules()) purgeBlockedModFiles(modContext, warnings);
        if (!options.recovery) reconcileExternallyDeletedMods(modContext, state, warnings);
        pruneMissingActiveSyncFiles(state, warnings);
      }

      try {
        ensureRequiredBundled(modContext, minecraftVersion, state, warnings, options.updateCandidates);
      } catch (error) {
        warnings.push(`Failed to ensure bundled mods: ${error.message}`);
      }

      if (!options.adaptToVersion) await retireSupersededManagedFiles(modContext, state, warnings, { repairInPlace: true });

      const reinstalledMods = !standardModsOnly && !onlyProjects && !options.adaptToVersion
        ? await reinstallIncompatibleMods(modContext, minecraftVersion, state, warnings, {
            operationTracker, activeOnly: options.launchPreflight, preserveManualDisables: options.preserveManualDisables
          })
        : [];

      try {
        updateOperation({ Stage: 'CheckingDependencies', CurrentMod: '' });
        var manifestDependencyResolution = options.adaptToVersion ? { projectRequirements: new Map() }
          : await resolveActiveManifestDependencies(modContext, state, {
          modContext,
          keepEnabledOnFailure: Boolean(options.launchPreflight),
          preserveManualDisables: options.preserveManualDisables,
          adaptToVersion: Boolean(options.adaptToVersion),
          operationTracker,
          onProjectInstalled: markProjectInstalled
        });
      } catch (error) {
        resolverBlocked = error.message;
        warnings.push(`Gemeinsame Mod-Abhängigkeit konnte nicht aufgelöst werden: ${error.message}`);
      }

      const manifestDependencyRequirements = manifestDependencyResolution?.projectRequirements || new Map();
      updateOperation({ Stage: 'CheckingCompatibility', CurrentMod: '' });

      const refreshProjects = options.refreshProjects instanceof Set ? options.refreshProjects : new Set();
      if (!options.launchPreflight) {
        for (const projectId of requiredManagedSet) {
          if (modContext?.type === 'pack' && projectId !== normalizedFabricApiProjectId && !ensureStandardMods) {
            continue;
          }
          if (!state.projects[projectId]) {
            state.projects[projectId] = { projectId, projectType: 'mod', versions: {} };
          }
        }
      }
      const migrationQueue = options.adaptToVersion
        ? (Array.isArray(operationTracker?.status.MigrationQueue) ? operationTracker.status.MigrationQueue
          : Object.keys(state.projects || {}).map(projectId => ({ projectId,
            name: String(state.projects[projectId]?.title || projectId), state: 'pending' })))
        : null;
      if (migrationQueue) {
        const pendingIndex = migrationQueue.findIndex(item => item.state !== 'done' && item.state !== 'unavailable');
        updateOperation({ MigrationQueue: migrationQueue, MigrationIndex: pendingIndex < 0 ? migrationQueue.length : pendingIndex });
      }
      const checkpoint = (projectId, itemState) => {
        if (!migrationQueue) return;
        const index = migrationQueue.findIndex(item => item.projectId === projectId);
        if (index >= 0) migrationQueue[index].state = itemState;
        updateOperation({ MigrationQueue: migrationQueue,
          MigrationIndex: itemState === 'pending' ? index : index + 1,
          CurrentProjectId: itemState === 'pending' ? projectId : '',
          CurrentMod: itemState === 'pending' ? migrationQueue[index]?.name || projectId : '' });
      };
      const commitProject = async projectId => {
        if (!migrationQueue) return;
        const scope = new Set([projectId]);
        for (const id of scope) for (const dependency of getProjectDependencyIds(state, id, minecraftVersion)) scope.add(dependency);
        writeState(state, modContext);
        await copyManagedFiles(modContext, minecraftVersion, state, warnings, { ...options, projectScope: scope });
        writeState(state, modContext);
        checkpoint(projectId, 'done');
      };
      const projectIds = migrationQueue ? migrationQueue.map(item => item.projectId) : Object.keys(state.projects || {});
      for (const projectId of projectIds) {
        const queued = migrationQueue?.find(item => item.projectId === projectId);
        if (queued?.state === 'unavailable') continue;
        if (queued?.state === 'done') {
          const activeFile = (state.activeSync?.files || []).find(entry => entry.projectId === projectId && entry.minecraftVersion === minecraftVersion);
          if (activeFile?.targetPath && fsModule.existsSync(activeFile.targetPath)
              && await verifyHashAsync(activeFile.targetPath, activeFile.sha1 || '')) continue;
        }
        if (onlyProjects && !onlyProjects.has(projectId)) {
          continue;
        }
        if (options.updateCandidates?.get(projectId)?.bundled) continue;
        if (standardModsOnly && !standardProjectIds.has(projectId)) {
          continue;
        }
        const manuallyDisabledHidden = isHiddenProject(projectId, state.projects[projectId], modContext)
          && canDisableProject(projectId, state.projects[projectId], modContext)
          && !state.autoDisabledProjects.includes(projectId);
        if (state.disabledProjects.includes(projectId) && (options.preserveManualDisables || !options.refreshDisabledProjects || manuallyDisabledHidden)) {
          if (migrationQueue) checkpoint(projectId, 'unavailable');
          continue;
        }
        const compatibilityCheck = state.projects[projectId]?.compatibilityChecks?.[minecraftVersion];
        // A launch preflight must never silently retry a mod the user/compatibility
        // resolver has already disabled. Version adaptation and explicit refreshes
        // can still reconsider it; ordinary starts leave it disabled.
        if (state.autoDisabledProjects.includes(projectId)
            && !options.adaptToVersion
            && (options.launchPreflight || (!options.refreshAll && compatibilityCheck) || !options.refreshDisabledProjects)) {
          if (migrationQueue) checkpoint(projectId, 'unavailable');
          continue;
        }
        checkpoint(projectId, 'pending');

        const versionEntry = state.projects[projectId]?.versions?.[minecraftVersion];
        const stale = !versionEntry
          || !versionEntry.libraryPath
          || !fsModule.existsSync(versionEntry.libraryPath)
          || !cachedVersionSupportsMinecraft(versionEntry, minecraftVersion)
          || (versionEntry.sha1 && !await verifyHashAsync(versionEntry.libraryPath, versionEntry.sha1))
          || !isArchiveProfileCompatible(versionEntry.libraryPath, modContext, projectId)
          || (options.refreshAll && !options.adaptToVersion)
          || refreshProjects.has(projectId)
          || (!options.launchPreflight && !options.adaptToVersion && isStaleManagedVersion(versionEntry, minecraftVersion));
        if (options.deferIncompatibleDownloads && options.adaptToVersion && stale
            && !isProtectedProject(projectId, state.projects[projectId], modContext)) {
          disableManagedProject(modContext, state, projectId, `No compatible build is installed for Minecraft ${minecraftVersion}.`);
          const project = state.projects[projectId];
          project.compatibilityChecks = project.compatibilityChecks || {};
          project.compatibilityChecks[minecraftVersion] = { checkedAt: 'pending' };
          writeState(state, modContext);
          if (migrationQueue) checkpoint(projectId, 'unavailable');
          warnings.push(`${project.title || projectId}: Compatible update availability will be checked when the launcher starts.`);
          continue;
        }
        if (!stale && state.autoDisabledProjects.includes(projectId)) {
          state.autoDisabledProjects = state.autoDisabledProjects.filter(id => id !== projectId);
          if (!state.disabledProjects.includes(projectId)) delete state.disabledProjectReasons[projectId];
        }
        if (!stale && !options.adaptToVersion) {
          continue;
        }
        if (!stale && options.adaptToVersion && versionEntry) {
          try {
            assertArchiveProfileCompatibility(versionEntry.libraryPath, modContext, projectId);
            completedProjects += 1;
            await commitProject(projectId);
            continue;
          } catch (_error) {
            // Loader-incompatible stored build must be resolved again.
          }
        }

        try {
          const requiredVersionRequirements = manifestDependencyRequirements.get(projectId) || [];
          const requestedUpdate = options.updateCandidates?.get(projectId);
          const projectTitle = String(state.projects[projectId]?.title || projectId);
          updateOperation({
            Stage: 'InstallingMods',
            CurrentMod: projectTitle,
            CurrentModStatus: `${projectTitle} wird überprüft...`,
            Completed: completedProjects,
            Total: Math.max(totalProjects, completedProjects)
          });
          await ensureProjectInstalled(projectId, minecraftVersion, modContext, state, {
            keepEnabledOnFailure: Boolean(options.launchPreflight || requestedUpdate),
            requiredVersionId: requestedUpdate?.versionId,
            preserveManualDisables: options.preserveManualDisables,
            forceRefresh: Boolean((((options.refreshAll && !options.adaptToVersion) || refreshProjects.has(projectId)) && !requiredVersionRequirements.length)),
            adaptToVersion: Boolean(options.adaptToVersion),
            allowUnavailableMods: Boolean(options.allowUnavailableMods || options.adaptToVersion),
            requiredVersionRequirements,
            visited: new Set(),
            installationSource: state.projects[projectId]?.installationSource,
            modContext,
            operationTracker,
            onProjectInstalled: markProjectInstalled
          });
          await commitProject(projectId);
        } catch (error) {
          const project = state.projects[projectId];
          const message = `${project?.title || projectId}: ${error.message}`;
          if (options.updateCandidates?.has(projectId)) {
            warnings.push(message);
            continue;
          }
          if (options.launchPreflight && !options.adaptToVersion) {
            if (launchRequiredManagedSet.has(projectId)) {
              const repairError = new Error(`Mod-Neuinstallation fehlgeschlagen: ${message}`);
              repairError.code = 'MOD_RESOLUTION_BLOCKED';
              throw repairError;
            }
            const unavailableReason = error?.message || NO_COMPATIBLE_VERSION_REASON;
            disableManagedProject(modContext, state, projectId, unavailableReason);
            const optionalProject = state.projects[projectId];
            optionalProject.compatibilityChecks = optionalProject.compatibilityChecks || {};
            optionalProject.compatibilityChecks[minecraftVersion] = {
              checkedAt: 'pending',
              error: unavailableReason
            };
            warnings.push(`${optionalProject.title || projectId}: disabled for Minecraft ${minecraftVersion}; a compatible build could not be prepared.`);
            writeState(state, modContext);
            continue;
          }
          const incompatible = error?.code === 'NO_COMPATIBLE_MODRINTH_VERSION'
            || error?.code === 'INCOMPATIBLE_MOD';
          if (incompatible && isProtectedProject(projectId, project, modContext)) {
            markPendingStandardMod(state, projectId, minecraftVersion, error.message, modContext);
            if (launchRequiredManagedSet.has(projectId)) {
              resolverBlocked = resolverBlocked || message;
            }
            warnings.push(message);
            if (migrationQueue) {
              writeState(state, modContext);
              if (launchRequiredManagedSet.has(projectId)) {
                checkpoint(projectId, 'pending');
                break;
              }
              checkpoint(projectId, 'unavailable');
            }
            continue;
          }
          if (incompatible) {
            const unavailableReason = error?.code === 'NO_COMPATIBLE_MODRINTH_VERSION'
              ? NO_COMPATIBLE_VERSION_REASON
              : (error.message || NO_COMPATIBLE_VERSION_REASON);
            disableManagedProject(modContext, state, projectId, unavailableReason);
            markPendingStandardMod(state, projectId, minecraftVersion, unavailableReason, modContext);
            warnings.push(message);
            if (migrationQueue) {
              writeState(state, modContext);
              checkpoint(projectId, 'unavailable');
            }
            continue;
          }
          if (migrationQueue && options.adaptToVersion && !launchRequiredManagedSet.has(projectId)) {
            const unavailableReason = `Could not prepare a compatible build for Minecraft ${minecraftVersion}: ${error.message}`;
            if (isProtectedProject(projectId, project, modContext)) {
              markPendingStandardMod(state, projectId, minecraftVersion, unavailableReason, modContext);
            } else {
              disableManagedProject(modContext, state, projectId, unavailableReason);
            }
            if (!isProtectedProject(projectId, project, modContext)) {
              project.compatibilityChecks = project.compatibilityChecks || {};
              project.compatibilityChecks[minecraftVersion] = {
                checkedAt: 'pending',
                error: unavailableReason
              };
            }
            warnings.push(`${project.title || projectId}: disabled for Minecraft ${minecraftVersion}; a compatible build could not be prepared.`);
            writeState(state, modContext);
            checkpoint(projectId, 'unavailable');
            continue;
          }
          if (options.allowUnavailableMods || options.adaptToVersion) {
            if (options.allowUnavailableMods && isProtectedProject(projectId, project, modContext)) {
              markPendingStandardMod(state, projectId, minecraftVersion, error.message, modContext);
            }
            warnings.push(message);
            if (migrationQueue) { resolverBlocked = resolverBlocked || message; break; }
            continue;
          }
          resolverBlocked = resolverBlocked || message;
          warnings.push(message);
        }
      }

      if (migrationQueue && resolverBlocked) {
        writeState(state, modContext);
        return { blocked: true, blockedReason: resolverBlocked, warnings, files: state.activeSync?.files || [] };
      }

      updateOperation({ Stage: 'VerifyingDownloads', CurrentMod: '' });
      await copyManagedFiles(modContext, minecraftVersion, state, warnings, options);
      await retireSupersededManagedFiles(modContext, state, warnings, { repairInPlace: true });
      if (options.deferIncompatibleDownloads || options.adaptToVersion) {
        disableIncompatibleLocalMods(modContext, minecraftVersion, state, warnings);
      }

      // Dependencies discovered in a freshly activated JAR must be checked in
      // the same preflight. Each successful pass installs into the library,
      // stages once, and then verifies the resulting active set again.
      const MAX_DEPENDENCY_PASSES = 8;
      for (let pass = 0; pass < MAX_DEPENDENCY_PASSES; pass += 1) {
        updateOperation({ Stage: 'CheckingDependencies', CurrentMod: '' });
        const verification = await resolveActiveManifestDependencies(modContext, state, {
          modContext,
          keepEnabledOnFailure: Boolean(options.launchPreflight),
          preserveManualDisables: options.preserveManualDisables,
          adaptToVersion: Boolean(options.adaptToVersion),
          operationTracker,
          onProjectInstalled: markProjectInstalled
        });
        if (!verification.resolved.length) break;
        if (pass === MAX_DEPENDENCY_PASSES - 1) {
          throw new Error('Die Dependency-Auflösung wurde nach mehreren vollständigen Prüfläufen nicht stabil.');
        }
        updateOperation({ Stage: 'VerifyingDownloads', CurrentMod: '' });
        await copyManagedFiles(modContext, minecraftVersion, state, warnings, options);
      }
      updateOperation({ Stage: 'RemovingIncompatibleMods', CurrentMod: '' });
      if (!options.preserveMods) {
        cleanupDuplicateFilesystemMods(modContext, state, minecraftVersion, warnings);
      }
      includeLocalRequiredModsInActiveSync(modContext, state, minecraftVersion);
      if (!standardModsOnly && hasBlockedModPurgeRules()) purgeBlockedModFiles(modContext, warnings);
      state.activeSync.files = (state.activeSync?.files || []).filter((entry) => (
        entry?.targetPath && fsModule.existsSync(entry.targetPath)
      ));
      updateOperation({ Stage: 'RemovingIncompatibleMods', CurrentMod: '', Status: 'Running' });
      const additionalReinstalledMods = standardModsOnly || onlyProjects || options.deferIncompatibleDownloads
        ? []
        : await reinstallIncompatibleMods(modContext, minecraftVersion, state, warnings, {
            operationTracker, activeOnly: options.launchPreflight, preserveManualDisables: options.preserveManualDisables
          });
      updateOperation({
        Stage: 'RemovingIncompatibleMods',
        CurrentMod: '',
        Status: 'Running',
        Completed: additionalReinstalledMods.length,
        Total: additionalReinstalledMods.length
      });
      updateOperation({ Stage: 'FinalVerification', CurrentMod: '', Status: 'Running' });
      const files = Array.isArray(state.activeSync?.files) ? state.activeSync.files : [];
      if (!resolverBlocked) {
        logger.info('[MOD-RESOLVER] Validation passed', {
          minecraftVersion,
          activeFiles: files.length,
          reason: 'all active manifest dependencies resolved'
        });
      }
      rememberObservedMods(modContext, state);
      writeState(state, modContext);

      if (launchPreflightCacheKey && !resolverBlocked) {
        const verifiedSnapshot = getLaunchPreflightSnapshot(modContext, minecraftVersion);
        if (verifiedSnapshot) {
          successfulLaunchPreflightSnapshots.set(launchPreflightCacheKey, verifiedSnapshot);
          while (successfulLaunchPreflightSnapshots.size > 8) {
            successfulLaunchPreflightSnapshots.delete(successfulLaunchPreflightSnapshots.keys().next().value);
          }
          saveLaunchPreflightCache();
        }
      }

      return {
        synced: files.length,
        totalProjects: Object.keys(state.projects || {}).length,
        files,
        retiredIncompatibleMods: [],
        reinstalledMods: uniqueStrings([...reinstalledMods, ...additionalReinstalledMods]),
        autoDisabledProjects: uniqueStrings(state.autoDisabledProjects),
        disabledProjects: uniqueStrings([...(state.disabledProjects || []), ...(state.autoDisabledProjects || [])]),
        pendingStandardMods: getPendingStandardMods(state, minecraftVersion, modContext),
        warnings: uniqueStrings(warnings),
        blocked: Boolean(resolverBlocked),
        blockedReason: resolverBlocked
      };
    })().finally(() => pendingSyncs.delete(syncKey));

    pendingSyncs.set(syncKey, promise);
    return promise;
  }

  function getLaunchPreflightCacheKey(modContext, minecraftVersion, options = {}) {
    const refreshProjects = options.refreshProjects;
    const hasRefreshProjects = refreshProjects instanceof Set
      ? refreshProjects.size > 0
      : Array.isArray(refreshProjects) ? refreshProjects.length > 0 : Boolean(refreshProjects);
    const requestedProjectIds = Array.isArray(options.requestedProjectIds)
      ? options.requestedProjectIds
      : options.onlyProjects instanceof Set
        ? [...options.onlyProjects].map((projectId) => String(projectId || '').trim()).filter(Boolean).sort()
        : [];
    const canReuse = Boolean(options.launchPreflight)
      && !options.refreshAll
      && !options.adaptToVersion
      && !options.recovery
      && !options.refreshDisabledProjects
      && !options.standardModsOnly
      && !hasRefreshProjects
      && !requestedProjectIds.length
      && fsModule === fs;
    if (!canReuse) return '';
    return [
      normalizePath(modContext.stateFile || stateFile),
      String(minecraftVersion || ''),
      normalizePath(modContext.modsDir),
      String(modContext.type || ''),
      String(modContext.loader || ''),
      String(modContext.loaderVersion || ''),
      String(Boolean(options.ensureStandardMods || modContext.installStandardMods)),
      String(Boolean(options.preserveMods)),
      requiredBundledMods.filter((mod) => isBundledModSelected(mod, modContext))
        .map((mod) => `${mod.projectId || mod.fileName || ''}:${getBundledModAsset(mod, minecraftVersion)?.assetPath || ''}`)
        .sort().join(','),
      [...requiredManagedSet].sort().join(','),
      [...launchRequiredManagedSet].sort().join(',')
    ].join(':');
  }

  function loadLaunchPreflightCache() {
    if (launchPreflightCacheLoaded || fsModule !== fs) return;
    launchPreflightCacheLoaded = true;
    const cache = readJson(launchPreflightCacheFile, null);
    if (cache?.schema !== LAUNCH_PREFLIGHT_CACHE_SCHEMA || !cache.entries || typeof cache.entries !== 'object') return;
    for (const [key, snapshot] of Object.entries(cache.entries).slice(-8)) {
      if (typeof snapshot === 'string' && snapshot) successfulLaunchPreflightSnapshots.set(key, snapshot);
    }
  }

  function saveLaunchPreflightCache() {
    if (fsModule !== fs) return;
    try {
      writeJson(launchPreflightCacheFile, {
        schema: LAUNCH_PREFLIGHT_CACHE_SCHEMA,
        entries: Object.fromEntries([...successfulLaunchPreflightSnapshots.entries()].slice(-8))
      });
    } catch (error) {
      warn('Could not save successful launch preflight cache.', { error: serializeError(error) });
    }
  }

  function hasVerifiedLaunchPreflight(modContext, options = {}) {
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    if (!minecraftVersion) return false;
    const cacheKey = getLaunchPreflightCacheKey(modContext, minecraftVersion, {
      ...options,
      launchPreflight: true,
      ensureStandardMods: Boolean(options.ensureStandardMods || modContext.installStandardMods)
    });
    if (!cacheKey) return false;
    loadLaunchPreflightCache();
    const currentSnapshot = getLaunchPreflightSnapshot(modContext, minecraftVersion);
    return Boolean(currentSnapshot && currentSnapshot === successfulLaunchPreflightSnapshots.get(cacheKey));
  }

  function getLaunchPreflightSnapshot(modContext, minecraftVersion) {
    if (fsModule !== fs) return '';
    try {
      const statePath = modContext.stateFile || stateFile;
      const stateStat = fs.statSync(statePath);
      const state = readState(modContext);
      const directories = [modContext.modsDir, getDisabledDir(modContext)];
      const directoryState = [];
      const optionalFilePaths = new Set([pathModule.join(configDir, 'modrinth-downloads.json')]);
      const filePaths = new Set(optionalFilePaths);

      for (const directory of directories) {
        try {
          const stat = fs.statSync(directory);
          if (!stat.isDirectory()) return '';
          // The mods directory also contains short-lived launcher operation files.
          // Its directory timestamps change when those are written, so fingerprint
          // only JAR names here and use each JAR's stat below for invalidation.
          const jarNames = fs.readdirSync(directory).filter((name) => /\.jar$/iu.test(name)).sort();
          directoryState.push(`${normalizePath(directory)}:${jarNames.join('\u0001')}`);
          for (const name of jarNames) filePaths.add(pathModule.join(directory, name));
        } catch (error) {
          if (error?.code !== 'ENOENT') return '';
          directoryState.push(`${normalizePath(directory)}:missing`);
        }
      }

      for (const project of Object.values(state.projects || {})) {
        const libraryPath = project?.versions?.[minecraftVersion]?.libraryPath;
        if (libraryPath) filePaths.add(libraryPath);
      }
      for (const runtimeArchive of modContext.runtimeDependencyArchives || []) {
        if (runtimeArchive) filePaths.add(runtimeArchive);
      }
      for (const requiredMod of requiredBundledMods) {
        if (!isBundledModSelected(requiredMod, modContext)) continue;
        if (requiredMod.skipUnsupportedVersions && !requiredMod.assetPathByMinecraftVersion?.[minecraftVersion]) continue;
        const bundledAsset = getBundledModAsset(requiredMod, minecraftVersion);
        if (bundledAsset?.assetPath) filePaths.add(bundledAsset.assetPath);
      }
      if (state.activeSync?.minecraftVersion === minecraftVersion) {
        for (const entry of state.activeSync.files || []) {
          if (entry?.targetPath) filePaths.add(entry.targetPath);
        }
      }

      const fileState = [];
      for (const filePath of [...filePaths].sort()) {
        try {
          const stat = fs.statSync(filePath);
          if (!stat.isFile()) return '';
          fileState.push(`${normalizePath(filePath)}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
        } catch (error) {
          if (error?.code === 'ENOENT' && optionalFilePaths.has(filePath)) {
            fileState.push(`${normalizePath(filePath)}:missing`);
          } else {
            return '';
          }
        }
      }
      return `${LAUNCH_PREFLIGHT_CACHE_SCHEMA}:${stateStat.size}:${stateStat.mtimeMs}:${stateStat.ctimeMs}|${directoryState.sort().join('|')}|${fileState.join('|')}`;
    } catch {
      return '';
    }
  }

  async function installModrinthMod(projectReference, target = {}, operation = null) {
    invalidateInstalledModsCache();
    const type = projectType(projectReference);
    const canInstallWhileMinecraftRuns = type === 'resourcepack' || type === 'shader';
    if (type === 'modpack') return installModrinthModpack(projectReference, target);
    let modContext;
    try {
      modContext = operation?.modContext || getModrinthInstallContext(target);
    } catch (error) {
      return { success: false, error: error.message };
    }
    if (isMinecraftRunning({ modContext }) && !canInstallWhileMinecraftRuns) {
      return { success: false, error: "Mods can't be changed while Minecraft is running in this profile." };
    }

    if (type !== 'mod') {
      try {
        return await runOperation('ContentInstallation', modContext, () => (
          installDownloadableModrinthProject(projectReference, type, target)
        ), {
          ProjectId: resolveProjectId(projectReference)
        });
      } catch (error) {
        return { success: false, error: error.message };
      }
    }

    const minecraftVersion = String(modContext.minecraftVersion || '').trim();
    if (!minecraftVersion) {
      return { success: false, error: 'Bitte wähle zuerst eine Fabric-Version aus.' };
    }

    if (!operation) {
      try {
        return await runOperation('ModInstallation', modContext, operationTracker => (
          installModrinthMod(projectReference, target, { modContext, operationTracker })
        ), {
          ProjectId: resolveProjectId(projectReference)
        });
      } catch (error) {
        return { success: false, error: error.message };
      }
    }

    const state = readState(modContext);
    try {
      await ensureProjectInstalled(projectReference, minecraftVersion, modContext, state, {
        forceRefresh: true,
        visited: new Set(),
        installationSource: 'manual',
        operationTracker: operation.operationTracker
      });
      writeState(state, modContext);
      const syncResult = await syncManagedModsForVersion(modContext.versionId, {
        modContext,
        operationTracker: operation.operationTracker
      });
      const installedProjectId = resolveProjectId(projectReference);
      const installedState = readState(modContext);
      const installedEntry = (installedState.activeSync?.files || []).find((entry) => (
        String(entry?.projectId || '').trim() === installedProjectId
        && String(entry?.minecraftVersion || '').trim() === minecraftVersion
        && entry?.targetPath
        && isInside(modContext.modsDir, entry.targetPath)
        && fsModule.existsSync(entry.targetPath)
        && verifyHash(entry.targetPath, entry.sha1 || '')
      ));
      if (!installedEntry) {
        throw new Error(`${installedProjectId}: Die Installation wurde nicht im Mods-Ordner bestätigt.`);
      }
      assertArchiveProfileCompatibility(installedEntry.targetPath, modContext, installedProjectId);
      const title = installedState.projects[installedProjectId]?.title || installedProjectId;
      logger.info('[MOD-RESOLVER] Installation verified', {
        projectId: installedProjectId,
        minecraftVersion,
        loader: String(modContext.loader || 'fabric'),
        loaderVersion: String(modContext.loaderVersion || ''),
        targetPath: installedEntry.targetPath,
        versionId: String(installedState.projects?.[installedProjectId]?.versions?.[minecraftVersion]?.versionId || '')
      });
      return {
        success: true,
        warning: formatManagedModsWarning([
          getModrinthTargetChangeWarning(target, modContext),
          ...(syncResult.warnings || [])
        ]),
        message: modContext.type === 'pack'
          ? `${title} wurde in ${modContext.name} installiert.`
          : `${title} wurde für Fabric ${minecraftVersion} installiert.`,
        // The just-completed transactional sync has already populated the
        // folder. Re-entering it while this installation still owns the lock
        // would be a competing operation.
        mods: await getInstalledMods(modContext.versionId, { modContext, skipManagedSync: true })
      };
    } catch (error) {
      writeState(state, modContext);
      return {
        success: false,
        error: error.message,
        warning: formatManagedModsWarning([getModrinthTargetChangeWarning(target, modContext)]),
        mods: await getInstalledMods(modContext.versionId, { modContext, skipManagedSync: true })
      };
    }
  }

  async function refreshInstalledMod(modId) {
    const projectId = parseProjectModId(modId);
    if (!projectId) {
      return { success: false, error: 'Manuelle Mods können nicht automatisch aktualisiert werden.' };
    }
    const modContext = getActiveModContext();
    const state = readState(modContext);
    const project = state.projects[projectId];
    if (!project) {
      return { success: false, error: 'Der Mod wurde nicht mehr gefunden.' };
    }
        const syncResult = await syncManagedModsForVersion(modContext.versionId, {
      refreshProjects: new Set([projectId]),
      modContext,
      operation: 'Mod-Update'
    });
    return {
      success: true,
      warning: formatManagedModsWarning(syncResult.warnings),
      message: `${project.title || projectId} wurde für ${getCurrentMinecraftVersion()} aktualisiert.`,
      mods: await getInstalledMods(modContext.versionId)
    };
  }

  function getHiddenModsBackupDir(modContext, minecraftVersion) {
    const configuredDirectory = String(modContext?.hiddenModsBackupDir || '').trim();
    if (configuredDirectory) {
      return configuredDirectory;
    }
    return pathModule.join(
      getLibraryDir(modContext),
      '.hidden-mod-backups',
      safeName(minecraftVersion, 'unknown-version'),
      'hidden-mods'
    );
  }

  function isHiddenOrProtectedProject(projectId, project, modContext) {
    return isHiddenProject(projectId, project, modContext)
      || isProtectedProject(projectId, project, modContext);
  }

  function assertArchiveProfileCompatibility(filePath, modContext, projectId) {
    assertArchiveLoaderCompatibility(filePath, modContext, projectId);
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    const manifest = readFabricManifest(filePath);
    const requiredMinecraft = manifest?.depends?.minecraft;
    const brokenMinecraft = manifest?.breaks?.minecraft;
    if (requiredMinecraft && !modVersionSatisfies(requiredMinecraft, minecraftVersion)) {
      throw createIncompatibleModError(`${projectId} benötigt Minecraft ${requiredMinecraft}, ausgewählt ist ${minecraftVersion}.`);
    }
    if (brokenMinecraft && modVersionSatisfies(brokenMinecraft, minecraftVersion)) {
      throw createIncompatibleModError(`${projectId} ist mit Minecraft ${minecraftVersion} inkompatibel.`);
    }
    const classTweakerIssue = getArchiveClassTweakerIssue(filePath, modContext);
    if (classTweakerIssue) throw createIncompatibleModError(classTweakerIssue);
  }

  function isArchiveProfileCompatible(filePath, modContext, projectId) {
    try {
      assertArchiveProfileCompatibility(filePath, modContext, projectId);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function copyFileAtomicallyVerified(sourcePath, destinationPath, expectedSha1 = '') {
    if (!sourcePath || !fsModule.existsSync(sourcePath)) {
      throw new Error(`${pathModule.basename(sourcePath || destinationPath)}: Quelldatei fehlt.`);
    }
    ensureDir(pathModule.dirname(destinationPath));
    const sourceSha1 = String(expectedSha1 || hashFile(sourcePath)).trim().toLowerCase();
    if (fsModule.existsSync(destinationPath) && verifyHash(destinationPath, sourceSha1)) {
      return { copied: false, sha1: sourceSha1 };
    }

    const temporaryPath = `${destinationPath}.restore-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      fsModule.copyFileSync(sourcePath, temporaryPath);
      if (!fsModule.existsSync(temporaryPath) || !verifyHash(temporaryPath, sourceSha1)) {
        throw new Error(`${pathModule.basename(destinationPath)}: Kopie konnte nicht geprüft werden.`);
      }
      if (fsModule.existsSync(destinationPath)) {
        fsModule.unlinkSync(destinationPath);
      }
      fsModule.renameSync(temporaryPath, destinationPath);
      if (!fsModule.existsSync(destinationPath) || !verifyHash(destinationPath, sourceSha1)) {
        throw new Error(`${pathModule.basename(destinationPath)}: Wiederhergestellte Datei konnte nicht geprüft werden.`);
      }
      return { copied: true, sha1: sourceSha1 };
    } finally {
      if (fsModule.existsSync(temporaryPath)) {
        tryUnlink(temporaryPath);
      }
    }
  }

  function removeFileVerified(filePath) {
    if (!filePath || !fsModule.existsSync(filePath)) {
      return false;
    }
    fsModule.unlinkSync(filePath);
    if (fsModule.existsSync(filePath)) {
      throw new Error(`${pathModule.basename(filePath)} konnte nicht entfernt werden.`);
    }
    return true;
  }

  function readHiddenModsBackupManifest(backupDirectory, minecraftVersion) {
    const manifestPath = pathModule.join(backupDirectory, '.x-hidden-mods.json');
    const manifest = readJson(manifestPath, null);
    if (!manifest || String(manifest.minecraftVersion || '').trim() !== minecraftVersion) {
      return { manifestPath, files: [] };
    }
    return {
      manifestPath,
      files: Array.isArray(manifest.files) ? manifest.files : []
    };
  }

  function writeHiddenModsBackupManifest(manifestPath, modContext, minecraftVersion, files) {
    writeJson(manifestPath, {
      version: 1,
      profileType: String(modContext?.type || 'global'),
      profileId: String(modContext?.packId || ''),
      versionId: String(modContext?.versionId || ''),
      minecraftVersion,
      updatedAt: new Date().toISOString(),
      files: files.map((entry) => ({
        projectId: entry.projectId,
        fileName: entry.fileName,
        sha1: entry.sha1,
        size: getFileSize(entry.backupPath)
      }))
    });
  }

  function getHiddenBackupSourceRecords(modContext, state, minecraftVersion) {
    const activeByProject = new Map((state.activeSync?.minecraftVersion === minecraftVersion
      ? (state.activeSync.files || [])
      : [])
      .filter((entry) => entry?.projectId)
      .map((entry) => [String(entry.projectId), entry]));
    const records = [];
    for (const [projectId, project] of Object.entries(state.projects || {})) {
      if (!isHiddenOrProtectedProject(projectId, project, modContext)) {
        continue;
      }
      const versionEntry = project?.versions?.[minecraftVersion];
      const activeEntry = activeByProject.get(projectId);
      const sourcePath = [versionEntry?.libraryPath, activeEntry?.targetPath]
        .map((entry) => String(entry || '').trim())
        .find((entry) => entry && fsModule.existsSync(entry));
      if (!sourcePath) {
        continue;
      }
      const expectedSha1 = String(versionEntry?.sha1 || activeEntry?.sha1 || '').trim().toLowerCase();
      if (expectedSha1 && !verifyHash(sourcePath, expectedSha1)) {
        continue;
      }
      assertArchiveProfileCompatibility(sourcePath, modContext, projectId);
      records.push({
        projectId,
        project,
        sourcePath,
        fileName: safeJarName(activeEntry?.fileName || versionEntry?.fileName || pathModule.basename(sourcePath)),
        sha1: expectedSha1 || hashFile(sourcePath)
      });
    }
    return records;
  }

  async function restoreHiddenModsFromVersionBackup(versionId = getEffectiveSelectedVersionId()) {
    if (isMinecraftRunning()) {
      return { success: false, error: "Mods can't be changed while Minecraft is running.", restored: 0, removed: 0, warnings: [] };
    }
    const modContext = getActiveModContext(versionId);
    try {
      return await runOperation('HiddenModsRestore', modContext, async (operationTracker) => {
        const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
        if (!minecraftVersion) {
          throw new Error('Bitte wähle zuerst eine Minecraft-Version aus.');
        }

        const backupDirectory = getHiddenModsBackupDir(modContext, minecraftVersion);
        ensureDir(backupDirectory);
        ensureDir(modContext.modsDir);
        ensureDir(getDisabledDir(modContext));
        const state = readState(modContext);
        const warnings = [];
        const backupManifest = readHiddenModsBackupManifest(backupDirectory, minecraftVersion);
        const recordsByProject = new Map();

        operationTracker.update({
          Stage: 'CheckingMods',
          CurrentMod: '',
          Status: 'Running',
          Total: Math.max(1, Object.keys(state.projects || {}).length)
        });

        for (const entry of backupManifest.files) {
          const projectId = String(entry?.projectId || '').trim();
          const fileName = safeJarName(entry?.fileName || 'mod.jar');
          const backupPath = pathModule.join(backupDirectory, fileName);
          const project = state.projects?.[projectId];
          if (!projectId
              || !project
              || !isHiddenOrProtectedProject(projectId, project, modContext)
              || !isInside(backupDirectory, backupPath)
              || !fsModule.existsSync(backupPath)
              || (entry.sha1 && !verifyHash(backupPath, entry.sha1))) {
            continue;
          }
          try {
            assertArchiveProfileCompatibility(backupPath, modContext, projectId);
            recordsByProject.set(projectId, {
              projectId,
              project,
              fileName,
              backupPath,
              sha1: String(entry.sha1 || hashFile(backupPath)).toLowerCase()
            });
          } catch (error) {
            warnings.push(`${fileName}: Backup ist nicht mit ${minecraftVersion} kompatibel (${error.message}).`);
          }
        }

        // Older launcher versions stored only JARs in this folder.  Adopt
        // those local files when they can be unambiguously matched to a
        // hidden/protected project for this exact Minecraft version.
        for (const backupPath of listJarFilePathsRecursive(backupDirectory)) {
          const fileName = pathModule.basename(backupPath);
          let projectId = getRequiredProjectIdForLocalFile(backupPath);
          if (!projectId) {
            projectId = Object.entries(state.projects || {}).find(([candidateProjectId, project]) => {
              const versionEntry = project?.versions?.[minecraftVersion];
              return isHiddenOrProtectedProject(candidateProjectId, project, modContext)
                && versionEntry
                && (String(versionEntry.fileName || '').toLowerCase() === fileName.toLowerCase()
                  || (versionEntry.sha1 && verifyHash(backupPath, versionEntry.sha1)));
            })?.[0] || '';
          }
          const project = state.projects?.[projectId];
          if (!projectId || recordsByProject.has(projectId) || !project || !isHiddenOrProtectedProject(projectId, project, modContext)) {
            continue;
          }
          try {
            assertArchiveProfileCompatibility(backupPath, modContext, projectId);
            const expectedSha1 = String(project?.versions?.[minecraftVersion]?.sha1 || '').trim().toLowerCase();
            if (expectedSha1 && !verifyHash(backupPath, expectedSha1)) {
              continue;
            }
            recordsByProject.set(projectId, {
              projectId,
              project,
              fileName,
              backupPath,
              sha1: expectedSha1 || hashFile(backupPath)
            });
          } catch (error) {
            warnings.push(`${fileName}: Altes Backup ist nicht mit ${minecraftVersion} kompatibel (${error.message}).`);
          }
        }

        for (const source of getHiddenBackupSourceRecords(modContext, state, minecraftVersion)) {
          if (recordsByProject.has(source.projectId)) {
            continue;
          }
          const backupPath = pathModule.join(backupDirectory, source.fileName);
          const copied = copyFileAtomicallyVerified(source.sourcePath, backupPath, source.sha1);
          recordsByProject.set(source.projectId, {
            ...source,
            backupPath,
            sha1: copied.sha1
          });
          logger.info('[hidden-mods] Version backup prepared', {
            projectId: source.projectId,
            minecraftVersion,
            sourcePath: source.sourcePath,
            backupPath
          });
        }

        const records = [...recordsByProject.values()];
        writeHiddenModsBackupManifest(backupManifest.manifestPath, modContext, minecraftVersion, records);
        const desiredByProject = new Map(records.map((entry) => [entry.projectId, entry]));
        const desiredPaths = new Set(records.map((entry) => normalizePath(pathModule.join(modContext.modsDir, entry.fileName))));
        const removedNames = [];

        const removeWrongHiddenFile = (filePath, projectId) => {
          const desired = desiredByProject.get(projectId);
          const isDesiredPath = desired && desiredPaths.has(normalizePath(filePath));
          const isDesiredFile = isDesiredPath && verifyHash(filePath, desired.sha1);
          if (!isDesiredFile && fsModule.existsSync(filePath)) {
            movePreserving(filePath, pathModule.join(getRemovedDir(modContext), 'hidden-backup-replaced'));
            removedNames.push(pathModule.basename(filePath));
          }
        };

        for (const entry of state.activeSync?.files || []) {
          const projectId = String(entry?.projectId || '').trim();
          const project = state.projects?.[projectId];
          if (entry?.targetPath
              && fsModule.existsSync(entry.targetPath)
              && isInside(modContext.modsDir, entry.targetPath)
              && isHiddenOrProtectedProject(projectId, project, modContext)) {
            removeWrongHiddenFile(entry.targetPath, projectId);
          }
        }
        for (const filePath of listJarFilePathsRecursive(getDisabledDir(modContext))) {
          const projectId = findManagedProjectIdForFile(state, filePath) || getRequiredProjectIdForLocalFile(filePath);
          const project = state.projects?.[projectId];
          if (projectId && isHiddenOrProtectedProject(projectId, project, modContext)) {
            removeWrongHiddenFile(filePath, projectId);
          }
        }

        const restoredEntries = [];
        let copiedFiles = 0;
        for (const record of records) {
          operationTracker.update({
            Stage: 'InstallingMods',
            CurrentMod: String(record.project?.title || record.projectId),
            Status: 'Running',
            Completed: restoredEntries.length,
            Total: Math.max(1, records.length)
          });
          const targetPath = pathModule.join(modContext.modsDir, record.fileName);
          const copied = copyFileAtomicallyVerified(record.backupPath, targetPath, record.sha1);
          assertArchiveProfileCompatibility(targetPath, modContext, record.projectId);
          if (copied.copied) copiedFiles += 1;
          restoredEntries.push({
            projectId: record.projectId,
            fileName: record.fileName,
            targetPath,
            libraryPath: record.project?.versions?.[minecraftVersion]?.libraryPath || record.backupPath,
            minecraftVersion,
            sha1: copied.sha1,
            restoredFromBackup: true
          });
        }

        const restoredProjectIds = new Set(restoredEntries.map((entry) => entry.projectId));
        const previousActiveFiles = state.activeSync?.minecraftVersion === minecraftVersion
          ? (state.activeSync.files || [])
          : [];
        state.activeSync = {
          minecraftVersion,
          files: [
            ...previousActiveFiles.filter((entry) => {
              const projectId = String(entry?.projectId || '').trim();
              const project = state.projects?.[projectId];
              return !restoredProjectIds.has(projectId)
                && !isHiddenOrProtectedProject(projectId, project, modContext)
                && entry?.targetPath
                && fsModule.existsSync(entry.targetPath);
            }),
            ...restoredEntries
          ]
        };
        for (const projectId of restoredProjectIds) {
          state.disabledProjects = (state.disabledProjects || []).filter((entry) => entry !== projectId);
          state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((entry) => entry !== projectId);
          delete state.disabledProjectReasons[projectId];
        }
        recordDecision(state, 'restored-hidden-mods-from-version-backup', {
          versionId: String(modContext.versionId || versionId || ''),
          minecraftVersion,
          backupDirectory,
          restoredProjects: [...restoredProjectIds],
          copiedFiles,
          removedFiles: uniqueStrings(removedNames)
        });
        rememberObservedMods(modContext, state);
        writeState(state, modContext);
        invalidateInstalledModsCache();

        operationTracker.update({
          Stage: 'FinalVerification',
          CurrentMod: '',
          Status: 'Running',
          Completed: restoredEntries.length,
          Total: Math.max(1, records.length)
        });
        logger.info('[hidden-mods] Version backup restored', {
          profile: String(modContext.name || modContext.packId || 'Launcher-Standard'),
          versionId: String(modContext.versionId || versionId || ''),
          minecraftVersion,
          backupDirectory,
          restored: restoredEntries.length,
          copied: copiedFiles,
          removed: uniqueStrings(removedNames).length,
          warnings
        });
        return {
          success: true,
          restored: restoredEntries.length,
          copied: copiedFiles,
          removed: uniqueStrings(removedNames).length,
          removedNames: uniqueStrings(removedNames),
          backupDirectory,
          minecraftVersion,
          warnings: uniqueStrings(warnings),
          warning: formatManagedModsWarning(warnings),
          message: restoredEntries.length
            ? `${restoredEntries.length} ausgeblendete Mod${restoredEntries.length === 1 ? '' : 's'} für Minecraft ${minecraftVersion} aus dem Versions-Backup wiederhergestellt.`
            : `Hidden-Mod-Backup für Minecraft ${minecraftVersion} wurde erstellt; es waren keine lokalen Hidden Mods zum Wiederherstellen vorhanden.`
        };
      });
    } catch (error) {
      errorLog('Hidden mod backup restore failed', {
        versionId: String(modContext?.versionId || versionId || ''),
        minecraftVersion: String(modContext?.minecraftVersion || ''),
        modsDir: String(modContext?.modsDir || ''),
        backupDirectory: getHiddenModsBackupDir(modContext, String(modContext?.minecraftVersion || '')),
        error: serializeError(error)
      });
      return { success: false, error: error.message, restored: 0, removed: 0, warnings: [] };
    }
  }

  async function retryPendingStandardMods(versionId = getEffectiveSelectedVersionId(), options = {}) {
    const modContext = options.modContext || getActiveModContext(versionId);
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    const stateBefore = readState(modContext);
    const pendingBefore = getPendingStandardMods(stateBefore, minecraftVersion, modContext);
    if (!minecraftVersion || !pendingBefore.length) {
      return {
        success: true,
        checked: 0,
        installed: 0,
        remaining: pendingBefore,
        warnings: []
      };
    }

    const syncResult = await syncManagedModsForVersion(modContext.versionId || versionId, {
      modContext,
      refreshProjects: new Set(pendingBefore.map((entry) => entry.projectId)),
      refreshDisabledProjects: true,
      allowUnavailableMods: true,
      preserveMods: true,
      ensureStandardMods: true,
      standardModsOnly: true,
      operation: 'Startup-Standard-Mod-Check',
      silent: options.silent !== false
    });
    const stateAfter = readState(modContext);
    const remaining = getPendingStandardMods(stateAfter, minecraftVersion, modContext);
    const remainingIds = new Set(remaining.map((entry) => entry.projectId));
    const installedProjectIds = pendingBefore
      .map((entry) => entry.projectId)
      .filter((projectId) => !remainingIds.has(projectId));
    return {
      success: true,
      checked: pendingBefore.length,
      installed: installedProjectIds.length,
      installedProjectIds,
      remaining,
      warnings: syncResult.warnings || []
    };
  }

  async function retryPendingHiddenMods(versionId = getEffectiveSelectedVersionId(), options = {}) {
    const modContext = options.modContext || getActiveModContext(versionId);
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    const stateBefore = readState(modContext);
    const pendingBefore = (stateBefore.pendingHiddenMods || []).filter((entry) => (
      String(entry?.minecraftVersion || '').trim() === minecraftVersion
      && isHiddenProject(entry?.projectId, stateBefore.projects?.[entry?.projectId] || {}, modContext)
    ));
    if (!minecraftVersion || !pendingBefore.length) {
      return { success: true, checked: 0, installed: 0, remaining: pendingBefore, warnings: [] };
    }
    const syncResult = await syncManagedModsForVersion(modContext.versionId || versionId, {
      modContext,
      launchPreflight: true,
      refreshProjects: new Set(pendingBefore.map((entry) => entry.projectId)),
      refreshDisabledProjects: true,
      allowUnavailableMods: true,
      preserveMods: true,
      operation: 'Startup-Hidden-Mod-Check',
      silent: options.silent !== false
    });
    const stateAfter = readState(modContext);
    const remaining = (stateAfter.pendingHiddenMods || []).filter((entry) => String(entry?.minecraftVersion || '').trim() === minecraftVersion);
    const remainingIds = new Set(remaining.map((entry) => entry.projectId));
    return {
      success: true,
      checked: pendingBefore.length,
      installed: pendingBefore.filter((entry) => !remainingIds.has(entry.projectId)).length,
      remaining,
      warnings: syncResult.warnings || []
    };
  }

  async function cleanupDuplicateMods(versionId = getEffectiveSelectedVersionId()) {
    if (isMinecraftRunning()) return { success: false, error: "Mods can't be changed while Minecraft is running." };
    const modContext = getActiveModContext(versionId);
    const operationConflict = getOperationConflict(modContext);
    if (operationConflict) return { success: false, error: operationConflict };
    const state = readState(modContext);
    const warnings = [];
    const filesBefore = [
      ...listActiveModJarPaths(modContext),
      ...listJarFilePaths(getDisabledDir(modContext))
    ];

    cleanupDuplicateFilesystemMods(
      modContext,
      state,
      String(modContext.minecraftVersion || ''),
      warnings
    );
    rememberObservedMods(modContext, state);
    writeState(state, modContext);

    const removedNames = filesBefore
      .filter((filePath) => !fsModule.existsSync(filePath))
      .map((filePath) => pathModule.basename(filePath));
    return {
      removed: removedNames.length,
      removedNames,
      warnings: uniqueStrings(warnings)
    };
  }

  async function cleanupNumberedAndDuplicateMods(versionId = getEffectiveSelectedVersionId()) {
    if (isMinecraftRunning()) return { success: false, error: "Mods can't be changed while Minecraft is running." };
    const modContext = getActiveModContext(versionId);
    const operationConflict = getOperationConflict(modContext);
    if (operationConflict) return { success: false, error: operationConflict };
    const state = readState(modContext);
    const warnings = [];
    const numberedRemovedNames = [];
    const duplicateFilesBefore = [
      ...listActiveModJarPaths(modContext),
      ...listJarFilePaths(getDisabledDir(modContext))
    ];
    cleanupDuplicateFilesystemMods(
      modContext,
      state,
      String(modContext.minecraftVersion || ''),
      warnings
    );
    const duplicateRemovedNames = duplicateFilesBefore
      .filter((filePath) => !fsModule.existsSync(filePath))
      .map((filePath) => pathModule.basename(filePath));

    writeState(state, modContext);
    const requiredResult = await syncManagedModsForVersion(modContext.versionId || versionId, {
      modContext,
      refreshProjects: new Set(requiredManagedSet),
      refreshDisabledProjects: true
    });
    warnings.push(...(requiredResult.warnings || []));

    const removedNames = uniqueStrings([...numberedRemovedNames, ...duplicateRemovedNames]);
    return {
      removed: removedNames.length,
      numberedRemoved: numberedRemovedNames.length,
      duplicatesRemoved: duplicateRemovedNames.length,
      removedNames,
      warnings: uniqueStrings(warnings),
      message: removedNames.length
        ? `${removedNames.length} bestätigte doppelte Mod-Datei${removedNames.length === 1 ? '' : 'en'} archiviert. Fehlende Pflichtmods wurden geprüft und wiederhergestellt.`
        : 'Keine bestätigten doppelten Mods gefunden. Nummerierte Dateinamen wurden beibehalten.'
    };
  }

  function quarantineCorruptedModsForLaunch(modContext = getActiveModContext(), options = {}) {
    if (isMinecraftRunning({ allowLaunchReservation: Boolean(options.launchPreflight) })) {
      throw new Error("Mods can't be changed while Minecraft is running.");
    }
    const state = readState(modContext);
    const warnings = [];
    const quarantined = [];
    for (const filePath of listActiveModJarPaths(modContext)) {
      let corrupted = false;
      let fileDescriptor = null;
      try {
        const fileSize = fsModule.statSync(filePath).size;
        if (fileSize < 22) {
          corrupted = true;
        } else {
          // ZIP's end-of-central-directory record is in the final 65,557 bytes.
          // Read only that tail instead of loading every full mod JAR at launch.
          const tailLength = Math.min(fileSize, 0xffff + 22);
          const tail = Buffer.allocUnsafe(tailLength);
          fileDescriptor = fsModule.openSync(filePath, 'r');
          const bytesRead = fsModule.readSync(fileDescriptor, tail, 0, tailLength, fileSize - tailLength);
          fsModule.closeSync(fileDescriptor);
          fileDescriptor = null;
          let foundEndRecord = false;
          if (bytesRead === tailLength) {
            for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
              if (tail.readUInt32LE(offset) === 0x06054b50) {
                foundEndRecord = true;
                break;
              }
            }
          }
          corrupted = !foundEndRecord;
        }
      } catch (_error) {
        corrupted = true;
      } finally {
        if (fileDescriptor !== null) {
          try { fsModule.closeSync(fileDescriptor); } catch (_error) {}
        }
      }
      if (!corrupted) {
        continue;
      }

      const projectId = findManagedProjectIdForFile(state, filePath) || getRequiredProjectIdForLocalFile(filePath);
      const targetDir = projectId
        ? pathModule.join(getRemovedDir(modContext), 'corrupted')
        : getDisabledDir(modContext);
      const archivedPath = movePreserving(filePath, targetDir);
      state.activeSync.files = (state.activeSync?.files || []).filter((entry) => (
        normalizePath(entry?.targetPath || '') !== normalizePath(filePath)
      ));
      recordDecision(state, 'quarantined-corrupted-mod', {
        fileName: pathModule.basename(filePath),
        archivedPath,
        projectId,
        minecraftVersion: String(modContext?.minecraftVersion || '')
      });
      quarantined.push(pathModule.basename(filePath));
      warnings.push(`${pathModule.basename(filePath)}: beschädigte JAR wurde zur Wiederherstellung archiviert.`);
    }

    if (quarantined.length) {
      rememberObservedMods(modContext, state);
      writeState(state, modContext);
      invalidateInstalledModsCache();
    }
    return { quarantined, warnings: uniqueStrings(warnings) };
  }

  async function getInstalledManagedModProjectIds(versionId = getEffectiveSelectedVersionId(), options = {}) {
    const modContext = options.modContext || getActiveModContext(versionId);
    if (options.sync !== false) {
      await syncManagedModsForVersion(modContext.versionId || versionId, { modContext, silent: true });
    }
    const state = readState(modContext);
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    const installed = [];
    for (const entry of state.activeSync?.minecraftVersion === minecraftVersion ? state.activeSync.files || [] : []) {
      if (!entry?.projectId || !entry.targetPath || !isInside(modContext.modsDir, entry.targetPath)) continue;
      const projectId = String(entry.projectId).trim();
      if (isHiddenProject(projectId, state.projects?.[projectId], modContext)) continue;
      if (fsModule.existsSync(entry.targetPath) && await verifyHashAsync(entry.targetPath, entry.sha1 || '')) installed.push(projectId);
    }
    return uniqueStrings(installed);
  }

  async function checkAutoDisabledManagedModAvailability(modContext = getActiveModContext()) {
    const minecraftVersion = String(modContext?.minecraftVersion || '').trim();
    const contextKey = getOperationKey(modContext);
    if (!minecraftVersion || !contextKey) return { checked: 0 };
    const key = `${contextKey}:${minecraftVersion}`;
    if (startupAvailabilityChecks.has(key)) return startupAvailabilityChecks.get(key);
    const promise = (async () => {
      const state = readState(modContext);
      const manuallyDisabled = new Set(state.disabledProjects || []);
      const candidates = uniqueStrings(state.autoDisabledProjects || []).filter((projectId) => (
        !manuallyDisabled.has(projectId)
        && !launchRequiredManagedSet.has(projectId)
        && !isHiddenProject(projectId, state.projects?.[projectId], modContext)
      ));
      let checked = 0;
      for (let index = 0; index < candidates.length; index += 4) {
        const results = await Promise.all(candidates.slice(index, index + 4).map(async (projectId) => {
          if (!state.projects?.[projectId]) return null;
          const check = { checkedAt: new Date().toISOString(), versionId: '', versionNumber: '', fileName: '', error: '' };
          try {
            const versions = await fetchVersions(projectId);
            const selection = chooseCompatibleVersion(versions, minecraftVersion, { loader: modContext.loader || 'fabric' });
            const selected = selection.selected;
            const primaryFile = selected ? selectPrimaryJarFile(selected) : null;
            if (selected && primaryFile) {
              check.versionId = String(selected.id || '').trim();
              check.versionNumber = String(selected.version_number || selected.name || '').trim();
              check.fileName = String(primaryFile.filename || '').trim();
            }
          } catch (error) {
            check.error = String(error?.message || error);
            logger.warn('Could not check compatible mod availability at launcher startup.', {
              projectId, minecraftVersion, error: check.error
            });
          }
          return { projectId, check };
        }));
        const latestState = readState(modContext);
        for (const result of results.filter(Boolean)) {
          if (!(latestState.autoDisabledProjects || []).includes(result.projectId)
              || (latestState.disabledProjects || []).includes(result.projectId)) continue;
          const project = latestState.projects?.[result.projectId];
          if (!project) continue;
          project.compatibilityChecks = project.compatibilityChecks || {};
          project.compatibilityChecks[minecraftVersion] = result.check;
          checked += 1;
        }
        writeState(latestState, modContext);
      }
      invalidateInstalledModsCache(modContext.versionId);
      return { checked };
    })();
    startupAvailabilityChecks.set(key, promise);
    promise.catch(() => startupAvailabilityChecks.delete(key));
    return promise;
  }

  async function getManagedModUpdateStatus(modContext = getActiveModContext(), { forceRefresh = false } = {}) {
    if (modContext.loader !== 'fabric' || !modContext.minecraftVersion) return { pendingCount: 0, candidates: [] };
    const { minecraftVersion } = modContext;
    const state = readState(modContext);
    const manualDisables = new Set(state.disabledProjects);
    const autoDisables = new Set(state.autoDisabledProjects);
    const activeFiles = new Map(state.activeSync.files
      .filter(file => file.targetPath && isInside(modContext.modsDir, file.targetPath) && fsModule.existsSync(file.targetPath))
      .map(file => [file.projectId, file]));
    const projects = Object.entries(state.projects).filter(([projectId, project]) => (
      !manualDisables.has(projectId) && !project.bundled && !getRequiredBundledMod(projectId)
      && (activeFiles.has(projectId) || autoDisables.has(projectId))
    ));
    const pending = new Set(projects.filter(([projectId]) => autoDisables.has(projectId)).map(([projectId]) => projectId));
    const candidates = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, projects.length) }, async () => {
      while (cursor < projects.length) {
        const [projectId, project] = projects[cursor++];
        try {
          const response = await fetchVersions(projectId, { forceRefresh });
          const versions = Array.isArray(response) ? response : [];
          const active = activeFiles.get(projectId);
          const saved = project.versions?.[active?.minecraftVersion || minecraftVersion];
          const cached = saved?.libraryPath && fsModule.existsSync(saved.libraryPath) ? saved : null;
          const current = active ? saved : cached;
          const installedHash = normalizeId(current?.sourceSha1 || active?.sha1 || current?.sha1 || '');
          const installedRelease = versions.find(version => (
            (current?.versionId && version.id === current.versionId)
            || (installedHash && version.files?.some(file => normalizeId(file.hashes?.sha1) === installedHash))
          ));
          const installedVersion = String(installedRelease?.version_number || current?.versionNumber
            || (active && readFabricManifest(active.targetPath)?.version) || '').trim();
          const canUpdateTo = version => {
            if (!version?.id || current?.versionId === version.id) return false;
            const file = selectPrimaryJarFile(version);
            if (!file || shouldPurgeModFile(file.filename)) return false;
            if (installedHash && installedHash === normalizeId(file.hashes?.sha1 || '')) return false;
            if (installedRelease && versionDateMs(installedRelease) > versionDateMs(version)) return false;
            if (installedVersion && compareModVersions(version.version_number, installedVersion) < 0) return false;
            return Boolean(current?.versionId || installedHash || installedVersion !== version.version_number);
          };
          const { selected } = chooseCompatibleVersion(versions, minecraftVersion, { loader: modContext.loader });
          if (canUpdateTo(selected)) {
            candidates.push({ projectId, versionId: selected.id });
            pending.add(projectId);
          } else if (!pending.has(projectId) && installedVersion && versions.some(version => (
            compareModVersions(version.version_number, installedVersion) > 0
              && canUpdateTo(version)
          ))) {
            pending.add(projectId);
          }
        } catch (error) {
          logger.info('[MOD-RESOLVER] Could not check for a mod update', { projectId, error: error.message });
        }
      }
    }));
    return { pendingCount: pending.size, candidates };
  }

  async function installCompatibleModVersion(modId, { modContext = getActiveModContext(), operationTracker } = {}) {
    if (isMinecraftRunning({ modContext })) return { success: false, error: "Mods can't be changed while Minecraft is running." };
    if (!operationTracker) {
      try {
        return await runOperation('CompatibleModCheck', modContext, tracker => (
          installCompatibleModVersion(modId, { modContext, operationTracker: tracker })
        ));
      } catch (error) {
        return { success: false, error: error.message };
      }
    }
    const minecraftVersion = String(modContext.minecraftVersion || '').trim();
    const requestedFile = parseFileModId(modId);
    const disabledDir = getDisabledDir(modContext);
    const noReplacement = () => ({ success: true, installed: false,
      message: `No compatible version was found for Minecraft ${minecraftVersion}.` });
    if (modContext.loader !== 'fabric') return noReplacement();
    const isDisabledArchive = (filePath) => isInside(disabledDir, filePath) && /\.jar$/iu.test(filePath)
      && fsModule.existsSync(filePath) && fsModule.lstatSync(filePath).isFile()
      && isInside(fsModule.realpathSync(disabledDir), fsModule.realpathSync(filePath));
    try {
      return await (async () => {
        const state = readState(modContext);
        if (requestedFile && !isDisabledArchive(requestedFile)) {
          return { success: false, error: 'The disabled mod file could not be found.' };
        }
        let projectId = requestedFile ? findManagedProjectIdForFile(state, requestedFile)
          : resolveProjectId(parseProjectModId(modId) || modId);
        const originalProject = state.projects?.[projectId];
        const archived = requestedFile ? [requestedFile] : listJarFilePaths(disabledDir).filter(file =>
          isDisabledArchive(file) && findManagedProjectIdForFile(state, file) === projectId);
        const original = archived.length ? readFabricManifest(archived[0]) : null;
        if (!requestedFile && (!originalProject || (!archived.length && !state.disabledProjects.includes(projectId)
            && !state.autoDisabledProjects.includes(projectId)))) {
          return { success: false, error: 'The mod is not disabled in this profile.' };
        }
        if (isXClientModEntry({ ...originalProject, projectId, modId: original?.id, fileName: pathModule.basename(archived[0] || '') })
            || (projectId && getRequiredBundledMod(projectId))) {
          return { success: false, error: 'This mod is provided by the launcher.' };
        }
        if (!projectId) {
          try {
            const lookup = await fetchVersionByHash(hashFile(requestedFile), { forceRefresh: true });
            projectId = resolveProjectId(lookup?.project_id);
          } catch (error) {
            if (error.statusCode !== 404) throw error;
            projectId = fabricModProjectMap.get(normalizeId(original?.id)) || aliasMap.get(normalizeId(original?.id)) || '';
          }
          if (!projectId) return noReplacement();
        }
        if (isXClientModEntry({ projectId }) || getRequiredBundledMod(projectId)) {
          return { success: false, error: 'This mod is provided by the launcher.' };
        }
        if (state.activeSync.files.some(entry => entry.projectId === projectId && fsModule.existsSync(entry.targetPath))) {
          return { success: false, error: 'This mod already has an active file in this profile.' };
        }
        const automaticallyDisabled = state.autoDisabledProjects.includes(projectId)
          || Boolean(requestedFile && state.disabledFileReasons?.[pathModule.basename(requestedFile).toLowerCase()]?.automated);
        const keepDisabled = state.disabledProjects.includes(projectId) || !automaticallyDisabled;
        const draft = JSON.parse(JSON.stringify(state));
        draft.disabledProjects = draft.disabledProjects.filter(id => id !== projectId);
        const installed = await ensureProjectInstalled(projectId, minecraftVersion, modContext, draft, {
          forceRefresh: true,
          keepEnabledOnFailure: true,
          preserveManualDisables: true,
          skipRequiredDependencies: keepDisabled,
          validateCandidate: (filePath) => {
            const replacementId = readFabricManifest(filePath)?.id;
            if (!replacementId || (original?.id && replacementId !== original.id)) {
              throw createIncompatibleModError('The replacement JAR does not match the disabled mod.');
            }
            if (!keepDisabled) assertRepairCandidateCompatible(filePath, modContext, { replacementModId: original?.id });
          },
          visited: new Set(),
          installationSource: state.projects[projectId]?.installationSource || 'manual',
          operationTracker
        });
        const updatedId = installed.projectId;
        const entry = installed.versions[minecraftVersion];
        if (installed.compatibilityChecks) delete installed.compatibilityChecks[minecraftVersion];
        const warnings = [];
        if (isMinecraftRunning({ modContext })) throw new Error("Mods can't be changed while Minecraft is running.");
        for (const filePath of archived) {
          if (!isDisabledArchive(filePath)) throw new Error('The disabled mod changed during the compatibility check.');
        }
        if (keepDisabled) {
          draft.disabledProjects = uniqueStrings([...draft.disabledProjects, updatedId]);
          const destination = uniquePath(pathModule.join(disabledDir, safeJarName(entry.fileName)));
          copyFileAtomicallyVerified(entry.libraryPath, destination, entry.sha1);
        } else {
          const scope = new Set([updatedId]);
          for (const id of scope) {
            for (const dependency of getProjectDependencyIds(draft, id, minecraftVersion)) {
              const existing = state.projects[dependency]?.versions?.[minecraftVersion];
              const selected = draft.projects[dependency]?.versions?.[minecraftVersion];
              if (!selected?.libraryPath) continue;
              if (existing?.libraryPath === selected.libraryPath && state.activeSync.files.some(file => (
                file.projectId === dependency && fsModule.existsSync(file.targetPath)))) continue;
              scope.add(dependency);
            }
          }
          const replacementPaths = state.activeSync.files.filter(file => scope.has(file.projectId)).map(file => file.targetPath);
          const additionalArchives = [...scope].filter(id => id !== updatedId)
            .map(id => draft.projects[id]?.versions?.[minecraftVersion]?.libraryPath).filter(Boolean);
          assertRepairCandidateCompatible(entry.libraryPath, modContext, {
            replacementModId: original?.id, replacementPaths, additionalArchives, requirePresentDependencies: true
          });
          await copyManagedFiles(modContext, minecraftVersion, draft, warnings, { projectScope: scope, preserveMods: true });
        }
        for (const filePath of archived) {
          try {
            movePreserving(filePath, pathModule.join(getRemovedDir(modContext), 'compatible-replacements'));
            if (draft.disabledFileReasons) delete draft.disabledFileReasons[pathModule.basename(filePath).toLowerCase()];
          } catch (error) {
            warnings.push(`${pathModule.basename(filePath)} could not be archived: ${error.message}`);
          }
        }
        rememberObservedMods(modContext, draft);
        writeState(draft, modContext);
        invalidateInstalledModsCache(modContext.versionId);
        return {
          success: true,
          installed: true,
          message: `${installed.title || updatedId} was installed for Minecraft ${minecraftVersion}.${keepDisabled ? ' It remains disabled.' : ''}`,
          warning: formatManagedModsWarning(warnings)
        };
      })();
    } catch (error) {
      if (error.code === 'NO_COMPATIBLE_MODRINTH_VERSION' || error.statusCode === 404) return noReplacement();
      return { success: false, error: error.message };
    }
  }

  async function getInstalledMods(versionId = getEffectiveSelectedVersionId(), options = {}) {
    const modContext = options.modContext || getActiveModContext(versionId);
    const mutationLocked = isMinecraftRunning();
    if (!options.skipManagedSync && !mutationLocked) {
      await syncManagedModsForVersion(versionId, { modContext, silent: true });
    }

    const cacheKey = `${modContext.versionId}:${normalizePath(modContext.modsDir)}:${normalizePath(getDisabledDir(modContext))}`;
    const cacheRevision = installedModsCacheRevision;
    const cacheSignature = `${mutationLocked}:${getInstalledModsCacheSignature(modContext)}`;
    const cached = installedModsCache.get(cacheKey);
    if (cached && cached.signature === cacheSignature && Date.now() - cached.createdAt < INSTALLED_MODS_CACHE_TTL_MS) {
      return cached.mods;
    }

    ensureDir(modContext.modsDir);
    ensureDir(getDisabledDir(modContext));
    if (!options.skipManagedSync && !mutationLocked && hasBlockedModPurgeRules()) purgeBlockedModFiles(modContext);
    const state = readState(modContext);
    const managedByPath = new Map((state.activeSync?.files || []).map((entry) => [normalizePath(entry.targetPath), entry]));
    const mods = [];

    const activeJarPaths = listActiveModJarPaths(modContext);
    const disabledJarNames = listJarFiles(getDisabledDir(modContext));
    if (fsModule === fs && !options.skipArchivePriming) {
      await nativeFileLoader.primeArchivesWithin([
        ...activeJarPaths,
        ...disabledJarNames.map((name) => pathModule.join(getDisabledDir(modContext), name))
      ], 75);
    }
    let inventorySliceStartedAt = performance.now();
    async function yieldInventory() {
      if (performance.now() - inventorySliceStartedAt < 8) return;
      await new Promise(resolve => setImmediate(resolve));
      inventorySliceStartedAt = performance.now();
    }
    for (const fullPath of activeJarPaths) {
      await yieldInventory();
      const fileName = pathModule.basename(fullPath);
      const managed = managedByPath.get(normalizePath(fullPath));
      const recoveredProjectId = String(
        managed?.projectId
        || findManagedProjectIdForFile(state, fullPath)
        || getRequiredProjectIdForLocalFile(fullPath)
        || ''
      ).trim();
      if (recoveredProjectId) {
        mods.push(createManagedListEntry(recoveredProjectId, fullPath, fileName, true, state, modContext.minecraftVersion, modContext));
      } else {
        mods.push(createLocalListEntry(fullPath, fileName, true, state, modContext));
      }
    }

    for (const fileName of disabledJarNames) {
      await yieldInventory();
      const fullPath = pathModule.join(getDisabledDir(modContext), fileName);
      const managedProjectId = findManagedProjectIdForFile(state, fullPath) || getRequiredProjectIdForLocalFile(fullPath);
      if (managedProjectId) {
        const entry = createManagedListEntry(managedProjectId, fullPath, fileName, false, state, modContext.minecraftVersion, modContext);
        entry.autoDisabled = modContext.loader !== 'fabric' || (state.autoDisabledProjects || []).includes(managedProjectId);
        entry.disabledReason = state.disabledProjectReasons?.[managedProjectId]?.reason
          || (modContext.loader !== 'fabric' ? 'Fabric mods cannot be enabled for Vanilla Minecraft.'
            : (entry.autoDisabled ? NO_COMPATIBLE_VERSION_REASON : 'Ausgeschaltet.'));
        mods.push(entry);
        continue;
      }
      const localEntry = createLocalListEntry(fullPath, fileName, false, state, modContext);
      const disabledReason = state.disabledFileReasons?.[fileName.toLowerCase()];
      const manifest = readFabricManifest(fullPath);
      const requiredMinecraft = manifest?.depends?.minecraft;
      const brokenMinecraft = manifest?.breaks?.minecraft;
      const incompatible = Boolean(
        (requiredMinecraft && !modVersionSatisfies(requiredMinecraft, modContext.minecraftVersion))
        || (brokenMinecraft && modVersionSatisfies(brokenMinecraft, modContext.minecraftVersion))
      );
      if (incompatible || modContext.loader !== 'fabric' || disabledReason?.automated) {
        localEntry.autoDisabled = true;
        localEntry.disabledReason = disabledReason?.reason || (modContext.loader !== 'fabric'
          ? 'Fabric mods cannot be enabled for Vanilla Minecraft.'
          : NO_COMPATIBLE_VERSION_REASON);
      }
      mods.push(localEntry);
    }

    const disabledProjectIds = new Set([...(state.disabledProjects || []), ...(state.autoDisabledProjects || [])]);
    for (const projectId of disabledProjectIds) {
      await yieldInventory();
      if (mods.some((entry) => entry.projectId === projectId)) {
        continue;
      }
      const project = state.projects[projectId];
      if (!project) {
        continue;
      }
      const versionEntry = project.versions?.[modContext.minecraftVersion] || {};
      const compatibilityCheck = project.compatibilityChecks?.[modContext.minecraftVersion] || {};
      mods.push({
        id: `project:${projectId}`,
        projectId,
        slug: project.slug || '',
        name: getProjectDisplayName(projectId, project),
        description: project.description || '',
        iconUrl: project.iconUrl || '',
        isProtected: isProtectedProject(projectId, project, modContext),
        canDisable: canDisableProject(projectId, project, modContext),
        path: versionEntry.libraryPath || '',
        size: getFileSize(versionEntry.libraryPath),
        enabled: false,
        autoDisabled: (state.autoDisabledProjects || []).includes(projectId),
        disabledReason: state.disabledProjectReasons?.[projectId]?.reason || NO_COMPATIBLE_VERSION_REASON,
        managed: true,
        source: 'modrinth',
        sourceLabel: isHiddenProject(projectId, project, modContext) ? 'Pflichtmod' : 'Modrinth',
        hiddenInModsTab: isHiddenProject(projectId, project, modContext),
        fileName: versionEntry.fileName || '',
        minecraftVersion: modContext.minecraftVersion,
        versionName: versionEntry.versionName || '',
        versionNumber: versionEntry.versionNumber || '',
        compatibleVersionAvailable: Boolean(compatibilityCheck.versionId && compatibilityCheck.fileName),
        compatibleVersionNumber: String(compatibilityCheck.versionNumber || ''),
        lastUpdated: versionEntry.updatedAt || new Date().toISOString()
      });
    }

    if (getInstalledDownloadableModrinthEntries) {
      mods.push(...await getInstalledDownloadableModrinthEntries(modContext));
    }

    const uniqueMods = [];
    const seenModKeys = new Set();
    for (const mod of mods) {
      await yieldInventory();
      const key = mod.projectId
        ? `project:${normalizeId(mod.projectId)}:${String(mod.itemType || 'mod')}`
        : mod.itemType && mod.itemType !== 'mod'
          ? `${mod.itemType}:${normalizePath(mod.path || mod.fileName)}`
          : getLocalModIdentity(mod.path || '', '');
      if (seenModKeys.has(key)) {
        info('Ignored duplicate mod list entry', { key, path: mod.path, name: mod.name });
        continue;
      }
      seenModKeys.add(key);
      uniqueMods.push(mod);
    }
    info('Completed mod scan', {
      modsDirectory: modContext.modsDir,
      foundEntries: mods.length,
      displayedEntries: uniqueMods.length
    });
    const sortedMods = uniqueMods.map(mod => ({ ...mod, isXClientMod: isXClientModEntry(mod) })).sort(sortMods);
    if (cacheRevision === installedModsCacheRevision) {
      installedModsCache.set(cacheKey, { createdAt: Date.now(), signature: cacheSignature, mods: sortedMods });
    }
    return sortedMods;
  }

  async function setInstalledModEnabled(modId, enabled, options = {}) {
    invalidateInstalledModsCache();
    return withModOperationLock(modId, async () => {
      if (isMinecraftRunning({ allowLaunchReservation: Boolean(options.allowLaunchReservation) })) {
        return { success: false, error: "Mods can't be changed while Minecraft is running." };
      }
      const modContext = options.modContext || getActiveModContext();
      const operationConflict = getOperationConflict(modContext);
      if (operationConflict) {
        return { success: false, error: operationConflict };
      }
      const state = readState(modContext);
      const projectId = parseProjectModId(modId);
      if (projectId) {
        const project = state.projects[projectId];
        if (enabled && (state.autoDisabledProjects || []).includes(projectId)) {
          return { success: false, error: 'No compatible version is installed. Install an available version first.' };
        }
        if (!canDisableProject(projectId, project, modContext)) {
          return { success: false, error: 'Diese Pflichtmod muss immer aktiv bleiben.' };
        }
        const relatedProjectIds = enabled ? [projectId] : getDependencyComponentProjectIds(state, projectId, modContext.minecraftVersion);
        if (!enabled && relatedProjectIds.some((id) => !canDisableProject(id, state.projects?.[id], modContext))) {
          return { success: false, error: 'Eine verbundene Pflichtmod muss immer aktiv bleiben.' };
        }
        state.disabledProjects = enabled
          ? (state.disabledProjects || []).filter((id) => id !== projectId)
          : uniqueStrings([...(state.disabledProjects || []), ...relatedProjectIds]);
        if (enabled) {
          state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
          delete state.disabledProjectReasons[projectId];
        }
        recordDecision(state, enabled ? 'enabled-project' : 'disabled-project-with-dependencies', { projectId, relatedProjectIds });
        writeState(state, modContext);
        if (!enabled) {
          // Remove disabled files before the resolver inspects active manifests.
          await copyManagedFiles(modContext, modContext.minecraftVersion, state, [], {
            projectScope: new Set(relatedProjectIds), preserveMods: true
          });
          writeState(state, modContext);
        }
        const syncResult = await syncManagedModsForVersion(modContext.versionId, { modContext });
        return {
          success: true,
          warning: formatManagedModsWarning(syncResult.warnings),
          message: `${project?.title || projectId} wurde ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}${!enabled && relatedProjectIds.length > 1 ? `; ${relatedProjectIds.length - 1} verbundene Abhängigkeit(en) ebenfalls` : ''}.`
        };
      }

      const requestedFilePath = parseFileModId(modId);
      const requestedFileName = requestedFilePath ? pathModule.basename(requestedFilePath) : '';
      const isPackPath = requestedFilePath && (
        (modContext.resourcepacksDir && requestedFilePath.toLowerCase().startsWith(`${pathModule.resolve(modContext.resourcepacksDir).toLowerCase()}${pathModule.sep}`))
        || (modContext.shaderpacksDir && requestedFilePath.toLowerCase().startsWith(`${pathModule.resolve(modContext.shaderpacksDir).toLowerCase()}${pathModule.sep}`))
      );
      const alternateFilePaths = requestedFileName
        ? [
            requestedFilePath,
            ...(isPackPath ? [requestedFilePath.replace(/\.disabled$/iu, ''), `${requestedFilePath}.disabled`] : [
              pathModule.join(modContext.modsDir, requestedFileName),
              pathModule.join(getDisabledDir(modContext), requestedFileName)
            ])
          ]
        : [];
      const filePath = alternateFilePaths.find((candidate) => candidate && fsModule.existsSync(candidate));
      if (!filePath) {
        return { success: false, error: 'Mod-Datei wurde nicht gefunden.' };
      }
      const fileName = pathModule.basename(filePath);
      if (enabled && !isPackPath) {
        const manifest = readFabricManifest(filePath);
        if (manifest && modContext.loader !== 'fabric') {
          return { success: false, error: 'Fabric mods cannot be enabled for Vanilla Minecraft.' };
        }
        const requiredMinecraft = manifest?.depends?.minecraft;
        const brokenMinecraft = manifest?.breaks?.minecraft;
        const incompatible = Boolean(
          (requiredMinecraft && !modVersionSatisfies(requiredMinecraft, modContext.minecraftVersion))
          || (brokenMinecraft && modVersionSatisfies(brokenMinecraft, modContext.minecraftVersion))
        );
        if (incompatible) {
          return { success: false, error: `This mod does not support Minecraft ${modContext.minecraftVersion}.` };
        }
      }
      if (isPackPath) {
        const enabledPath = filePath.replace(/\.disabled$/iu, '');
        const projectType = modContext.resourcepacksDir && isInside(modContext.resourcepacksDir, enabledPath) ? 'resourcepack' : 'shader';
        const packDirectory = projectType === 'resourcepack' ? modContext.resourcepacksDir : modContext.shaderpacksDir;
        const targetPath = enabled ? enabledPath : `${enabledPath}.disabled`;
        if (filePath === targetPath) return { success: true, message: `${fileName} ist bereits ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}.` };
        if (fsModule.existsSync(targetPath) || fsModule.lstatSync(filePath).isSymbolicLink()
            || !isInside(fsModule.realpathSync(packDirectory), fsModule.realpathSync(filePath))) {
          return { success: false, error: 'Das Paket kann nicht sicher verschoben werden.' };
        }
        fsModule.renameSync(filePath, targetPath);
        if (!enabled) migrateContentPackSelection(modContext.gameDir, projectType, pathModule.basename(enabledPath), '');
        return { success: true, message: `${pathModule.basename(enabledPath)} wurde ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}.` };
      }
      if (!enabled && !canDisableLocalFile(filePath, state, modContext)) {
        return { success: false, error: 'Diese Pflichtmod muss immer aktiv bleiben.' };
      }
      if (!enabled) {
        try {
          const moved = disableLocalDependencyComponent(filePath, modContext, state);
          if (moved.length) {
            recordDecision(state, 'disabled-local-mod-with-dependencies', { fileName, moved });
            writeState(state, modContext);
            return { success: true, message: `${fileName} und ${Math.max(0, moved.length - 1)} verbundene Abhängigkeit(en) wurden ausgeschaltet.`, disabledFiles: moved };
          }
        } catch (error) {
          return { success: false, error: `Mod-Datei konnte nicht ausgeschaltet werden: ${error.message}` };
        }
      }
      const targetDir = enabled ? modContext.modsDir : getDisabledDir(modContext);
      const sourceExists = fsModule.existsSync(filePath);
      if (!sourceExists) {
        return { success: false, error: `Mod-Datei ${fileName} wurde bereits entfernt.` };
      }
      // Keep the original filename through every enable/disable round trip.
      // uniquePath() here silently accumulated numbered copies when an older
      // copy was already present in the destination directory.
      const targetPath = pathModule.join(targetDir, fileName);
      if (normalizePath(filePath) === normalizePath(targetPath)) {
        return { success: true, message: `${fileName} ist bereits ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}.` };
      }
      if (fsModule.existsSync(targetPath)) {
        let identical = false;
        try {
          identical = hashFile(filePath) === hashFile(targetPath);
        } catch (_error) { /* report the collision without changing either file */ }
        if (identical) {
          try {
            fsModule.unlinkSync(filePath);
            return { success: true, message: `Doppelte identische Datei ${fileName} wurde bereinigt.` };
          } catch (error) {
            return { success: false, error: `Identische Duplikatdatei ${fileName} konnte nicht bereinigt werden: ${error.message}` };
          }
        }
        return { success: false, error: `Im Zielordner liegt bereits eine andere Datei namens ${fileName}. Beide Dateien wurden beibehalten; bitte prüfe den Ordner.` };
      }
      try {
        fsModule.mkdirSync(targetDir, { recursive: true });
        fsModule.renameSync(filePath, targetPath);
        const sourceStillExists = fsModule.existsSync(filePath);
        const targetStillExists = fsModule.existsSync(targetPath);
        if (sourceStillExists || !targetStillExists) {
          throw new Error(`Datei-Transfer für ${fileName} wurde nicht vollständig bestätigt.`);
        }
        return {
          success: true,
          message: `${fileName} wurde ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}.`
        };
      } catch (error) {
        const sourceStillExists = fsModule.existsSync(filePath);
        const targetStillExists = fsModule.existsSync(targetPath);
        if (!sourceStillExists && targetStillExists && !enabled) {
          try {
            fsModule.renameSync(targetPath, filePath);
          } catch (_restoreError) {
            warn('Failed to restore disabled mod state after failed toggle', {
              filePath,
              targetPath,
              error: serializeError(_restoreError)
            });
          }
        }
        return {
          success: false,
          error: `Mod-Datei konnte nicht ${enabled ? 'eingeschaltet' : 'ausgeschaltet'} werden: ${error.message}`
        };
      }
    });
  }

  function getDependencyComponentProjectIds(state, projectId, minecraftVersion) {
    const seen = new Set();
    const queue = [projectId];
    while (queue.length) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      // Fabric API stays active and must not connect otherwise independent mods.
      if (current !== projectId && isFabricApiProject(current, state.projects?.[current])) continue;
      seen.add(current);
      const neighbours = [...getProjectDependencyIds(state, current, minecraftVersion), ...getRequiredByProjectIds(state, current, minecraftVersion)];
      for (const neighbour of neighbours) if (!seen.has(neighbour)) queue.push(neighbour);
    }
    return [...seen];
  }

  function getManifestRequiredIds(manifest) {
    const depends = manifest?.depends && typeof manifest.depends === 'object' && !Array.isArray(manifest.depends) ? manifest.depends : {};
    return Object.keys(depends).map((id) => id.toLowerCase()).filter((id) => !['minecraft', 'java', 'fabricloader'].includes(id));
  }

  function disableLocalDependencyComponent(filePath, modContext, state) {
    const active = listActiveModJarPaths(modContext).map((candidatePath) => {
      const manifest = readFabricManifest(candidatePath) || {};
      return { path: candidatePath, id: String(manifest.id || '').trim().toLowerCase(), dependencies: getManifestRequiredIds(manifest) };
    });
    const target = active.find((entry) => normalizePath(entry.path) === normalizePath(filePath));
    if (!target) return [];
    const selectedIds = new Set(target.id ? [target.id] : []);
    const selectedPaths = new Set([normalizePath(target.path)]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of active) {
        if (entry.path !== target.path && entry.id === 'fabric-api') continue;
        const selectedDependsOnEntry = entry.id && active.some((item) => selectedPaths.has(normalizePath(item.path)) && item.dependencies.includes(entry.id));
        const connected = selectedPaths.has(normalizePath(entry.path)) || entry.dependencies.some((id) => selectedIds.has(id)) || selectedDependsOnEntry;
        if (connected && !selectedPaths.has(normalizePath(entry.path))) {
          selectedPaths.add(normalizePath(entry.path));
          if (entry.id) selectedIds.add(entry.id);
          changed = true;
        }
      }
    }
    if (active.some((entry) => selectedPaths.has(normalizePath(entry.path))
      && !canDisableLocalFile(entry.path, state, modContext))) {
      throw new Error('Eine verbundene Pflichtmod muss immer aktiv bleiben.');
    }
    const moved = [];
    const transfers = [];
    const duplicateSources = [];
    const plannedTransfers = active.filter((item) => selectedPaths.has(normalizePath(item.path))).map((entry) => {
      const destination = pathModule.join(getDisabledDir(modContext), pathModule.basename(entry.path));
      if (!fsModule.existsSync(destination)) return { entry, destination };
      if (hashFile(entry.path) !== hashFile(destination)) {
        throw new Error(`Im Hidden-Ordner liegt bereits eine andere Datei namens ${pathModule.basename(entry.path)}.`);
      }
      duplicateSources.push(entry.path);
      return null;
    }).filter(Boolean);
    ensureDir(getDisabledDir(modContext));
    try {
      for (const { entry, destination } of plannedTransfers) {
        fsModule.renameSync(entry.path, destination);
        transfers.push({ source: entry.path, destination });
        moved.push(pathModule.basename(destination));
      }
      for (const duplicatePath of duplicateSources) {
        movePreserving(duplicatePath, pathModule.join(getRemovedDir(modContext), 'duplicates'));
        moved.push(pathModule.basename(duplicatePath));
      }
    } catch (error) {
      for (const transfer of transfers.reverse()) {
        try {
          if (!fsModule.existsSync(transfer.source) && fsModule.existsSync(transfer.destination)) {
            fsModule.renameSync(transfer.destination, transfer.source);
          }
        } catch (_restoreError) { /* best effort rollback */ }
      }
      throw error;
    }
    const disabledManagedIds = active.filter(entry => selectedPaths.has(normalizePath(entry.path)))
      .map(entry => findManagedProjectIdForFile(state, entry.path) || getRequiredProjectIdForLocalFile(entry.path))
      .filter(Boolean);
    state.disabledProjects = uniqueStrings([...(state.disabledProjects || []), ...disabledManagedIds]);
    state.activeSync.files = (state.activeSync?.files || []).filter(entry => !selectedPaths.has(normalizePath(entry.targetPath)));
    return moved;
  }

  async function setInstalledModAlias(modId, alias) {
    const normalizedModId = String(modId || '').trim();
    if (!normalizedModId) return { success: false, error: 'Mod wurde nicht gefunden.' };
    const modContext = getActiveModContext();
    const state = readState(modContext);
    const projectId = parseProjectModId(normalizedModId);
    const aliasKey = projectId
      ? `project:${normalizeId(projectId)}`
      : (() => {
          const filePath = parseFileModId(normalizedModId);
          return filePath ? getLocalModIdentity(filePath) : '';
        })();
    if (!aliasKey) return { success: false, error: 'Mod wurde nicht gefunden.' };
    const value = String(alias ?? '').trim().slice(0, 80);
    if (value) state.modAliases[aliasKey] = value;
    else delete state.modAliases[aliasKey];
    writeState(state, modContext);
    return { success: true, alias: value, message: value ? 'Spitzname gespeichert.' : 'Spitzname entfernt.' };
  }

  async function removeInstalledMod(modId, modContext = getActiveModContext()) {
    invalidateInstalledModsCache();
    return withModOperationLock(modId, async () => {
      const normalizedModId = String(modId || '').trim();
      const localFilePath = parseFileModId(normalizedModId);
      const isPathInside = (directory, filePath) => {
        if (!directory || !filePath) return false;
        const relativePath = pathModule.relative(directory, filePath);
        return Boolean(relativePath)
          && relativePath !== '..'
          && !relativePath.startsWith(`..${pathModule.sep}`)
          && !pathModule.isAbsolute(relativePath);
      };
      const isDownloadableContentPack = /^download:(?:shader|resourcepack):/u.test(normalizedModId);
      const isLocalContentPack = isPathInside(modContext.resourcepacksDir, localFilePath)
        || isPathInside(modContext.shaderpacksDir, localFilePath);
      if (isMinecraftRunning() && !isDownloadableContentPack && !isLocalContentPack) {
        return { success: false, error: "Mod can't be deleted while Minecraft is running." };
      }
      const operationConflict = getOperationConflict(modContext);
      if (operationConflict) {
        return { success: false, error: operationConflict };
      }
      if (String(modId || '').startsWith('download:') && removeDownloadableModrinthEntry) {
        const result = await removeDownloadableModrinthEntry(modId, modContext);
        return result;
      }
      const state = readState(modContext);
      const projectId = parseProjectModId(modId);
      if (projectId) {
        const project = state.projects[projectId];
        if (isProtectedProject(projectId, project, modContext)) {
          return { success: false, error: 'Diese Pflichtmod ist erforderlich und kann nicht entfernt werden.' };
        }
        const requiredBy = getRequiredByProjectIds(state, projectId, modContext.minecraftVersion);
        if (requiredBy.length) {
          const names = requiredBy.map((id) => state.projects?.[id]?.title || id);
          recordDecision(state, 'blocked-required-dependency-removal', { projectId, requiredBy });
          writeState(state, modContext);
          return {
            success: false,
            error: `Mod can't be deleted. Required by: ${names.join(', ')}.`,
            requiredBy
          };
        }
        const dependencyIds = getProjectDependencyIds(state, projectId, modContext.minecraftVersion);
        const previousFiles = Array.isArray(state.activeSync?.files) ? state.activeSync.files : [];
        const projectIdentity = previousFiles
          .filter((item) => item.projectId === projectId)
          .map((item) => item.targetPath)
          .filter((filePath) => filePath && fsModule.existsSync(filePath))
          .map((filePath) => getLocalModIdentity(filePath, projectId))[0] || `project:${normalizeId(projectId)}`;
        const filePaths = previousFiles.filter((item) => item.projectId === projectId).map((item) => item.targetPath).filter(Boolean);
        try {
          await removePathsWithoutBlocking(filePaths);
        } catch (error) {
          const failedPath = filePaths.find((filePath) => fsModule.existsSync(filePath)) || filePaths[0] || '';
          return { success: false, error: `Mod-Datei ${pathModule.basename(failedPath)} konnte nicht gelöscht werden: ${error.message}` };
        }
        for (const filePath of filePaths) {
          if (fsModule.existsSync(filePath)) {
            return { success: false, error: `Mod-Datei ${pathModule.basename(filePath)} wurde nach dem Löschen noch gefunden.` };
          }
        }
        deleteStoredCopies(modContext, projectIdentity);
        delete state.projects[projectId];
        state.disabledProjects = (state.disabledProjects || []).filter((id) => id !== projectId);
        state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
        delete state.disabledProjectReasons[projectId];
        state.activeSync.files = previousFiles.filter((entry) => entry.projectId !== projectId);
        recordDecision(state, 'removed-project', { projectId });
        writeState(state, modContext);
        const autoRemoved = removeOrphanedDependencies(state, dependencyIds, modContext);
        writeState(state, modContext);
        return {
          success: true,
          message: `${project?.title || projectId} wurde vollständig entfernt.${autoRemoved.length ? ` Nicht mehr benötigte Abhängigkeiten entfernt: ${autoRemoved.map((id) => state.projects?.[id]?.title || id).join(', ')}.` : ''}`,
          autoRemovedDependencies: autoRemoved
        };
      }

      const filePath = parseFileModId(modId);
      if (!filePath || !fsModule.existsSync(filePath)) {
        return { success: false, error: 'Mod-Datei wurde nicht gefunden.' };
      }
      const fileDeletionBlockReason = getFileDeletionBlockReason(filePath, modContext);
      if (fileDeletionBlockReason) {
        return { success: false, error: fileDeletionBlockReason };
      }
      const fileName = pathModule.basename(filePath);
      if (isLocalContentPack) {
        const directory = isPathInside(modContext.resourcepacksDir, filePath) ? modContext.resourcepacksDir : modContext.shaderpacksDir;
        const contentType = directory === modContext.resourcepacksDir ? 'resourcepack' : 'shader';
        if (fsModule.lstatSync(filePath).isSymbolicLink()
            || !isPathInside(fsModule.realpathSync(directory), fsModule.realpathSync(filePath))) {
          return { success: false, error: 'Das Paket kann nicht sicher entfernt werden.' };
        }
        if (contentType === 'resourcepack' && isMinecraftRunning()) {
          await releaseResourcePackForRemoval(filePath, modContext);
        }
        try {
          await removePathsWithoutBlocking([filePath]);
        } catch (error) {
          if (contentType === 'resourcepack' && isMinecraftRunning() && ['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
            return { success: false, error: 'The resource pack is still open. Deselect it in Minecraft and try again.' };
          }
          throw error;
        }
        if (fsModule.existsSync(filePath)) return { success: false, error: `${fileName} konnte nicht gelöscht werden.` };
        let warning = '';
        try {
          migrateContentPackSelection(modContext.gameDir, contentType, fileName.replace(/\.disabled$/iu, ''), '');
        } catch (error) {
          warning = `Could not update the saved pack selection: ${error.message}`;
        }
        return { success: true, message: `${fileName} wurde entfernt.`, path: '', warning };
      }
      const identity = getLocalModIdentity(filePath);
      try {
        await removePathsWithoutBlocking([filePath]);
      } catch (error) {
        return { success: false, error: `Mod-Datei ${fileName} konnte nicht gelöscht werden: ${error.message}` };
      }
      if (fsModule.existsSync(filePath)) {
        return { success: false, error: `Mod-Datei ${fileName} wurde nach dem Löschen noch gefunden.` };
      }
      const storedCopies = getStoredCopiesForIdentity(modContext, identity);
      await removePathsWithoutBlocking(storedCopies);
      const removedBackups = storedCopies.length;
      return {
        success: true,
        message: `${fileName} wurde vollständig entfernt (${removedBackups} gespeicherte Kopie(n) bereinigt).`,
        path: ''
      };
    });
  }

  function getProjectDependencyIds(state, projectId, minecraftVersion) {
    const dependencies = state.projects?.[projectId]?.versions?.[minecraftVersion]?.dependencies;
    return uniqueStrings((Array.isArray(dependencies) ? dependencies : [])
      .filter((entry) => String(entry?.dependencyType || '').toLowerCase() === 'required')
      .map((entry) => aliasMap.get(normalizeId(entry?.projectId)) || String(entry?.projectId || '').trim())
      .filter(Boolean));
  }

  function getRequiredByProjectIds(state, dependencyProjectId, minecraftVersion) {
    const target = normalizeId(dependencyProjectId);
    return Object.keys(state.projects || {}).filter((projectId) => (
      normalizeId(projectId) !== target
      && getProjectDependencyIds(state, projectId, minecraftVersion).some((id) => normalizeId(id) === target)
    ));
  }

  function removeOrphanedDependencies(state, candidates, modContext) {
    const removed = [];
    const queue = [...uniqueStrings(candidates)];
    while (queue.length) {
      const projectId = queue.shift();
      const project = state.projects?.[projectId];
      if (!project || project.installationSource !== 'dependency') continue;
      if (getRequiredByProjectIds(state, projectId, modContext.minecraftVersion).length) continue;
      const children = getProjectDependencyIds(state, projectId, modContext.minecraftVersion);
      const files = (state.activeSync?.files || []).filter((entry) => entry.projectId === projectId);
      for (const entry of files) {
        const relativePath = entry.targetPath ? pathModule.relative(modContext.modsDir, entry.targetPath) : '..';
        const safelyInsideMods = relativePath && relativePath !== '..'
          && !relativePath.startsWith(`..${pathModule.sep}`)
          && !pathModule.isAbsolute(relativePath);
        if (safelyInsideMods && fsModule.existsSync(entry.targetPath)) {
          fsModule.unlinkSync(entry.targetPath);
        }
      }
      const versionEntry = project.versions?.[modContext.minecraftVersion];
      if (versionEntry?.libraryPath && fsModule.existsSync(versionEntry.libraryPath)) tryUnlink(versionEntry.libraryPath);
      delete state.projects[projectId];
      state.activeSync.files = (state.activeSync?.files || []).filter((entry) => entry.projectId !== projectId);
      state.disabledProjects = (state.disabledProjects || []).filter((id) => id !== projectId);
      state.autoDisabledProjects = (state.autoDisabledProjects || []).filter((id) => id !== projectId);
      delete state.disabledProjectReasons[projectId];
      removed.push(projectId);
      queue.push(...children);
      recordDecision(state, 'removed-orphaned-dependency', { projectId });
    }
    return removed;
  }

  async function importDroppedMods(filePaths, options = {}, operation = null) {
    invalidateInstalledModsCache();
    const modContext = operation?.modContext || getActiveModContext();
    if (isMinecraftRunning({ modContext })) {
      return { success: false, error: "Mods can't be changed while Minecraft is running." };
    }
    const normalizedPaths = uniqueStrings(Array.isArray(filePaths) ? filePaths : [filePaths])
      .map((entry) => pathModule.normalize(String(entry || '').trim()))
      .filter((entry) => entry && pathModule.isAbsolute(entry));
    if (!normalizedPaths.length) {
      return { success: false, error: 'Keine gültige JAR-Datei erkannt.' };
    }

    const minecraftVersion = String(modContext.minecraftVersion || '').trim();
    if (!operation) {
      try {
        return await runOperation('ModInstallation', modContext, operationTracker => (
          importDroppedMods(filePaths, options, { modContext, operationTracker })
        ));
      } catch (error) {
        return { success: false, error: error.message };
      }
    }
    const state = readState(modContext);
    const imported = [];
    const rejected = [];

    for (const filePath of normalizedPaths) {
      const fileName = pathModule.basename(filePath);
      if (!fsModule.existsSync(filePath) || !fileName.toLowerCase().endsWith('.jar')) {
        rejected.push(`${fileName}: Nur vorhandene JAR-Dateien können importiert werden.`);
        continue;
      }

      try {
        if (options?.mode === 'keep') {
          const targetDir = options?.requireManualApproval === true ? getDisabledDir(modContext) : modContext.modsDir;
          ensureDir(targetDir);
          const { path: targetPath } = copyModFileWithoutDuplicate(filePath, pathModule.join(targetDir, fileName));
          rememberKeptLocalMod(state, targetPath);
          imported.push(fileName);
          continue;
        }
        const sha1 = hashFile(filePath);
        let versionData = null;
        try {
          versionData = await fetchVersionByHash(sha1);
        } catch (_error) {
          versionData = null;
        }
        if (versionData?.project_id) {
          await ensureProjectInstalled(versionData.project_id, minecraftVersion, modContext, state, {
            forceRefresh: true,
            visited: new Set(),
            operationTracker: operation.operationTracker
          });
          imported.push(fileName);
          continue;
        }

        if (options?.mode === 'modrinth') {
          rejected.push(`${fileName}: Keine passende Mod auf Modrinth gefunden.`);
          continue;
        }

        const targetDir = options?.requireManualApproval === false ? modContext.modsDir : getDisabledDir(modContext);
        ensureDir(targetDir);
        copyModFileWithoutDuplicate(filePath, pathModule.join(targetDir, fileName));
        imported.push(fileName);
      } catch (error) {
        rejected.push(`${fileName}: ${error.message}`);
      }
    }

    writeState(state, modContext);
    const syncResult = await syncManagedModsForVersion(modContext.versionId, {
      modContext,
      operationTracker: operation.operationTracker
    });
    if (!imported.length) {
      return { success: false, error: rejected[0] || 'Keine Mod konnte importiert werden.', rejected };
    }
    return {
      success: true,
      selectedVersionId: modContext.versionId,
      minecraftVersion,
      installed: imported.length,
      total: normalizedPaths.length,
      warning: formatManagedModsWarning([...rejected, ...(syncResult.warnings || [])]),
      rejected,
      message: `${imported.length} Mod${imported.length === 1 ? '' : 's'} importiert.`,
      mods: await getInstalledMods(modContext.versionId, { modContext, skipManagedSync: true })
    };
  }

  function formatManagedModsWarning(warnings) {
    const items = uniqueStrings(Array.isArray(warnings) ? warnings : [warnings]).filter(Boolean);
    if (!items.length) {
      return '';
    }
    return items.length > 1 ? `${items[0]} | +${items.length - 1} weitere` : items[0];
  }

  function formatManagedModsLaunchMessage(syncResult) {
    const warningText = formatManagedModsWarning(syncResult?.warnings || []);
    return warningText ? ` Hinweis Mods: ${warningText}` : '';
  }

  function assertLaunchRequiredModsSynced(syncResult, minecraftVersion) {
    const autoDisabled = uniqueStrings(syncResult?.autoDisabledProjects || []);
    const activeProjects = new Set((syncResult?.files || []).map((entry) => entry.projectId));
    for (const projectId of launchRequiredManagedSet) {
      if (!isFabricApiProject(projectId) && (syncResult?.disabledProjects || []).includes(projectId)
          && !autoDisabled.includes(projectId)) continue;
      if (autoDisabled.includes(projectId) || !activeProjects.has(projectId)) {
        throw new Error(`Minecraft kann nicht gestartet werden, weil Pflichtmod ${projectId} nicht aktiv ist.`);
      }
    }
  }

  function parseProjectModId(modId) {
    const value = String(modId || '').trim();
    return value.startsWith('project:') ? value.slice('project:'.length).trim() : '';
  }

  function parseFileModId(modId) {
    const value = String(modId || '').trim();
    return value.startsWith('file:') ? value.slice('file:'.length).trim() : '';
  }

  function sortMods(left, right) {
    const typeOrder = { mod: 0, resourcepack: 1, shader: 2 };
    const typeDiff = (typeOrder[left.itemType || 'mod'] ?? 9) - (typeOrder[right.itemType || 'mod'] ?? 9);
    if (typeDiff !== 0) {
      return typeDiff;
    }
    const xClientPriority = Number(isXClientModEntry(right)) - Number(isXClientModEntry(left));
    if (xClientPriority !== 0) {
      return xClientPriority;
    }
    if (left.enabled !== right.enabled) {
      return left.enabled ? -1 : 1;
    }
    if (left.managed !== right.managed) {
      return left.managed ? -1 : 1;
    }
    return String(left.name || '').localeCompare(String(right.name || ''), 'de', { sensitivity: 'base' });
  }

  function isXClientModEntry(entry = {}) {
    const projectId = normalizeId(entry.projectId || '');
    const slug = normalizeId(entry.slug || '');
    const modId = normalizeId(entry.modId || '');
    const fileName = normalizeId(entry.fileName || '');
    const name = normalizeId(entry.originalName || entry.name || entry.title || '');
    return [projectId, slug, modId].some(id => ['x-launcher-menu', 'x-client', 'x-client-performance'].includes(id))
      || /^(?:x-launcher-menu|x-client|x-client-performance)(?:[._-]|$)/u.test(fileName)
      || /^(?:x client(?: mod| performance)?|x-client(?: mod| performance)?)$/u.test(name);
  }

  function getIncompleteOperations() {
    if (!fsModule.existsSync(OPERATION_STATUS_DIR)) {
      return [];
    }
    const byContext = new Map();
    for (const fileName of fsModule.readdirSync(OPERATION_STATUS_DIR)) {
      if (!fileName.toLowerCase().endsWith('.json')) continue;
      const status = readOperationStatus(pathModule.join(OPERATION_STATUS_DIR, fileName));
      if (!status || status.Status === 'Finished' || !status.Context?.modsDir) continue;
      if (status.Operation === 'Clean') {
        writeOperationStatus({
          ...status,
          Status: 'Cancelled',
          Retryable: false,
          Error: status.Error || 'Clean wurde beim Beenden des Launchers abgebrochen.',
          UpdatedAt: new Date().toISOString()
        }, status.Context);
        continue;
      }
      if (status.Status !== 'Running' && status.Retryable !== true) continue;
      const key = getOperationKey(status.Context);
      const existing = byContext.get(key);
      if (!existing || String(status.UpdatedAt || '') > String(existing.UpdatedAt || '')) {
        byContext.set(key, status);
      }
    }
    return [...byContext.values()];
  }

  async function resumeIncompleteOperations(options = {}) {
    const results = [];
    for (const previousStatus of getIncompleteOperations()) {
      const originalOperation = previousStatus.OriginalOperation || previousStatus.PreviousOperation || previousStatus.Operation;
      if (options.versionChangesOnly && originalOperation !== 'VersionChange') continue;
      const resumeStatus = { ...previousStatus, Operation: originalOperation };
      const fallbackContext = getActiveModContext(previousStatus.VersionId || '');
      const modContext = {
        ...fallbackContext,
        ...(previousStatus.Context || {})
      };
      if (options.shouldResume && !options.shouldResume(resumeStatus, modContext)) {
        writeOperationStatus({ ...previousStatus, Status: 'Cancelled', Retryable: false,
          Error: 'The saved profile version no longer matches this operation.', UpdatedAt: new Date().toISOString() }, modContext);
        continue;
      }
      try {
        const result = await runOperation('Recovery', modContext, async (operationTracker) => {
          operationTracker.update({
            Stage: 'CheckingMods',
            CurrentMod: '',
            OriginalOperation: originalOperation || 'Sync',
            ResumedAt: new Date().toISOString(),
            Status: 'Running'
          });
          if (typeof options.beforeResume === 'function') {
            await options.beforeResume(resumeStatus, operationTracker, modContext);
          }
          if (previousStatus.Operation === 'ModInstallation' && previousStatus.ProjectId) {
            const state = readState(modContext);
            await ensureProjectInstalled(previousStatus.ProjectId, modContext.minecraftVersion, modContext, state, {
              forceRefresh: false,
              visited: new Set(),
              installationSource: 'manual',
              operationTracker
            });
            writeState(state, modContext);
          }
          const syncResult = await syncManagedModsForVersion(modContext.versionId, {
            modContext,
            refreshAll: false,
            refreshDisabledProjects: true,
            adaptToVersion: originalOperation === 'VersionChange',
            preserveMods: originalOperation === 'VersionChange',
            recovery: true,
            operationTracker
          });
          if (syncResult.blocked) {
            throw new Error(syncResult.blockedReason || 'Die Wiederherstellung konnte nicht abgeschlossen werden.');
          }
          if (typeof options.afterResume === 'function') {
            await options.afterResume(resumeStatus, operationTracker, modContext, syncResult);
          }
          return syncResult;
        }, {
          PreviousOperation: originalOperation || 'Sync',
          OriginalOperation: originalOperation || 'Sync',
          MigrationQueue: previousStatus.MigrationQueue,
          MigrationIndex: previousStatus.MigrationIndex,
          CurrentProjectId: previousStatus.CurrentProjectId,
          Recovery: true,
          Silent: true,
          TargetVersionId: String(previousStatus.TargetVersionId || previousStatus.VersionId || '').trim(),
          ProjectId: String(previousStatus.ProjectId || '').trim()
        });
        results.push({ success: true, previousStatus, result });
      } catch (error) {
        results.push({ success: false, previousStatus, error: error.message });
      }
    }
    return results;
  }

  function markActiveOperationsInterrupted(reason = 'Launcher beendet') {
    for (const { tracker } of activeOperations.values()) {
      const retryable = tracker?.status?.Operation !== 'Clean';
      tracker?.update({
        Status: retryable ? 'Interrupted' : 'Cancelled',
        Error: String(reason || 'Launcher beendet'),
        Retryable: retryable
      });
    }
  }

  async function repairModConflictsForLaunch(versionId, repairOptions = {}) {
    if (isMinecraftRunning()) throw new Error('Minecraft muss vor der Mod-Reparatur geschlossen sein.');
    const modContext = repairOptions.modContext || getActiveModContext(versionId);
    return runOperation('Play-Repair', modContext, async operationTracker => {
      const state = readState(modContext);
      const warnings = [];
      const reinstalledMods = await reinstallIncompatibleMods(modContext, modContext.minecraftVersion, state, warnings, { operationTracker });
      rememberObservedMods(modContext, state);
      writeState(state, modContext);
      return { reinstalledMods, warnings };
    });
  }

  return {
    runOperation,
    getOperationProfiles,
    getOperationConflict,
    isVersionChangeActive,
    getIncompleteOperations,
    resumeIncompleteOperations,
    markActiveOperationsInterrupted,
    syncManagedModsForVersion,
    chooseVersionChangeLoader,
    hasDeferredVersionChange,
    applyCachedVersionChange,
    downloadVersionChangeMods,
    repairModConflictsForLaunch,
    installModrinthMod,
    refreshInstalledMod,
    restoreHiddenModsFromVersionBackup,
    retryPendingStandardMods,
    retryPendingHiddenMods,
    cleanupDuplicateMods,
    cleanupNumberedAndDuplicateMods,
    quarantineCorruptedModsForLaunch,
    hasVerifiedLaunchPreflight,
    getInstalledManagedModProjectIds,
    getInstalledMods,
    checkAutoDisabledManagedModAvailability,
    getManagedModUpdateStatus,
    installCompatibleModVersion,
    setInstalledModEnabled,
    setInstalledModAlias,
    removeInstalledMod,
    importDroppedMods,
    formatManagedModsWarning,
    formatManagedModsLaunchMessage,
    assertLaunchRequiredModsSynced,
    invalidateInstalledModsCache
  };
}

function createMissingVersionError(message) {
  const error = new Error(message);
  error.code = 'NO_COMPATIBLE_MODRINTH_VERSION';
  return error;
}

function createIncompatibleModError(message) {
  const error = new Error(message);
  error.code = 'INCOMPATIBLE_MOD';
  return error;
}

module.exports = createModsEngine;
