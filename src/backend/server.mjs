import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  APP_ROOT,
  CONFIG_PATH,
  loadConfig,
  saveConfig,
} from './config.mjs';
import {
  expandHome,
  normalizePath,
  validateBrowsePath,
  validateBundleDir,
} from './safety.mjs';
import {
  getBundleState,
  bundleItems,
  restoreItem,
  restoreAll,
  cleanupMissingManifestEntries,
} from './bundler.mjs';
import {
  clearSizeCache,
  computeFolderSizes,
  getQuickRoots,
  listDirectory,
  peekFolder,
  scanScreenshots,
} from './scanner.mjs';

const execFile = promisify(execFileCb);

const PUBLIC_DIR = path.join(APP_ROOT, 'public');
const THUMB_CACHE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'tidystage-thumbs-'));
const QLTHUMB_SWIFT_PATH = path.join(APP_ROOT, 'src', 'backend', 'qlthumb.swift');
const QLTHUMB_BIN_PATH = path.join(THUMB_CACHE_DIR, 'tidystage-qlthumb');
const QLTHUMB_MODULE_CACHE = path.join(THUMB_CACHE_DIR, 'swift-module-cache');
const QLTHUMB_MAX_CONCURRENCY = 6;
const TEXT_PREVIEW_EXTS = new Set(['.txt', '.md', '.json', '.csv', '.log']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const HEIC_EXTS = new Set(['.heic', '.heif']);
const SIPS_THUMB_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.heic', '.heif', '.tiff', '.tif', '.bmp',
]);
const LARGE_IMAGE_THRESHOLD_BYTES = 250 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 64 * 1024;
const MAX_JSON_BODY_BYTES = 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const inflightThumbs = new Map();
let qlThumbBuildPromise = null;
let qlThumbUnavailable = false;
let qlThumbActive = 0;
const qlThumbWaiters = [];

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

async function withQlThumbSlot(task) {
  if (qlThumbActive >= QLTHUMB_MAX_CONCURRENCY) {
    await new Promise((resolve) => qlThumbWaiters.push(resolve));
  }
  qlThumbActive++;
  try {
    return await task();
  } finally {
    qlThumbActive--;
    const next = qlThumbWaiters.shift();
    if (next) next();
  }
}

