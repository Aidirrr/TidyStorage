import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT, DEFAULT_BUNDLE_DIR } from './config.mjs';

const IS_DARWIN = process.platform === 'darwin';

const RECURSIVE_PROTECTED_SYSTEM_PATHS = [
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/private/etc',
  '/dev',
];

const EXACT_PROTECTED_SYSTEM_PATHS = [
  '/',
  '/var',
  '/private',
  '/private/var',
  '/Volumes',
  '/Users',
  '/cores',
  '/opt',
  '/Network',
  '/tmp',
  '/private/tmp',
  '/var/folders',
  '/private/var/folders',
];

const SENSITIVE_HOME_ENTRIES = [
  'Library',
  'AppData',
  '.config',
  '.ssh',
  '.gnupg',
  '.aws',
  '.Trash',
  '.zshrc',
  '.zprofile',
  '.bashrc',
  '.bash_profile',
  '.gitconfig',
  '.kube',
  '.docker',
];

const STANDARD_HOME_FOLDERS = [
  'Desktop',
  'Downloads',
  'Documents',
  'Pictures',
  'Movies',
  'Music',
  'Public',
  'Applications',
];

function isValidRawPath(inputPath) {
  return typeof inputPath === 'string' && inputPath.trim().length > 0 && !inputPath.includes('\0');
}

function compareKey(p) {
  const normalized = p.normalize('NFC');
  return IS_DARWIN ? normalized.toLowerCase() : normalized;
}

function pathsEqual(a, b) {
  if (!isValidRawPath(a) || !isValidRawPath(b)) {
    return false;
  }
  return compareKey(normalizePath(a)) === compareKey(normalizePath(b));
}

function safeRealpathSync(targetPath) {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return null;
  }
}

function getTempRoots() {
  const roots = new Set(['/tmp', '/private/tmp']);
  const tmpDir = path.resolve(os.tmpdir());
  roots.add(tmpDir);
  const realTmp = safeRealpathSync(tmpDir);
  if (realTmp) {
    roots.add(path.resolve(realTmp));
  } else if (tmpDir.startsWith('/var/')) {
    roots.add(`/private${tmpDir}`);
  }
  return [...roots];
}

function getAllowedTargetRoots() {
  return [path.resolve(os.homedir()), '/Volumes', ...getTempRoots()];
}

function getAllowedBrowseRoots() {
  return [
    path.resolve(os.homedir()),
    '/Volumes',
    '/tmp',
    '/private/tmp',
    '/var/folders',
    '/private/var/folders',
    ...getTempRoots(),
  ];
}

function isDirectVolumeMount(resolvedPath) {
  if (!isPathInside(resolvedPath, '/Volumes') || pathsEqual(resolvedPath, '/Volumes')) {
    return false;
  }
  const rel = path.relative('/Volumes', resolvedPath);
  return rel.length > 0 && !rel.includes(path.sep);
}

