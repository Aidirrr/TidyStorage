import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT, DEFAULT_BUNDLE_DIR } from './config.mjs';
import { isPathInside, normalizePath, validateBundleDir, validateBundleTarget } from './safety.mjs';

export const MANIFEST_FILENAME = '.tidystage-manifest.json';
const README_FILENAME = 'README_BEFORE_DELETING.txt';

const VALID_CATEGORIES = new Set([
  'Screenshots',
  'Desktop',
  'Downloads',
  'Documents',
  'Pictures',
  'Movies',
  'Other',
]);

const SCREENSHOT_NAME_PATTERNS = [
  /^screen\s?shot/i,
  /^screenshot/i,
  /^screen\s?recording/i,
  /^cleanshot/i,
  /^bildschirmfoto/i,
  /^capture/i,
];

const HOME_CATEGORY_FOLDERS = ['Desktop', 'Downloads', 'Documents', 'Pictures', 'Movies'];

const README_CONTENT = `REVIEW BEFORE DELETING
======================

These files and folders were safely moved here for review before deletion.
Nothing has been permanently deleted by the app.

- To put any item (or all items) back in its original location, open the
  Folder Review Bundler app and click Restore.
- Only delete items from this folder manually (for example, in Finder) once
  you have reviewed them and are 100% certain you no longer need them.
- Please do not edit or remove the hidden "${MANIFEST_FILENAME}" file while
  you still want 1-click restore support.
`;

const bundleLocks = new Map();

