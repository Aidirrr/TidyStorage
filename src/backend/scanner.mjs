import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

import { APP_ROOT } from './config.mjs';
import {
  expandHome,
  normalizePath,
  isPathInside,
  isProtectedPath,
  validateBrowsePath,
} from './safety.mjs';
import { inferCategory } from './bundler.mjs';

const execFile = promisify(execFileCb);

const IMAGE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif',
  '.bmp', '.tiff', '.tif', '.svg', '.avif', '.ico',
]);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']);
const PDF_EXTS = new Set(['.pdf']);
const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.tgz', '.rar', '.7z', '.dmg', '.pkg', '.iso']);
const DOCUMENT_EXTS = new Set([
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.pages', '.numbers', '.key', '.txt', '.md', '.rtf', '.csv',
]);
const CODE_EXTS = new Set([
  '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.json', '.html', '.css',
  '.sh', '.yml', '.yaml', '.go', '.rs', '.swift', '.c', '.cpp', '.java',
]);
const TEXT_PREVIEW_EXTS = new Set(['.txt', '.md', '.json', '.csv', '.log']);

const SCREENSHOT_PATTERNS = [
  /^screen\s?shot\b/i,
  /^screenshot[\s_-]/i,
  /^screen\s?recording\b/i,
  /^cleanshot\b/i,
  /^shottr\b/i,
  /^capture[\s_-]\d/i,
];

const SIZE_CACHE_TTL_MS = 60_000;
const SIZE_CACHE_MAX_ENTRIES = 2500;
const folderSizeCache = new Map();

/**
 * Clear the in-memory recursive folder size cache.
 */
export function clearSizeCache() {
  folderSizeCache.clear();
}

function getCachedFolderSize(resolvedPath, mtimeMs) {
  const key = `${resolvedPath}:${mtimeMs}`;
  const entry = folderSizeCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > SIZE_CACHE_TTL_MS) {
    folderSizeCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedFolderSize(resolvedPath, mtimeMs, data) {
  const key = `${resolvedPath}:${mtimeMs}`;
  if (folderSizeCache.size >= SIZE_CACHE_MAX_ENTRIES && !folderSizeCache.has(key)) {
    const oldestKey = folderSizeCache.keys().next().value;
    if (oldestKey !== undefined) folderSizeCache.delete(oldestKey);
  }
  folderSizeCache.set(key, {
    bytes: data.bytes,
    itemCount: data.itemCount,
    truncated: Boolean(data.truncated),
    cachedAt: Date.now(),
  });
}

function resolveValidatedBrowsePath(inputPath) {
  const result = validateBrowsePath(inputPath);
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    if (result.ok === false || result.valid === false) {
      const err = new Error(result.reason || result.error || 'Invalid browse path');
      err.statusCode = 400;
      throw err;
    }
    return result.path || result.resolvedPath || normalizePath(inputPath);
  }
  return normalizePath(inputPath);
}

function isDatalessStat(stat) {
  return (
    process.platform === 'darwin' &&
    Boolean(stat) &&
    typeof stat.isFile === 'function' &&
    stat.isFile() &&
    stat.size > 0 &&
    stat.blocks === 0
  );
}

function getProtectionInfo(fullPath, ctx) {
  const res = isProtectedPath(fullPath, ctx);
  if (typeof res === 'boolean') {
    return { protected: res, protectedReason: res ? 'Protected system or workspace path' : null };
  }
  if (res && typeof res === 'object') {
    const isProt = Boolean(res.protected ?? res.isProtected ?? false);
    return {
      protected: isProt,
      protectedReason: isProt ? (res.reason || 'Protected path') : null,
    };
  }
  return { protected: false, protectedReason: null };
}