export function expandHome(inputPath) {
  if (typeof inputPath !== 'string') {
    return '';
  }
  if (inputPath === '~') {
    return os.homedir();
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function normalizePath(inputPath) {
  if (typeof inputPath !== 'string' || inputPath.length === 0) {
    return '';
  }
  const expanded = expandHome(inputPath);
  return path.resolve(expanded);
}

export function isPathInside(childPath, parentPath) {
  if (!isValidRawPath(childPath) || !isValidRawPath(parentPath)) {
    return false;
  }
  const normChild = compareKey(normalizePath(childPath));
  const normParent = compareKey(normalizePath(parentPath));
  const rel = path.relative(normParent, normChild);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export const isSubpathOrEqual = isPathInside;

function isStrictlyInside(childPath, parentPath) {
  if (!isValidRawPath(childPath) || !isValidRawPath(parentPath)) {
    return false;
  }
  if (pathsEqual(childPath, parentPath)) {
    return false;
  }
  return isPathInside(childPath, parentPath);
}

export function isProtectedPath(
  targetPath,
  { bundleDir = DEFAULT_BUNDLE_DIR, appRoot = APP_ROOT } = {}
) {
  if (!isValidRawPath(targetPath)) {
    return { protected: true, reason: 'Path is empty or contains invalid characters.' };
  }

  const resolved = normalizePath(targetPath);

  if (resolved === path.parse(resolved).root) {
    return { protected: true, reason: 'Root directory "/" is protected.' };
  }

  const tempRoots = getTempRoots();
  const strictlyInsideTemp = tempRoots.some((root) => isStrictlyInside(resolved, root));

  for (const sysRoot of RECURSIVE_PROTECTED_SYSTEM_PATHS) {
    if (isPathInside(resolved, sysRoot)) {
      return { protected: true, reason: `System path "${sysRoot}" is protected.` };
    }
  }

  if (!strictlyInsideTemp) {
    for (const restrictedRoot of ['/var', '/private', '/cores']) {
      if (isPathInside(resolved, restrictedRoot)) {
        return { protected: true, reason: `System path "${restrictedRoot}" is protected.` };
      }
    }
  }

  const exactSystemRoots = [...EXACT_PROTECTED_SYSTEM_PATHS, ...tempRoots];
  if (exactSystemRoots.some((root) => pathsEqual(resolved, root))) {
    return { protected: true, reason: `System root "${resolved}" is protected.` };
  }

  if (isDirectVolumeMount(resolved)) {
    return { protected: true, reason: 'Volume mount root is protected.' };
  }

  const homeDir = path.resolve(os.homedir());
  if (pathsEqual(resolved, homeDir)) {
    return { protected: true, reason: 'Home directory itself is protected.' };
  }

  for (const entry of SENSITIVE_HOME_ENTRIES) {
    if (entry === 'AppData' && strictlyInsideTemp) continue;
    const sensitivePath = path.join(homeDir, entry);
    if (isPathInside(resolved, sensitivePath)) {
      return {
        protected: true,
        reason: `Sensitive user path "~/${entry}" is protected.`,
      };
    }
  }

  for (const folder of STANDARD_HOME_FOLDERS) {
    const standardPath = path.join(homeDir, folder);
    if (pathsEqual(resolved, standardPath)) {
      return {
        protected: true,
        reason: `Top-level folder "~/${folder}" cannot be moved as a whole; select items inside it instead.`,
      };
    }
  }

  if (bundleDir !== null && bundleDir !== undefined && isValidRawPath(bundleDir)) {
    const resolvedBundle = normalizePath(bundleDir);
    if (isPathInside(resolved, resolvedBundle)) {
      return {
        protected: true,
        reason: 'Review bundle folder and items inside it are protected.',
      };
    }
    if (isPathInside(resolvedBundle, resolved)) {
      return {
        protected: true,
        reason: 'Cannot move a parent folder containing the review bundle directory.',
      };
    }
  }

  if (appRoot !== null && appRoot !== undefined && isValidRawPath(appRoot)) {
    const resolvedAppRoot = normalizePath(appRoot);
    if (isPathInside(resolved, resolvedAppRoot)) {
      return {
        protected: true,
        reason: 'Application directory and its files are protected.',
      };
    }
    if (isPathInside(resolvedAppRoot, resolved)) {
      return {
        protected: true,
        reason: 'Cannot move a parent folder containing the application directory.',
      };
    }
  }

  return { protected: false, reason: null };
}

export function validateBundleTarget(
  targetPath,
  { bundleDir = DEFAULT_BUNDLE_DIR, appRoot = APP_ROOT } = {}
) {
  if (!isValidRawPath(targetPath)) {
    return { ok: false, reason: 'Path is empty or contains invalid characters.' };
  }

  const resolvedPath = normalizePath(targetPath);
  const protection = isProtectedPath(resolvedPath, { bundleDir, appRoot });
  if (protection.protected) {
    return { ok: false, resolvedPath, reason: protection.reason };
  }

  const allowedRoots = getAllowedTargetRoots();
  const insideAllowed = allowedRoots.some((root) => isStrictlyInside(resolvedPath, root));
  if (!insideAllowed) {
    return {
      ok: false,
      resolvedPath,
      reason: 'Target path must be inside your home directory, /Volumes, or a temporary directory.',
    };
  }

  // Guard against symlinked parent directories pointing into protected system paths
  const realParent = safeRealpathSync(path.dirname(resolvedPath));
  if (realParent) {
    const realCandidate = path.join(realParent, path.basename(resolvedPath));
    if (!pathsEqual(realCandidate, resolvedPath)) {
      const realProtection = isProtectedPath(realCandidate, { bundleDir, appRoot });
      if (realProtection.protected) {
        return {
          ok: false,
          resolvedPath,
          reason: `Resolved path is protected: ${realProtection.reason}`,
        };
      }
    }
  }

  return { ok: true, resolvedPath };
}

export const validateTargetPath = validateBundleTarget;

export function validateBrowsePath(targetPath, { allowedRoots } = {}) {
  if (!isValidRawPath(targetPath)) {
    return { ok: false, reason: 'Path is empty or contains invalid characters.' };
  }

  const resolvedPath = normalizePath(targetPath);
  const customRootsProvided = Array.isArray(allowedRoots) && allowedRoots.length > 0;
  const roots = customRootsProvided
    ? allowedRoots.map((r) => normalizePath(r)).filter(Boolean)
    : getAllowedBrowseRoots();

  const insideAllowed = roots.some((root) => isPathInside(resolvedPath, root));
  if (!insideAllowed) {
    return {
      ok: false,
      resolvedPath,
      reason: 'Browsing outside allowed directories is not permitted.',
    };
  }

  // Ensure existing symlinks cannot escape allowed browse roots
  const realTarget = safeRealpathSync(resolvedPath);
  if (realTarget) {
    const realRoots = [...roots];
    for (const root of roots) {
      const rr = safeRealpathSync(root);
      if (rr) realRoots.push(rr);
    }
    const realInside = realRoots.some((root) => isPathInside(realTarget, root));
    if (!realInside) {
      return {
        ok: false,
        resolvedPath,
        reason: 'Symlink target resolves outside allowed directories.',
      };
    }
  }

  return { ok: true, resolvedPath };
}

export function validateBundleDir(candidateDir, { appRoot = APP_ROOT, allowedRoots } = {}) {
  if (!isValidRawPath(candidateDir)) {
    return { ok: false, reason: 'Bundle directory path is empty or contains invalid characters.' };
  }

  const resolvedPath = normalizePath(candidateDir);
  const isDefaultProjectBundleDir =
    appRoot !== null &&
    appRoot !== undefined &&
    isValidRawPath(appRoot) &&
    pathsEqual(resolvedPath, path.join(normalizePath(appRoot), 'Review_Before_Delete'));
  const protection = isProtectedPath(resolvedPath, {
    bundleDir: null,
    appRoot: isDefaultProjectBundleDir ? null : appRoot,
  });
  if (protection.protected) {
    return { ok: false, resolvedPath, reason: protection.reason };
  }

  const customRootsProvided = Array.isArray(allowedRoots) && allowedRoots.length > 0;
  if (customRootsProvided) {
    const normRoots = allowedRoots.map((r) => normalizePath(r)).filter(Boolean);
    const inAllowed = normRoots.some((root) => isStrictlyInside(resolvedPath, root));
    if (!inAllowed) {
      return {
        ok: false,
        resolvedPath,
        reason: 'Bundle directory must be a subfolder inside an allowed root directory.',
      };
    }
  } else {
    const allowed = getAllowedTargetRoots();
    const insideAllowed = allowed.some((root) => isStrictlyInside(resolvedPath, root));
    if (!insideAllowed) {
      return {
        ok: false,
        resolvedPath,
        reason:
          'Bundle directory must be a subfolder inside your home directory, /Volumes, or a temporary directory.',
      };
    }
  }

  try {
    const stat = fs.lstatSync(resolvedPath);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        resolvedPath,
        reason: 'Bundle directory path exists and is not a directory.',
      };
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT' && err.code !== 'EPERM' && err.code !== 'EACCES') {
      return {
        ok: false,
        resolvedPath,
        reason: err.message || 'Unable to inspect bundle directory path.',
      };
    }
  }

  return { ok: true, resolvedPath };
}