function withBundleLock(bundleDir, task) {
  const lockKey = normalizePath(bundleDir);
  const previous = bundleLocks.get(lockKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.then(
    () => {},
    () => {}
  );
  settled.then(() => {
    if (bundleLocks.get(lockKey) === settled) {
      bundleLocks.delete(lockKey);
    }
  });
  bundleLocks.set(lockKey, settled);
  return next;
}

async function pathExists(targetPath) {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  try {
    await fs.writeFile(tmpPath, payload, 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function writeManifest(bundleDir, manifest) {
  const resolvedBundleDir = normalizePath(bundleDir);
  const manifestPath = path.join(resolvedBundleDir, MANIFEST_FILENAME);
  const nextManifest = {
    version: 1,
    bundleDir: resolvedBundleDir,
    updatedAt: new Date().toISOString(),
    items: Array.isArray(manifest.items) ? manifest.items : [],
  };
  await writeJsonAtomic(manifestPath, nextManifest);
  return nextManifest;
}

async function ensureBundleReadme(bundleDir) {
  const readmePath = path.join(bundleDir, README_FILENAME);
  try {
    await fs.writeFile(readmePath, README_CONTENT, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if (!err || err.code !== 'EEXIST') {
      throw err;
    }
  }
}

function splitName(fileName, isDirectory) {
  if (isDirectory) {
    return { stem: fileName, ext: '' };
  }
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  return { stem, ext };
}

async function resolveUniqueBundleDest(destDir, originalName, isDirectory) {
  const initial = path.join(destDir, originalName);
  if (!(await pathExists(initial))) {
    return initial;
  }

  const { stem, ext } = splitName(originalName, isDirectory);
  let counter = 2;
  while (true) {
    const candidate = path.join(destDir, `${stem} (${counter})${ext}`);
    if (!(await pathExists(candidate))) {
      return candidate;
    }
    counter += 1;
  }
}

async function resolveUniqueRestoreDest(originalPath, isDirectory) {
  if (!(await pathExists(originalPath))) {
    return originalPath;
  }

  const dir = path.dirname(originalPath);
  const baseName = path.basename(originalPath);
  const { stem, ext } = splitName(baseName, isDirectory);

  const firstCandidate = path.join(dir, `${stem} (restored)${ext}`);
  if (!(await pathExists(firstCandidate))) {
    return firstCandidate;
  }

  let counter = 2;
  while (true) {
    const candidate = path.join(dir, `${stem} (restored ${counter})${ext}`);
    if (!(await pathExists(candidate))) {
      return candidate;
    }
    counter += 1;
  }
}

async function safeMove(srcPath, destPath) {
  if (await pathExists(destPath)) {
    throw new Error(`Refusing to overwrite existing destination: ${destPath}`);
  }

  try {
    await fs.rename(srcPath, destPath);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') {
      throw err;
    }

    // Cross-device move fallback: copy safely without overwrite, verify destination, then remove source.
    await fs.cp(srcPath, destPath, {
      recursive: true,
      preserveTimestamps: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true,
    });
    await fs.lstat(destPath);
    await fs.rm(srcPath, { recursive: true, force: false });
  }
}

export function inferCategory(originalPath, categoryHint) {
  const hintString =
    typeof categoryHint === 'string'
      ? categoryHint
      : categoryHint && typeof categoryHint === 'object'
        ? categoryHint.isScreenshot
          ? 'Screenshots'
          : categoryHint.categoryHint
        : null;

  if (typeof hintString === 'string' && VALID_CATEGORIES.has(hintString)) {
    return hintString;
  }

  const resolved = normalizePath(originalPath);
  const baseName = path.basename(resolved);
  const parentDir = path.dirname(resolved);

  if (
    SCREENSHOT_NAME_PATTERNS.some((pattern) => pattern.test(baseName)) ||
    /screenshots/i.test(parentDir)
  ) {
    return 'Screenshots';
  }

  const homeDir = path.resolve(os.homedir());
  for (const folder of HOME_CATEGORY_FOLDERS) {
    if (isPathInside(resolved, path.join(homeDir, folder))) {
      return folder;
    }
  }

  return 'Other';
}

export async function getPathStatsFast(targetPath, { maxEntries = 5000 } = {}) {
  const rootStat = await fs.lstat(targetPath);
  if (!rootStat.isDirectory()) {
    return {
      bytes: rootStat.size,
      itemCount: 1,
      truncated: false,
    };
  }

  let bytes = 0;
  let itemCount = 0;
  let truncated = false;
  const stack = [targetPath];

  while (stack.length > 0 && !truncated) {
    const currentDir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of entries) {
      if (itemCount >= maxEntries) {
        truncated = true;
        break;
      }

      const entryPath = path.join(currentDir, dirent.name);
      itemCount += 1;

      if (dirent.isSymbolicLink()) {
        try {
          const linkStat = await fs.lstat(entryPath);
          bytes += linkStat.size;
        } catch {
          // Ignore unreadable or vanished entries
        }
        continue;
      }

      if (dirent.isDirectory()) {
        stack.push(entryPath);
        continue;
      }

      try {
        const entryStat = await fs.lstat(entryPath);
        bytes += entryStat.size;
      } catch {
        // Ignore unreadable or vanished entries
      }
    }
  }

  return { bytes, itemCount, truncated };
}

export const getDirectorySizeFast = getPathStatsFast;

export async function readManifest(bundleDir = DEFAULT_BUNDLE_DIR) {
  const resolvedBundleDir = normalizePath(bundleDir);
  const manifestPath = path.join(resolvedBundleDir, MANIFEST_FILENAME);

  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid manifest format');
    }
    return {
      version: 1,
      bundleDir: resolvedBundleDir,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      items: Array.isArray(parsed.items) ? parsed.items : [],
    };
  } catch {
    return {
      version: 1,
      bundleDir: resolvedBundleDir,
      updatedAt: null,
      items: [],
    };
  }
}

export async function getBundleState(bundleDir = DEFAULT_BUNDLE_DIR) {
  const resolvedBundleDir = normalizePath(bundleDir);
  const exists = await pathExists(resolvedBundleDir);
  const manifest = await readManifest(resolvedBundleDir);

  const enriched = await Promise.all(
    manifest.items.map(async (entry, index) => {
      const existsInBundle =
        typeof entry?.bundledPath === 'string' && entry.bundledPath.length > 0
          ? await pathExists(entry.bundledPath)
          : false;
      return {
        entry: {
          ...entry,
          existsInBundle,
        },
        index,
      };
    })
  );

  enriched.sort((a, b) => {
    const timeA = Date.parse(a.entry.bundledAt || '') || 0;
    const timeB = Date.parse(b.entry.bundledAt || '') || 0;
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    return b.index - a.index;
  });

  const items = enriched.map((row) => row.entry);
  let totalBytes = 0;
  let activeCount = 0;
  let externalDeletedCount = 0;
  const categories = {};

  for (const item of items) {
    if (item.existsInBundle) {
      activeCount += 1;
      totalBytes +=
        typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) ? item.sizeBytes : 0;
      const cat = item.category || 'Other';
      categories[cat] = (categories[cat] || 0) + 1;
    } else {
      externalDeletedCount += 1;
    }
  }

  return {
    bundleDir: resolvedBundleDir,
    exists,
    totalBytes,
    totalCount: items.length,
    activeCount,
    externalDeletedCount,
    categories,
    items,
  };
}