async function ensureQlThumbBinary() {
  if (process.platform !== 'darwin' || qlThumbUnavailable) return null;

  try {
    const [srcStat, binStat] = await Promise.all([
      fs.stat(QLTHUMB_SWIFT_PATH),
      fs.stat(QLTHUMB_BIN_PATH).catch(() => null),
    ]);
    if (binStat && binStat.isFile() && binStat.mtimeMs >= srcStat.mtimeMs) {
      return QLTHUMB_BIN_PATH;
    }
  } catch {
    qlThumbUnavailable = true;
    return null;
  }

  if (qlThumbBuildPromise) {
    return qlThumbBuildPromise;
  }

  qlThumbBuildPromise = (async () => {
    try {
      await fs.mkdir(THUMB_CACHE_DIR, { recursive: true });
      await fs.mkdir(QLTHUMB_MODULE_CACHE, { recursive: true });
      const tmpBin = `${QLTHUMB_BIN_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      await execFile(
        '/usr/bin/swiftc',
        [
          '-O',
          '-module-cache-path',
          QLTHUMB_MODULE_CACHE,
          QLTHUMB_SWIFT_PATH,
          '-o',
          tmpBin,
        ],
        { timeout: 30000, windowsHide: true },
      );
      await fs.rename(tmpBin, QLTHUMB_BIN_PATH);
      return QLTHUMB_BIN_PATH;
    } catch {
      qlThumbUnavailable = true;
      return null;
    } finally {
      qlThumbBuildPromise = null;
    }
  })();

  return qlThumbBuildPromise;
}

async function generateQuickLookJpeg(srcPath, stat, maxDim) {
  const hash = crypto
    .createHash('sha256')
    .update(`ql:${srcPath}:${stat.mtimeMs}:${stat.size}:${maxDim}`)
    .digest('hex');
  const cacheFile = path.join(THUMB_CACHE_DIR, `${hash}.jpg`);

  try {
    const cachedStat = await fs.stat(cacheFile);
    if (cachedStat.size > 0) return cacheFile;
  } catch {
    // Cache miss
  }

  if (inflightThumbs.has(cacheFile)) {
    return inflightThumbs.get(cacheFile);
  }

  const work = (async () => {
    const binPath = await ensureQlThumbBinary();
    if (!binPath) return null;

    await fs.mkdir(THUMB_CACHE_DIR, { recursive: true });
    const tmpOut = `${cacheFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.jpg`;
    try {
      await withQlThumbSlot(() =>
        execFile(
          binPath,
          [srcPath, tmpOut, String(maxDim)],
          { timeout: 6500, windowsHide: true },
        ),
      );
      const outStat = await fs.stat(tmpOut);
      if (outStat.size === 0) {
        await fs.unlink(tmpOut).catch(() => {});
        return null;
      }
      await fs.rename(tmpOut, cacheFile);
      return cacheFile;
    } catch {
      await fs.unlink(tmpOut).catch(() => {});
      return null;
    } finally {
      inflightThumbs.delete(cacheFile);
    }
  })();

  inflightThumbs.set(cacheFile, work);
  return work;
}

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function parseBoolParam(value, fallback = false) {
  if (value === null || value === undefined || value === '') return fallback;
  const v = String(value).toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  return fallback;
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        reject(createHttpError(413, 'Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(createHttpError(400, 'JSON request body must be an object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(createHttpError(400, 'Malformed JSON request body.'));
      }
    });

    req.on('error', (err) => {
      reject(createHttpError(400, `Request stream error: ${err.message}`));
    });
  });
}

function assertValidBrowsePath(rawPath) {
  const check = validateBrowsePath(rawPath);
  if (!check.ok) {
    throw createHttpError(400, check.reason || 'Invalid path.');
  }
  return check.resolvedPath;
}

async function generateSipsJpeg(srcPath, stat, maxDim) {
  if (process.platform !== 'darwin') return null;
  const hash = crypto
    .createHash('sha256')
    .update(`${srcPath}:${stat.mtimeMs}:${stat.size}:${maxDim}`)
    .digest('hex');
  const cacheFile = path.join(THUMB_CACHE_DIR, `${hash}.jpg`);

  try {
    const cachedStat = await fs.stat(cacheFile);
    if (cachedStat.size > 0) return cacheFile;
  } catch {
    // Cache miss
  }

  if (inflightThumbs.has(cacheFile)) {
    return inflightThumbs.get(cacheFile);
  }

  const work = (async () => {
    await fs.mkdir(THUMB_CACHE_DIR, { recursive: true });
    const tmpOut = `${cacheFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.jpg`;
    try {
      await execFile(
        '/usr/bin/sips',
        ['-s', 'format', 'jpeg', '-Z', String(maxDim), srcPath, '--out', tmpOut],
        { timeout: 8000, windowsHide: true },
      );
      const outStat = await fs.stat(tmpOut);
      if (outStat.size === 0) {
        await fs.unlink(tmpOut).catch(() => {});
        return null;
      }
      await fs.rename(tmpOut, cacheFile);
      return cacheFile;
    } catch {
      await fs.unlink(tmpOut).catch(() => {});
      return null;
    } finally {
      inflightThumbs.delete(cacheFile);
    }
  })();

  inflightThumbs.set(cacheFile, work);
  return work;
}

function streamFile(req, res, filePath, contentType, stat, extraHeaders = {}) {
  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  const stream = fsSync.createReadStream(filePath);
  let opened = false;
  stream.on('open', () => {
    opened = true;
    if (!res.headersSent) {
      res.writeHead(200, headers);
    }
    stream.pipe(res);
  });
  stream.on('error', (err) => {
    if (!opened && !res.headersSent) {
      const status = err?.code === 'ENOENT' ? 404 : err?.code === 'EACCES' || err?.code === 'EPERM' ? 403 : 500;
      sendJson(res, status, { ok: false, error: 'Failed to read file.' });
    } else {
      res.destroy();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  });
}

async function handlePreview(req, res, urlObj) {
  const rawPath = urlObj.searchParams.get('path');
  if (!rawPath) {
    throw createHttpError(400, 'Query parameter "path" is required.');
  }
  const resolvedPath = assertValidBrowsePath(rawPath);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  const thumb = parseBoolParam(urlObj.searchParams.get('thumb'), false);

  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch (err) {
    if (err.code === 'ENOENT') throw createHttpError(404, 'File not found.');
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      throw createHttpError(403, 'Permission denied reading file.');
    }
    throw createHttpError(400, `Cannot access file: ${err.message}`);
  }

  if (stat.isDirectory()) {
    throw createHttpError(400, 'Cannot preview a directory. Use /api/folder-peek instead.');
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  const isCloudOnly = isDatalessStat(stat);

  // 0. Cloud-only (iCloud/FileProvider dataless) files: never open directly (blocks on download).
  // Serve fast QuickLook thumbnails via macOS QuickLookThumbnailing instead.
  if (isCloudOnly) {
    if (TEXT_PREVIEW_EXTS.has(ext)) {
      const notice = Buffer.from(
        'Cloud-only file stored in iCloud Drive (not downloaded locally).\nUse "Reveal in Finder" to download if you need to read its full text.',
        'utf8',
      );
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': notice.length,
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
        'X-Preview-Cloud-Only': 'true',
      });
      res.end(req.method === 'HEAD' ? undefined : notice);
      return;
    }

    const maxDim = thumb ? 480 : 1600;
    const qlPath = await generateQuickLookJpeg(resolvedPath, stat, maxDim);
    if (qlPath) {
      try {
        const qlStat = await fs.stat(qlPath);
        streamFile(req, res, qlPath, 'image/jpeg', qlStat, {
          'X-Preview-Cloud-Only': 'true',
        });
        return;
      } catch {
        // Fall through to 404
      }
    }
    throw createHttpError(404, 'Cloud-only file preview is unavailable without downloading.');
  }

  // 1. Text / code preview (first 64KB)
  if (TEXT_PREVIEW_EXTS.has(ext)) {
    const bytesToRead = Math.min(stat.size, MAX_TEXT_PREVIEW_BYTES);
    const buffer = Buffer.alloc(bytesToRead);
    let bytesRead = 0;
    let fh;
    try {
      fh = await fs.open(resolvedPath, 'r');
      if (bytesToRead > 0) {
        const readResult = await fh.read(buffer, 0, bytesToRead, 0);
        bytesRead = readResult.bytesRead;
      }
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
    const content = buffer.subarray(0, bytesRead);
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': content.length,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'X-Preview-Truncated': stat.size > MAX_TEXT_PREVIEW_BYTES ? 'true' : 'false',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
    return;
  }

  // 2. Video with HTTP Range support
  if (VIDEO_EXTS.has(ext)) {
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const rangeHeader = req.headers.range;

    if (rangeHeader && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.writeHead(416, {
          'Content-Range': `bytes */${stat.size}`,
          'Cache-Control': 'private, max-age=300',
        });
        res.end();
        return;
      }

      let start = match[1] ? Number.parseInt(match[1], 10) : 0;
      let end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;

      if (!match[1] && match[2]) {
        const suffixLength = Number.parseInt(match[2], 10);
        start = Math.max(0, stat.size - suffixLength);
        end = stat.size - 1;
      }

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
        res.writeHead(416, {
          'Content-Range': `bytes */${stat.size}`,
          'Cache-Control': 'private, max-age=300',
        });
        res.end();
        return;
      }

      end = Math.min(end, stat.size - 1);
      const chunkSize = end - start + 1;

      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Length': chunkSize,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fsSync.createReadStream(resolvedPath, { start, end });
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    streamFile(req, res, resolvedPath, contentType, stat, { 'Accept-Ranges': 'bytes' });
    return;
  }

  // 3. HEIC/HEIF conversion OR thumbnail generation for large images via macOS sips
  const isHeic = HEIC_EXTS.has(ext);
  const shouldGenerateThumb =
    isHeic || (thumb && SIPS_THUMB_EXTS.has(ext) && stat.size > LARGE_IMAGE_THRESHOLD_BYTES);

  if (shouldGenerateThumb) {
    const maxDim = thumb ? 480 : 1600;
    const convertedPath = await generateSipsJpeg(resolvedPath, stat, maxDim);
    if (convertedPath) {
      try {
        const convertedStat = await fs.stat(convertedPath);
        streamFile(req, res, convertedPath, 'image/jpeg', convertedStat);
        return;
      } catch {
        // Fall through to original file
      }
    }
  }

  // 4. Direct file streaming (images, PDF, audio, etc.)
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  streamFile(req, res, resolvedPath, contentType, stat);
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Malformed URL path.' });
    return;
  }

  const relativeTarget = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relativeTarget);

  if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden path.' });
    return;
  }

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  if (stat.isDirectory()) {
    const indexPath = path.join(resolved, 'index.html');
    try {
      const idxStat = await fs.stat(indexPath);
      streamFile(req, res, indexPath, 'text/html; charset=utf-8', idxStat, {
        'Cache-Control': 'no-cache',
      });
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  streamFile(req, res, resolved, contentType, stat, {
    'Cache-Control': ext === '.html' ? 'no-cache' : 'private, max-age=60',
  });
}

/**
 * Create the local HTTP API + static asset server bound strictly to 127.0.0.1.
 */
export function createServer({
  port = 4789,
  host = '127.0.0.1',
  configPath = CONFIG_PATH,
} = {}) {
  const bindHost = host === '127.0.0.1' || host === 'localhost' ? '127.0.0.1' : '127.0.0.1';

  const server = http.createServer(async (req, res) => {
    try {
      const hosts = ['127.0.0.1', 'localhost'].map(name => `${name}:${req.socket.localPort}`);
      if (!hosts.includes(req.headers.host) ||
          (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
          req.headers['sec-fetch-site'] === 'cross-site') {
        throw createHttpError(403, 'Local requests only.');
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const urlObj = new URL(req.url || '/', `http://${bindHost}`);
      const { pathname } = urlObj;
      const method = (req.method || 'GET').toUpperCase();

      if (!pathname.startsWith('/api/')) {
        await handleStatic(req, res, pathname);
        return;
      }

      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        const config = await loadConfig(configPath);
        const addr = server.address();
        const activePort = typeof addr === 'object' && addr ? addr.port : port;
        sendJson(res, 200, {
          ok: true,
          name: 'folder-review-bundler',
          platform: process.platform,
          nodeVersion: process.version,
          homeDir: os.homedir(),
          bundleDir: config.bundleDir,
          showHidden: config.showHidden,
          port: activePort,
          time: new Date().toISOString(),
        });
        return;
      }

      // GET /api/roots
      if (method === 'GET' && pathname === '/api/roots') {
        const config = await loadConfig(configPath);
        const quickRoots = await getQuickRoots(config);
        sendJson(res, 200, {
          ok: true,
          ...quickRoots,
          bundleDir: config.bundleDir,
          showHidden: config.showHidden,
        });
        return;
      }

      // GET /api/browse
      if (method === 'GET' && pathname === '/api/browse') {
        const config = await loadConfig(configPath);
        const targetPath = urlObj.searchParams.get('path') || os.homedir();
        const showHidden = parseBoolParam(urlObj.searchParams.get('showHidden'), config.showHidden);
        const sort = urlObj.searchParams.get('sort') || 'size';
        const order = urlObj.searchParams.get('order') || 'desc';
        const search = urlObj.searchParams.get('search') || '';
        const kind = urlObj.searchParams.get('kind') || 'all';
        const hideKept = parseBoolParam(urlObj.searchParams.get('hideKept'), false);
        const minBytes = Number(urlObj.searchParams.get('minBytes') || 0);

        const listing = await listDirectory(targetPath, {
          bundleDir: config.bundleDir,
          appRoot: APP_ROOT,
          showHidden,
          sort,
          order,
          search,
          kind,
          hideKept,
          minBytes,
          keptPaths: config.keptPaths,
        });
        sendJson(res, 200, { ok: true, ...listing });
        return;
      }

      // GET /api/screenshots
      if (method === 'GET' && pathname === '/api/screenshots') {
        const config = await loadConfig(configPath);
        const sort = urlObj.searchParams.get('sort') || 'mtime';
        const order = urlObj.searchParams.get('order') || 'desc';
        const search = urlObj.searchParams.get('search') || '';
        const hideKept = parseBoolParam(urlObj.searchParams.get('hideKept'), false);

        const result = await scanScreenshots({
          bundleDir: config.bundleDir,
          appRoot: APP_ROOT,
          sort,
          order,
          search,
          hideKept,
          keptPaths: config.keptPaths,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      // POST /api/sizes
      if (method === 'POST' && pathname === '/api/sizes') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body.paths)) {
          throw createHttpError(400, 'Body field "paths" must be an array of paths.');
        }
        const maxEntries = Math.min(20000, Math.max(100, Number(body.maxEntries) || 8000));
        const result = await computeFolderSizes(body.paths, { maxEntries });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      // GET /api/folder-peek (and /api/peek alias)
      if (method === 'GET' && (pathname === '/api/folder-peek' || pathname === '/api/peek')) {
        const config = await loadConfig(configPath);
        const targetPath = urlObj.searchParams.get('path');
        if (!targetPath) {
          throw createHttpError(400, 'Query parameter "path" is required.');
        }
        const limit = Number(urlObj.searchParams.get('limit') || 25);
        const showHidden = parseBoolParam(urlObj.searchParams.get('showHidden'), config.showHidden);
        const peek = await peekFolder(targetPath, { limit, showHidden });
        sendJson(res, 200, { ok: true, ...peek });
        return;
      }

      // GET /api/preview
      if ((method === 'GET' || method === 'HEAD') && pathname === '/api/preview') {
        await handlePreview(req, res, urlObj);
        return;
      }

      // GET /api/bundle
      if (method === 'GET' && pathname === '/api/bundle') {
        const config = await loadConfig(configPath);
        const state = await getBundleState(config.bundleDir);
        sendJson(res, 200, { ok: true, ...state });
        return;
      }

      // POST /api/bundle/add
      if (method === 'POST' && pathname === '/api/bundle/add') {
        const body = await readJsonBody(req);
        const rawPaths = Array.isArray(body.paths)
          ? body.paths
          : typeof body.path === 'string'
            ? [body.path]
            : null;
        if (!rawPaths || rawPaths.length === 0) {
          throw createHttpError(400, 'Body must include non-empty "paths" array or "path" string.');
        }

        const config = await loadConfig(configPath);
        const categoryHint =
          typeof body.categoryHint === 'string'
            ? body.categoryHint
            : typeof body.category === 'string'
              ? body.category
              : undefined;
        let result;
        try {
          result = await bundleItems(rawPaths, {
            bundleDir: config.bundleDir,
            appRoot: APP_ROOT,
            categoryHint,
          });
        } catch (err) {
          throw createHttpError(400, err?.message || 'Failed to bundle items.');
        }
        clearSizeCache();

        const bundledCount = Array.isArray(result?.bundled) ? result.bundled.length : 0;
        const errorsList = Array.isArray(result?.errors) ? result.errors : [];

        const statusCode = bundledCount === 0 && errorsList.length > 0 ? 400 : 200;
        const totalBytes = Array.isArray(result?.bundled)
          ? result.bundled.reduce((sum, item) => sum + (Number(item?.sizeBytes) || 0), 0)
          : 0;
        sendJson(res, statusCode, {
          ok: statusCode === 200,
          ...(statusCode !== 200 && errorsList[0]?.error ? { error: errorsList[0].error } : {}),
          ...result,
          totalBytes,
          bundleState: result?.state,
        });
        return;
      }

      // POST /api/bundle/restore
      if (method === 'POST' && pathname === '/api/bundle/restore') {
        const body = await readJsonBody(req);
        if (typeof body.id !== 'string' || !body.id.trim()) {
          throw createHttpError(400, 'Body field "id" is required.');
        }
        const config = await loadConfig(configPath);
        let result;
        try {
          result = await restoreItem(body.id.trim(), { bundleDir: config.bundleDir });
        } catch (err) {
          const msg = err?.message || 'Failed to restore item.';
          const status = /not found/i.test(msg) ? 404 : 400;
          throw createHttpError(status, msg);
        }
        clearSizeCache();
        const renamedDueToCollision = Boolean(
          result?.restoredTo &&
          result?.restored?.originalPath &&
          result.restoredTo !== result.restored.originalPath,
        );
        sendJson(res, 200, {
          ok: true,
          ...result,
          renamedDueToCollision,
          bundleState: result?.state,
        });
        return;
      }

      // POST /api/bundle/restore-all
      if (method === 'POST' && pathname === '/api/bundle/restore-all') {
        const config = await loadConfig(configPath);
        const result = await restoreAll({ bundleDir: config.bundleDir });
        clearSizeCache();
        sendJson(res, 200, { ok: true, ...result, bundleState: result?.state });
        return;
      }

      // POST /api/bundle/prune-missing
      if (method === 'POST' && pathname === '/api/bundle/prune-missing') {
        const config = await loadConfig(configPath);
        const result = await cleanupMissingManifestEntries({ bundleDir: config.bundleDir });
        sendJson(res, 200, { ok: true, ...result, bundleState: result?.state });
        return;
      }

      // POST /api/keep
      if (method === 'POST' && pathname === '/api/keep') {
        const body = await readJsonBody(req);
        const rawPaths = Array.isArray(body.paths)
          ? body.paths
          : typeof body.path === 'string'
            ? [body.path]
            : null;
        if (!rawPaths || rawPaths.length === 0) {
          throw createHttpError(400, 'Body must include "paths" array or "path" string.');
        }
        const kept = Boolean(body.kept);
        const normalizedTargets = rawPaths
          .filter((p) => typeof p === 'string' && p.trim().length > 0)
          .map((p) => normalizePath(expandHome(p)));

        const config = await loadConfig(configPath);
        const keptSet = new Set((config.keptPaths || []).map((p) => normalizePath(p)));
        for (const p of normalizedTargets) {
          if (kept) keptSet.add(p);
          else keptSet.delete(p);
        }

        const updated = await saveConfig({ keptPaths: [...keptSet] }, configPath);
        sendJson(res, 200, {
          ok: true,
          kept,
          paths: normalizedTargets,
          keptPaths: updated.keptPaths,
        });
        return;
      }

      // POST /api/roots/custom
      if (method === 'POST' && pathname === '/api/roots/custom') {
        const body = await readJsonBody(req);
        if (typeof body.path !== 'string' || !body.path.trim()) {
          throw createHttpError(400, 'Body field "path" is required.');
        }
        const resolvedPath = assertValidBrowsePath(body.path);
        let stat;
        try {
          stat = await fs.stat(resolvedPath);
        } catch (err) {
          if (err.code === 'ENOENT') throw createHttpError(404, 'Folder does not exist.');
          throw createHttpError(403, `Cannot access folder: ${err.message}`);
        }
        if (!stat.isDirectory()) {
          throw createHttpError(400, 'Custom root path must be a directory.');
        }

        const config = await loadConfig(configPath);
        const existing = new Set((config.customRoots || []).map((p) => normalizePath(p)));
        existing.add(resolvedPath);
        const updated = await saveConfig({ customRoots: [...existing] }, configPath);
        sendJson(res, 200, {
          ok: true,
          path: resolvedPath,
          addedPath: resolvedPath,
          customRoots: updated.customRoots,
        });
        return;
      }

      // DELETE /api/roots/custom
      if (method === 'DELETE' && pathname === '/api/roots/custom') {
        let targetRaw = urlObj.searchParams.get('path');
        if (!targetRaw) {
          const body = await readJsonBody(req);
          targetRaw = body.path;
        }
        if (typeof targetRaw !== 'string' || !targetRaw.trim()) {
          throw createHttpError(400, 'Field "path" is required.');
        }
        const targetNorm = normalizePath(expandHome(targetRaw));
        const config = await loadConfig(configPath);
        const filtered = (config.customRoots || []).filter(
          (p) => normalizePath(expandHome(p)) !== targetNorm,
        );
        const updated = await saveConfig({ customRoots: filtered }, configPath);
        sendJson(res, 200, {
          ok: true,
          path: targetNorm,
          customRoots: updated.customRoots,
        });
        return;
      }

      // POST /api/settings
      if (method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const patch = {};

        if (body.bundleDir !== undefined) {
          if (typeof body.bundleDir !== 'string' || !body.bundleDir.trim()) {
            throw createHttpError(400, 'bundleDir must be a non-empty string.');
          }
          const validation = validateBundleDir(body.bundleDir, { appRoot: APP_ROOT });
          if (!validation.ok) {
            throw createHttpError(400, validation.reason || 'Invalid bundle directory.');
          }
          patch.bundleDir = validation.resolvedPath;
        }

        if (body.showHidden !== undefined) {
          if (typeof body.showHidden !== 'boolean') {
            throw createHttpError(400, 'showHidden must be a boolean.');
          }
          patch.showHidden = body.showHidden;
        }

        const updated = await saveConfig(patch, configPath);
        sendJson(res, 200, { ok: true, config: updated });
        return;
      }

      // POST /api/reveal
      if (method === 'POST' && pathname === '/api/reveal') {
        const body = await readJsonBody(req);
        if (typeof body.path !== 'string' || !body.path.trim()) {
          throw createHttpError(400, 'Body field "path" is required.');
        }
        const resolved = assertValidBrowsePath(body.path);
        try {
          await fs.lstat(resolved);
        } catch (err) {
          if (err.code === 'ENOENT') throw createHttpError(404, 'Path does not exist.');
          throw createHttpError(403, `Cannot access path: ${err.message}`);
        }
        const openFolder = Boolean(body.openFolder);
        const folder = openFolder && (await fs.stat(resolved)).isDirectory() ? resolved : path.dirname(resolved);
        if (process.platform === 'darwin') {
          await execFile('/usr/bin/open', openFolder ? [folder] : ['-R', resolved]);
        } else {
          const command = process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
          await execFile(command, [folder], { timeout: 5000, windowsHide: true }).catch(err => {
            if (process.platform !== 'win32' || err.code !== 1) throw err;
          });
        }
        sendJson(res, 200, { ok: true, path: resolved, openFolder });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
    } catch (err) {
      const statusCode =
        err && typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : 500;
      const message = err instanceof Error ? err.message : 'Internal server error.';
      if (!res.headersSent) {
        sendJson(res, statusCode, { ok: false, error: message });
      } else {
        res.destroy();
      }
    }
  });

  server.start = () =>
    new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(port, bindHost, () => {
        server.off('error', onError);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({
          server,
          host: bindHost,
          port: actualPort,
          url: `http://${bindHost}:${actualPort}`,
        });
      });
    });

  server.stop = () =>
    new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

  return server;
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const port = Number(process.env.PORT) || 4789;
  const host = '127.0.0.1';
  const server = createServer({ port, host });
  server
    .start()
    .then(({ url }) => {
      console.log(`Folder Review Bundler running at ${url}`);
    })
    .catch((err) => {
      console.error(`Failed to start server on http://${host}:${port}:`, err.message);
      process.exitCode = 1;
    });
}
