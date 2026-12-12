import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_BUNDLE_DIR = path.join(os.homedir(), 'Review_Before_Delete');
export const CONFIG_PATH = path.join(APP_ROOT, 'data', 'config.json');

const configLocks = new Map();

function withConfigLock(lockKey, task) {
  const previous = configLocks.get(lockKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.then(
    () => {},
    () => {}
  );
  settled.then(() => {
    if (configLocks.get(lockKey) === settled) {
      configLocks.delete(lockKey);
    }
  });
  configLocks.set(lockKey, settled);
  return next;
}

function defaultConfig() {
  return {
    bundleDir: DEFAULT_BUNDLE_DIR,
    customRoots: [],
    keptPaths: [],
    showHidden: false,
  };
}

function uniqueStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0 && !item.includes('\0')) {
      if (!seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  return result;
}

function sanitizeConfig(raw) {
  const defaults = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }

  const bundleDir =
    typeof raw.bundleDir === 'string' &&
    raw.bundleDir.trim().length > 0 &&
    !raw.bundleDir.includes('\0')
      ? raw.bundleDir.trim()
      : defaults.bundleDir;

  return {
    bundleDir,
    customRoots: uniqueStringArray(raw.customRoots),
    keptPaths: uniqueStringArray(raw.keptPaths),
    showHidden: typeof raw.showHidden === 'boolean' ? raw.showHidden : defaults.showHidden,
  };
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

export async function loadConfig(configPath = CONFIG_PATH) {
  try {
    const rawText = await fs.readFile(path.resolve(configPath), 'utf8');
    const parsed = JSON.parse(rawText);
    return sanitizeConfig(parsed);
  } catch {
    return defaultConfig();
  }
}

export async function saveConfig(partial, configPath = CONFIG_PATH) {
  const resolvedPath = path.resolve(configPath);
  return withConfigLock(resolvedPath, async () => {
    const current = await loadConfig(resolvedPath);
    const patch = partial && typeof partial === 'object' && !Array.isArray(partial) ? partial : {};
    const merged = sanitizeConfig({
      ...current,
      ...patch,
    });

    await writeJsonAtomic(resolvedPath, merged);
    return merged;
  });
}