export async function bundleItems(
  paths,
  { bundleDir = DEFAULT_BUNDLE_DIR, appRoot = APP_ROOT, categoryHint } = {}
) {
  if (!Array.isArray(paths)) {
    throw new TypeError('paths must be an array of filesystem paths.');
  }

  const dirCheck = validateBundleDir(bundleDir, { appRoot });
  if (!dirCheck.ok) {
    throw new Error(dirCheck.reason || 'Invalid bundle directory.');
  }
  const resolvedBundleDir = dirCheck.resolvedPath;

  return withBundleLock(resolvedBundleDir, async () => {
    const manifest = await readManifest(resolvedBundleDir);
    const bundled = [];
    const errors = [];

    for (const rawPath of paths) {
      const check = validateBundleTarget(rawPath, { bundleDir: resolvedBundleDir, appRoot });
      if (!check.ok) {
        errors.push({
          path: rawPath,
          error: check.reason || 'Path is not allowed to be bundled.',
        });
        continue;
      }

      const resolvedPath = check.resolvedPath;

      let stat;
      try {
        stat = await fs.lstat(resolvedPath);
      } catch (err) {
        errors.push({
          path: resolvedPath,
          error:
            err && err.code === 'ENOENT'
              ? 'Path does not exist.'
              : err?.message || 'Unable to access path.',
        });
        continue;
      }

      try {
        const isDirectory = stat.isDirectory();
        const stats = await getPathStatsFast(resolvedPath);
        const category = inferCategory(resolvedPath, categoryHint);
        const categoryDir = path.join(resolvedBundleDir, category);

        await fs.mkdir(categoryDir, { recursive: true });
        await ensureBundleReadme(resolvedBundleDir);

        const name = path.basename(resolvedPath);
        const destPath = await resolveUniqueBundleDest(categoryDir, name, isDirectory);

        await safeMove(resolvedPath, destPath);

        const entry = {
          id: crypto.randomUUID(),
          name,
          originalPath: resolvedPath,
          bundledPath: destPath,
          category,
          isDirectory,
          sizeBytes: stats.bytes,
          itemCount: stats.itemCount,
          extension: isDirectory ? '' : path.extname(name).toLowerCase(),
          bundledAt: new Date().toISOString(),
          existsInBundle: true,
        };

        manifest.items.push(entry);
        await writeManifest(resolvedBundleDir, manifest);
        bundled.push(entry);
      } catch (err) {
        errors.push({
          path: resolvedPath,
          error: err?.message || 'Failed to bundle item.',
        });
      }
    }

    const state = await getBundleState(resolvedBundleDir);
    const totalBytes = bundled.reduce(
      (sum, item) => sum + (typeof item.sizeBytes === 'number' ? item.sizeBytes : 0),
      0
    );
    return { bundled, errors, totalBytes, state };
  });
}