function safeInferCategory(fullPath, kind) {
  try {
    if (typeof inferCategory === 'function') {
      const cat = inferCategory(fullPath, kind === 'screenshot' ? 'Screenshots' : undefined);
      if (typeof cat === 'string' && cat) return cat;
    }
  } catch {
    // Fallback below
  }
  if (kind === 'screenshot') return 'Screenshots';
  return 'Other';
}

/**
 * Detect macOS default screenshot capture directory via `defaults read com.apple.screencapture location`.
 * Falls back to ~/Desktop if unset, invalid, or inaccessible.
 */
export async function detectMacScreenshotLocation() {
  const fallback = path.join(os.homedir(), 'Desktop');
  if (process.platform !== 'darwin') return fallback;
  try {
    const { stdout } = await execFile(
      'defaults',
      ['read', 'com.apple.screencapture', 'location'],
      { timeout: 1500, windowsHide: true },
    );
    const raw = (stdout || '').trim();
    if (!raw) return fallback;
    const expanded = normalizePath(expandHome(raw));
    const stat = await fs.stat(expanded);
    if (stat.isDirectory()) return expanded;
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Check whether a filename matches macOS or common third-party screenshot / screen-recording naming conventions.
 */
export function isScreenshotFilename(name) {
  if (typeof name !== 'string' || !name) return false;
  return SCREENSHOT_PATTERNS.some((re) => re.test(name.trim()));
}

/**
 * Classify a file or directory into a UI kind.
 */
export function classifyKind(name, isDirectory, extension = '', parentPath = '') {
  if (isDirectory) return 'folder';
  const ext = (extension || path.extname(name || '') || '').toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  const isVideo = VIDEO_EXTS.has(ext);

  if (isImage || isVideo) {
    const inScreenshotsDir =
      typeof parentPath === 'string' &&
      parentPath.length > 0 &&
      path.basename(parentPath).toLowerCase() === 'screenshots';
    if (isScreenshotFilename(name) || inScreenshotsDir) {
      return 'screenshot';
    }
  }

  if (isImage) return 'image';
  if (isVideo) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (DOCUMENT_EXTS.has(ext)) return 'document';
  if (CODE_EXTS.has(ext)) return 'code';
  return 'other';
}

/**
 * Determine whether a file can be previewed inline via `/api/preview`.
 */
export function isPreviewable(kind, extension = '') {
  if (kind === 'screenshot' || kind === 'image' || kind === 'video' || kind === 'pdf') {
    return true;
  }
  const ext = (extension || '').toLowerCase();
  return TEXT_PREVIEW_EXTS.has(ext);
}

async function inspectRootDirectory(dirPath) {
  try {
    const entries = await fs.readdir(dirPath);
    const visibleCount = entries.reduce((acc, n) => acc + (n.startsWith('.') ? 0 : 1), 0);
    return { exists: true, accessible: true, itemCount: visibleCount };
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      return { exists: true, accessible: false, itemCount: 0, error: err.code };
    }
    return { exists: false, accessible: false, itemCount: 0 };
  }
}

async function getScreenshotCandidateFolders(bundleDir) {
  const home = os.homedir();
  const detected = await detectMacScreenshotLocation();
  const candidates = [
    detected,
    path.join(home, 'Desktop'),
    path.join(home, 'Desktop', 'Screenshots'),
    path.join(home, 'Pictures', 'Screenshots'),
    path.join(home, 'Downloads'),
    path.join(home, 'Documents', 'Screenshots'),
  ];

  const normalizedBundle = bundleDir ? normalizePath(bundleDir) : null;
  const seen = new Set();
  const existing = [];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const norm = normalizePath(candidate);
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (normalizedBundle && (norm === normalizedBundle || isPathInside(norm, normalizedBundle))) {
      continue;
    }
    try {
      const stat = await fs.stat(norm);
      if (stat.isDirectory()) {
        existing.push(norm);
      }
    } catch {
      // Skip non-existent or inaccessible candidate
    }
  }

  return existing;
}