async function restoreItemUnlocked(id, resolvedBundleDir) {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('A valid bundle entry id is required.');
  }

  const manifest = await readManifest(resolvedBundleDir);
  const index = manifest.items.findIndex((item) => item.id === id);

  if (index === -1) {
    throw new Error(`Bundle entry not found: ${id}`);
  }

  const entry = manifest.items[index];
  if (!entry.bundledPath || !(await pathExists(entry.bundledPath))) {
    throw new Error(`Bundled item no longer exists on disk: ${entry.bundledPath || id}`);
  }

  const realBundle = await fs.realpath(resolvedBundleDir);
  const realSource = await fs.realpath(entry.bundledPath);
  const relative = path.relative(realBundle, realSource).split(path.sep);
  if (relative.length !== 2 || !VALID_CATEGORIES.has(relative[0]) ||
      !isPathInside(realSource, realBundle)) {
    throw new Error('Review entry points outside its category folder.');
  }
  const target = validateBundleTarget(entry.originalPath, { bundleDir: resolvedBundleDir });
  if (!target.ok) throw new Error(target.reason);
  const originalParent = path.dirname(entry.originalPath);
  await fs.mkdir(originalParent, { recursive: true });

  const finalDest = await resolveUniqueRestoreDest(entry.originalPath, Boolean(entry.isDirectory));
  await safeMove(entry.bundledPath, finalDest);

  manifest.items.splice(index, 1);
  await writeManifest(resolvedBundleDir, manifest);

  const categoryDir = path.dirname(entry.bundledPath);
  if (categoryDir !== resolvedBundleDir && isPathInside(categoryDir, resolvedBundleDir)) {
    await fs.rmdir(categoryDir).catch(() => {});
  }

  return { restored: entry, restoredTo: finalDest };
}

export async function restoreItem(id, { bundleDir = DEFAULT_BUNDLE_DIR } = {}) {
  const resolvedBundleDir = normalizePath(bundleDir);
  return withBundleLock(resolvedBundleDir, async () => {
    const { restored, restoredTo } = await restoreItemUnlocked(id, resolvedBundleDir);
    const state = await getBundleState(resolvedBundleDir);
    return {
      restored,
      restoredTo,
      renamedDueToCollision: restoredTo !== restored.originalPath,
      state,
    };
  });
}

export async function restoreAll({ bundleDir = DEFAULT_BUNDLE_DIR } = {}) {
  const resolvedBundleDir = normalizePath(bundleDir);
  return withBundleLock(resolvedBundleDir, async () => {
    const initialState = await getBundleState(resolvedBundleDir);
    const activeItems = initialState.items.filter((item) => item.existsInBundle === true);

    const restored = [];
    const errors = [];

    for (const item of activeItems) {
      try {
        const result = await restoreItemUnlocked(item.id, resolvedBundleDir);
        restored.push({
          ...result.restored,
          restoredTo: result.restoredTo,
        });
      } catch (err) {
        errors.push({
          id: item.id,
          name: item.name,
          error: err?.message || 'Failed to restore item.',
        });
      }
    }

    const state = await getBundleState(resolvedBundleDir);
    return { restored, errors, state };
  });
}

export async function cleanupMissingManifestEntries(optionsOrBundleDir = {}) {
  const rawBundleDir =
    typeof optionsOrBundleDir === 'string'
      ? optionsOrBundleDir
      : optionsOrBundleDir?.bundleDir ?? DEFAULT_BUNDLE_DIR;
  const resolvedBundleDir = normalizePath(rawBundleDir);
  return withBundleLock(resolvedBundleDir, async () => {
    const manifest = await readManifest(resolvedBundleDir);
    const kept = [];
    let removedCount = 0;

    for (const entry of manifest.items) {
      const existsOnDisk =
        typeof entry?.bundledPath === 'string' && entry.bundledPath.length > 0
          ? await pathExists(entry.bundledPath)
          : false;
      if (existsOnDisk) {
        kept.push(entry);
      } else {
        removedCount += 1;
      }
    }

    if (removedCount > 0) {
      await writeManifest(resolvedBundleDir, {
        ...manifest,
        items: kept,
      });
    }

    const state = await getBundleState(resolvedBundleDir);
    return { removedCount, state, bundleState: state };
  });
}

export const pruneMissingFromManifest = cleanupMissingManifestEntries;