async function quickCountScreenshots(bundleDir) {
  const locations = await getScreenshotCandidateFolders(bundleDir);
  const seenPaths = new Set();
  const normalizedBundle = bundleDir ? normalizePath(bundleDir) : null;

  await Promise.all(
    locations.map(async (loc) => {
      const isDedicatedFolder = path.basename(loc).toLowerCase() === 'screenshots';
      let entries;
      try {
        entries = await fs.readdir(loc, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) continue;
        const fullPath = normalizePath(path.join(loc, entry.name));
        if (normalizedBundle && (fullPath === normalizedBundle || isPathInside(fullPath, normalizedBundle))) {
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) continue;
        if (!isDedicatedFolder && !isScreenshotFilename(entry.name)) continue;
        seenPaths.add(fullPath);
      }
    }),
  );

  return seenPaths.size;
}

/**
 * Return built-in quick navigation roots (including virtual Screenshots view) and user custom roots.
 */
export async function getQuickRoots(config = {}) {
  const home = normalizePath(os.homedir());
  const bundleDir = config?.bundleDir ? normalizePath(config.bundleDir) : null;

  const [screenshotLocation, screenshotCount] = await Promise.all([
    detectMacScreenshotLocation(),
    quickCountScreenshots(bundleDir),
  ]);

  const builtinSpecs = [
    { id: 'desktop', name: 'Desktop', path: path.join(home, 'Desktop'), icon: 'monitor' },
    { id: 'downloads', name: 'Downloads', path: path.join(home, 'Downloads'), icon: 'download' },
    { id: 'documents', name: 'Documents', path: path.join(home, 'Documents'), icon: 'file-text' },
    { id: 'pictures', name: 'Pictures', path: path.join(home, 'Pictures'), icon: 'image' },
    { id: 'movies', name: 'Movies', path: path.join(home, 'Movies'), icon: 'film' },
    { id: 'home', name: 'Home', path: home, icon: 'home' },
  ];

  const builtinRoots = await Promise.all(
    builtinSpecs.map(async (spec) => {
      const info = await inspectRootDirectory(spec.path);
      return {
        id: spec.id,
        name: spec.name,
        label: spec.name,
        path: spec.path,
        kind: 'system',
        icon: spec.icon,
        ...info,
      };
    }),
  );

  const screenshotsRoot = {
    id: 'screenshots',
    name: 'Screenshots',
    label: 'Screenshots',
    path: '__screenshots__',
    kind: 'virtual',
    icon: 'camera',
    exists: true,
    accessible: true,
    itemCount: screenshotCount,
    screenshotLocation,
    description: 'All screenshots & recordings across Desktop, Screenshots & Downloads',
  };

  const rawCustom = Array.isArray(config?.customRoots) ? config.customRoots : [];
  const customRoots = await Promise.all(
    rawCustom.map(async (p) => {
      const normalized = normalizePath(expandHome(p));
      const info = await inspectRootDirectory(normalized);
      const displayName = path.basename(normalized) || normalized;
      return {
        id: `custom:${normalized}`,
        name: displayName,
        label: displayName,
        path: normalized,
        kind: 'custom',
        icon: 'folder',
        ...info,
      };
    }),
  );

  return {
    roots: [screenshotsRoot, ...builtinRoots, ...customRoots],
    customRoots,
    screenshotLocation,
  };
}

function buildBreadcrumbs(resolvedPath) {
  const home = normalizePath(os.homedir());
  const crumbs = [];

  if (resolvedPath === home || isPathInside(resolvedPath, home)) {
    crumbs.push({ name: 'Home', label: 'Home', path: home });
    const rel = path.relative(home, resolvedPath);
    if (rel) {
      const parts = rel.split(path.sep).filter(Boolean);
      let current = home;
      for (const part of parts) {
        current = path.join(current, part);
        crumbs.push({ name: part, label: part, path: current });
      }
    }
  } else {
    crumbs.push({ name: '/', label: '/', path: '/' });
    const parts = resolvedPath.split(path.sep).filter(Boolean);
    let current = '/';
    for (const part of parts) {
      current = path.join(current, part);
      crumbs.push({ name: part, label: part, path: current });
    }
  }

  return crumbs;
}

function compareNames(a, b) {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

function sortItems(items, sort = 'size', order = 'desc') {
  const dir = order === 'asc' ? 1 : -1;
  items.sort((a, b) => {
    if (sort === 'size') {
      const aKnown = typeof a.sizeBytes === 'number';
      const bKnown = typeof b.sizeBytes === 'number';
      if (aKnown && !bKnown) return -1;
      if (!aKnown && bKnown) return 1;
      if (!aKnown && !bKnown) {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return compareNames(a, b);
      }
      if (a.sizeBytes !== b.sizeBytes) {
        return (a.sizeBytes - b.sizeBytes) * dir;
      }
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return compareNames(a, b);
    }

    if (sort === 'mtime') {
      if (a.mtimeMs !== b.mtimeMs) {
        return (a.mtimeMs - b.mtimeMs) * dir;
      }
      return compareNames(a, b);
    }

    if (sort === 'name') {
      return compareNames(a, b) * dir;
    }

    if (sort === 'kind') {
      if (a.kind !== b.kind) {
        return a.kind.localeCompare(b.kind) * dir;
      }
      const aSize = a.sizeBytes ?? -1;
      const bSize = b.sizeBytes ?? -1;
      if (aSize !== bSize) return bSize - aSize;
      return compareNames(a, b);
    }

    return compareNames(a, b);
  });
  return items;
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const count = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

/**
 * Fast, non-blocking directory listing with metadata, cached folder sizes, filtering, and sorting.
 */
export async function listDirectory(
  dirPath,
  {
    bundleDir,
    appRoot = APP_ROOT,
    showHidden = false,
    sort = 'size',
    order = 'desc',
    search = '',
    kind = 'all',
    hideKept = false,
    minBytes = 0,
    keptPaths = [],
  } = {},
) {
  const resolvedPath = resolveValidatedBrowsePath(dirPath);

  let dirStat;
  try {
    dirStat = await fs.stat(resolvedPath);
  } catch (err) {
    const error = new Error(
      err.code === 'ENOENT'
        ? `Directory does not exist: ${resolvedPath}`
        : `Cannot access directory: ${err.message}`,
    );
    error.statusCode = err.code === 'ENOENT' ? 404 : err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 400;
    throw error;
  }

  if (!dirStat.isDirectory()) {
    const error = new Error(`Path is not a directory: ${resolvedPath}`);
    error.statusCode = 400;
    throw error;
  }

  let dirents;
  try {
    dirents = await fs.readdir(resolvedPath, { withFileTypes: true });
  } catch (err) {
    const error = new Error(`Cannot read directory: ${err.message}`);
    error.statusCode = err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 500;
    throw error;
  }

  const normalizedBundleDir = bundleDir ? normalizePath(bundleDir) : null;
  const keptSet = new Set((keptPaths || []).map((p) => normalizePath(p)));
  const searchLower = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const minBytesNum = Number(minBytes) > 0 ? Number(minBytes) : 0;

  const filteredDirents = showHidden
    ? dirents
    : dirents.filter((d) => !d.name.startsWith('.'));

  const rawItems = await mapWithConcurrency(filteredDirents, 32, async (dirent) => {
    const name = dirent.name;
    const fullPath = path.join(resolvedPath, name);
    let stat;
    try {
      stat = await fs.lstat(fullPath);
    } catch {
      return null;
    }

    const isSymlink = stat.isSymbolicLink();
    const isDirectory = !isSymlink && stat.isDirectory();
    const isCloudOnly = !isDirectory && !isSymlink && isDatalessStat(stat);
    const isHidden = name.startsWith('.');
    const extension = isDirectory ? '' : path.extname(name).toLowerCase();
    const itemKind = classifyKind(name, isDirectory, extension, resolvedPath);
    const previewable = !isDirectory && isPreviewable(itemKind, extension);

    let sizeBytes = null;
    let sizeReady = false;
    let sizeTruncated = false;
    let childCount = null;

    if (!isDirectory) {
      sizeBytes = stat.size;
      sizeReady = true;
    } else {
      const cached = getCachedFolderSize(fullPath, stat.mtimeMs);
      if (cached) {
        sizeBytes = cached.bytes;
        sizeReady = true;
        sizeTruncated = cached.truncated;
        childCount = cached.itemCount;
      }
    }

    const normFull = normalizePath(fullPath);
    const isBundleFolder = Boolean(normalizedBundleDir && normFull === normalizedBundleDir);
    const prot = getProtectionInfo(normFull, { bundleDir: normalizedBundleDir, appRoot });
    const isKept = keptSet.has(normFull);
    const category = safeInferCategory(normFull, itemKind);

    return {
      path: normFull,
      name,
      parentPath: resolvedPath,
      extension,
      isDirectory,
      isSymlink,
      isCloudOnly,
      isHidden,
      isScreenshot: itemKind === 'screenshot',
      kind: itemKind,
      category,
      previewable,
      sizeBytes,
      sizeReady,
      sizeKnown: sizeReady,
      sizeTruncated,
      childCount,
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs,
      isBundleFolder,
      protected: prot.protected,
      protectedReason: prot.protectedReason,
      isKept,
    };
  });

  const validItems = rawItems.filter(Boolean);
  let keptCount = 0;
  for (const item of validItems) {
    if (item.isKept) keptCount++;
  }

  const items = validItems.filter((item) => {
    if (hideKept && item.isKept) return false;
    if (searchLower && !item.name.toLowerCase().includes(searchLower)) return false;
    if (kind && kind !== 'all' && item.kind !== kind) return false;
    if (minBytesNum > 0) {
      if (item.sizeBytes === null || item.sizeBytes < minBytesNum) return false;
    }
    return true;
  });

  sortItems(items, sort, order);

  let folderCount = 0;
  let fileCount = 0;
  let knownBytes = 0;
  for (const item of items) {
    if (item.isDirectory) folderCount++;
    else fileCount++;
    if (typeof item.sizeBytes === 'number') knownBytes += item.sizeBytes;
  }

  const parentPath = resolvedPath === path.parse(resolvedPath).root ? null : path.dirname(resolvedPath);

  return {
    path: resolvedPath,
    name: path.basename(resolvedPath) || resolvedPath,
    parentPath,
    breadcrumbs: buildBreadcrumbs(resolvedPath),
    items,
    stats: {
      totalCount: items.length,
      folderCount,
      fileCount,
      knownBytes,
      keptCount,
    },
  };
}

/**
 * Scan macOS screenshot locations and common folders for screenshots & screen recordings.
 */
export async function scanScreenshots({
  bundleDir,
  appRoot = APP_ROOT,
  sort = 'mtime',
  order = 'desc',
  search = '',
  hideKept = false,
  keptPaths = [],
} = {}) {
  const locations = await getScreenshotCandidateFolders(bundleDir);
  const normalizedBundleDir = bundleDir ? normalizePath(bundleDir) : null;
  const keptSet = new Set((keptPaths || []).map((p) => normalizePath(p)));
  const searchLower = typeof search === 'string' ? search.trim().toLowerCase() : '';

  const seenPaths = new Set();
  const candidateEntries = [];

  for (const loc of locations) {
    const isDedicatedFolder = path.basename(loc).toLowerCase() === 'screenshots';
    let entries;
    try {
      entries = await fs.readdir(loc, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) continue;

      const fullPath = normalizePath(path.join(loc, entry.name));
      if (seenPaths.has(fullPath)) continue;
      if (
        normalizedBundleDir &&
        (fullPath === normalizedBundleDir || isPathInside(fullPath, normalizedBundleDir))
      ) {
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) continue;
      if (!isDedicatedFolder && !isScreenshotFilename(entry.name)) continue;

      seenPaths.add(fullPath);
      candidateEntries.push({
        fullPath,
        name: entry.name,
        parentPath: loc,
        extension: ext,
      });
    }
  }

  const rawItems = await mapWithConcurrency(candidateEntries, 32, async (entry) => {
    let stat;
    try {
      stat = await fs.lstat(entry.fullPath);
    } catch {
      return null;
    }
    if (stat.isDirectory()) return null;

    const prot = getProtectionInfo(entry.fullPath, { bundleDir: normalizedBundleDir, appRoot });
    const isKept = keptSet.has(entry.fullPath);
    const category = safeInferCategory(entry.fullPath, 'screenshot');

    return {
      path: entry.fullPath,
      name: entry.name,
      parentPath: entry.parentPath,
      sourceLocation: entry.parentPath,
      sourceLabel: path.basename(entry.parentPath) || entry.parentPath,
      extension: entry.extension,
      isDirectory: false,
      isSymlink: stat.isSymbolicLink(),
      isCloudOnly: !stat.isSymbolicLink() && isDatalessStat(stat),
      isHidden: false,
      isScreenshot: true,
      kind: 'screenshot',
      category,
      previewable: true,
      sizeBytes: stat.size,
      sizeReady: true,
      sizeKnown: true,
      sizeTruncated: false,
      childCount: null,
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs,
      isBundleFolder: false,
      protected: prot.protected,
      protectedReason: prot.protectedReason,
      isKept,
    };
  });

  const validItems = rawItems.filter(Boolean);
  let keptCount = 0;
  for (const item of validItems) {
    if (item.isKept) keptCount++;
  }

  const items = validItems.filter((item) => {
    if (hideKept && item.isKept) return false;
    if (searchLower && !item.name.toLowerCase().includes(searchLower)) return false;
    return true;
  });

  sortItems(items, sort, order);

  let knownBytes = 0;
  for (const item of items) {
    if (typeof item.sizeBytes === 'number') knownBytes += item.sizeBytes;
  }

  return {
    locations,
    items,
    stats: {
      totalCount: items.length,
      knownBytes,
      keptCount,
    },
  };
}

async function computeSingleFolderSize(targetPath, maxEntries) {
  let resolvedPath;
  try {
    resolvedPath = resolveValidatedBrowsePath(targetPath);
  } catch {
    return null;
  }

  let rootStat;
  try {
    rootStat = await fs.lstat(resolvedPath);
  } catch {
    return null;
  }

  if (!rootStat.isDirectory()) {
    return {
      resolvedPath,
      result: { bytes: rootStat.size, itemCount: 1, truncated: false },
    };
  }

  const cached = getCachedFolderSize(resolvedPath, rootStat.mtimeMs);
  if (cached) {
    return {
      resolvedPath,
      result: {
        bytes: cached.bytes,
        itemCount: cached.itemCount,
        truncated: cached.truncated,
      },
    };
  }

  let bytes = 0;
  let itemCount = 0;
  let visited = 0;
  let truncated = false;
  const stack = [resolvedPath];

  while (stack.length > 0) {
    if (visited >= maxEntries) {
      truncated = true;
      break;
    }

    const currentDir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (visited >= maxEntries) {
        truncated = true;
        break;
      }
      visited++;

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const st = await fs.lstat(fullPath);
          bytes += st.size;
          itemCount++;
        } catch {
          // ignore unreadable symlink
        }
        continue;
      }

      if (entry.isDirectory()) {
        itemCount++;
        stack.push(fullPath);
      } else {
        try {
          const st = await fs.lstat(fullPath);
          bytes += st.size;
          itemCount++;
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  const result = { bytes, itemCount, truncated };
  setCachedFolderSize(resolvedPath, rootStat.mtimeMs, result);
  return { resolvedPath, result };
}

/**
 * Compute recursive folder sizes for up to 40 paths per batch with small concurrency and TTL caching.
 */
export async function computeFolderSizes(paths, { maxEntries = 8000 } = {}) {
  if (!Array.isArray(paths) || paths.length === 0) {
    return { sizes: {} };
  }

  const uniquePaths = [];
  const seen = new Set();
  for (const p of paths) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const norm = normalizePath(p);
    if (seen.has(norm)) continue;
    seen.add(norm);
    uniquePaths.push(norm);
    if (uniquePaths.length >= 40) break;
  }

  const computed = await mapWithConcurrency(uniquePaths, 4, async (p) =>
    computeSingleFolderSize(p, maxEntries),
  );

  const sizes = {};
  for (const entry of computed) {
    if (entry && entry.resolvedPath) {
      sizes[entry.resolvedPath] = entry.result;
    }
  }

  return { sizes };
}

/**
 * Peek inside a directory so the user can inspect sample contents before bundling it.
 */
export async function peekFolder(dirPath, { limit = 25, showHidden = false } = {}) {
  const resolvedPath = resolveValidatedBrowsePath(dirPath);

  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch (err) {
    const error = new Error(
      err.code === 'ENOENT' ? `Directory does not exist: ${resolvedPath}` : `Cannot access directory: ${err.message}`,
    );
    error.statusCode = err.code === 'ENOENT' ? 404 : err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 400;
    throw error;
  }

  if (!stat.isDirectory()) {
    const error = new Error(`Path is not a directory: ${resolvedPath}`);
    error.statusCode = 400;
    throw error;
  }

  let entries;
  try {
    entries = await fs.readdir(resolvedPath, { withFileTypes: true });
  } catch (err) {
    const error = new Error(`Cannot read directory: ${err.message}`);
    error.statusCode = err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 500;
    throw error;
  }

  const visibleEntries = showHidden ? entries : entries.filter((e) => !e.name.startsWith('.'));
  const totalEntries = visibleEntries.length;
  const maxStatCount = Math.min(visibleEntries.length, 400);
  const toInspect = visibleEntries.slice(0, maxStatCount);

  const inspected = await mapWithConcurrency(toInspect, 32, async (entry) => {
    const fullPath = path.join(resolvedPath, entry.name);
    let st;
    try {
      st = await fs.lstat(fullPath);
    } catch {
      return null;
    }
    const isSymlink = st.isSymbolicLink();
    const isDirectory = !isSymlink && st.isDirectory();
    const extension = isDirectory ? '' : path.extname(entry.name).toLowerCase();
    const kind = classifyKind(entry.name, isDirectory, extension, resolvedPath);

    let sizeBytes = isDirectory ? null : st.size;
    if (isDirectory) {
      const cached = getCachedFolderSize(fullPath, st.mtimeMs);
      if (cached) sizeBytes = cached.bytes;
    }

    return {
      path: normalizePath(fullPath),
      name: entry.name,
      extension,
      isDirectory,
      isCloudOnly: !isDirectory && !isSymlink && isDatalessStat(st),
      kind,
      previewable: !isDirectory && isPreviewable(kind, extension),
      sizeBytes,
      mtimeMs: st.mtimeMs,
    };
  });

  const validSample = inspected.filter(Boolean);
  validSample.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    const aSize = a.sizeBytes ?? -1;
    const bSize = b.sizeBytes ?? -1;
    if (aSize !== bSize) return bSize - aSize;
    return compareNames(a, b);
  });

  const clampedLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const sample = validSample.slice(0, clampedLimit);

  return {
    path: resolvedPath,
    name: path.basename(resolvedPath) || resolvedPath,
    totalEntries,
    totalChildren: totalEntries,
    sample,
    entries: sample,
  };
}
