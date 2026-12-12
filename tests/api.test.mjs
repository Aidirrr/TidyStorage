import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';

import { createServer } from '../src/backend/server.mjs';
import { APP_ROOT } from '../src/backend/config.mjs';

async function pathExists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

describe('Folder Review Bundler HTTP API', () => {
  let tempRoot;
  let workspaceDir;
  let subFolder;
  let notesFile;
  let screenshotFile;
  let cameraPhotoFile;
  let videoFile;
  let tempBundleDir;
  let tempConfigPath;
  let server;
  let baseUrl;

  it('rejects foreign hosts and browser origins', async () => {
    for (const headers of [{ Host: 'foreign.example' }, { Origin: 'https://foreign.example' }]) {
      const status = await new Promise((resolve, reject) => {
        http.get(baseUrl + '/api/health', { headers }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
      assert.equal(status, 403);
    }
  });

  before(async () => {
    const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'frb-api-test-'));
    tempRoot = await fs.realpath(rawTmp);
    workspaceDir = path.join(tempRoot, 'workspace');
    subFolder = path.join(workspaceDir, 'project-old');
    await fs.mkdir(path.join(subFolder, 'nested'), { recursive: true });

    notesFile = path.join(workspaceDir, 'notes.md');
    screenshotFile = path.join(workspaceDir, 'Screenshot 2026-05-01 at 10.15.00.png');
    cameraPhotoFile = path.join(workspaceDir, 'IMG_1234.jpg');
    videoFile = path.join(workspaceDir, 'Screen Recording 2026-05-01 at 10.20.00.mp4');

    await fs.writeFile(notesFile, '# Review Notes\nHello Folder Review Bundler!\n', 'utf8');
    await fs.writeFile(path.join(subFolder, 'alpha.txt'), 'a'.repeat(1024), 'utf8');
    await fs.writeFile(path.join(subFolder, 'nested', 'beta.txt'), 'b'.repeat(2048), 'utf8');

    // Minimal valid 1x1 PNG
    const tinyPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    await fs.writeFile(screenshotFile, tinyPng);
    await fs.writeFile(cameraPhotoFile, Buffer.from('fake-jpeg-bytes'));
    await fs.writeFile(videoFile, Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'));

    tempBundleDir = path.join(tempRoot, 'Review_Before_Delete');
    tempConfigPath = path.join(tempRoot, 'config.json');

    server = createServer({
      port: 0,
      host: '127.0.0.1',
      configPath: tempConfigPath,
    });
    const started = await server.start();
    baseUrl = started.url;

    // Point bundleDir to our isolated temp bundle directory
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bundleDir: tempBundleDir, showHidden: false }),
    });
    assert.equal(settingsRes.status, 200, await settingsRes.text());
  });

  after(async () => {
    if (server) {
      await server.stop();
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function api(route, options = {}) {
    const res = await fetch(`${baseUrl}${route}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON response
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  it('GET /api/health returns 200 and ok: true', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.bundleDir, tempBundleDir);
    assert.equal(res.json.homeDir, os.homedir());
    assert.ok(res.json.port > 0);
  });

  it('GET /api/browse returns files and folders with accurate kinds including screenshot detection', async () => {
    const res = await api(
      `/api/browse?path=${encodeURIComponent(workspaceDir)}&sort=name&order=asc`,
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.path, workspaceDir);
    assert.equal(res.json.stats.folderCount, 1);
    assert.equal(res.json.stats.fileCount, 4);
    assert.equal(res.json.stats.totalCount, 5);
    assert.ok(Array.isArray(res.json.breadcrumbs));
    assert.ok(res.json.breadcrumbs.length >= 2);

    const folderItem = res.json.items.find((i) => i.name === 'project-old');
    const shotItem = res.json.items.find((i) => i.name.startsWith('Screenshot '));
    const recordingItem = res.json.items.find((i) => i.name.startsWith('Screen Recording '));
    const cameraItem = res.json.items.find((i) => i.name === 'IMG_1234.jpg');
    const notesItem = res.json.items.find((i) => i.name === 'notes.md');

    assert.ok(folderItem);
    assert.equal(folderItem.isDirectory, true);
    assert.equal(folderItem.kind, 'folder');
    assert.equal(folderItem.sizeReady, false);
    assert.equal(folderItem.sizeBytes, null);

    assert.ok(shotItem);
    assert.equal(shotItem.kind, 'screenshot');
    assert.equal(shotItem.previewable, true);

    assert.ok(recordingItem);
    assert.equal(recordingItem.kind, 'screenshot');
    assert.equal(recordingItem.previewable, true);

    // Camera photo must NOT false-positive as screenshot
    assert.ok(cameraItem);
    assert.equal(cameraItem.kind, 'image');
    assert.equal(cameraItem.previewable, true);

    assert.ok(notesItem);
    assert.equal(notesItem.kind, 'document');
    assert.equal(notesItem.previewable, true);
  });

  it('POST /api/sizes computes recursive folder size accurately and hydrates browse cache', async () => {
    const res = await api('/api/sizes', {
      method: 'POST',
      body: JSON.stringify({ paths: [subFolder] }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.ok(res.json.sizes[subFolder]);
    assert.equal(res.json.sizes[subFolder].bytes, 3072);
    assert.equal(res.json.sizes[subFolder].truncated, false);
    assert.equal(res.json.sizes[subFolder].itemCount, 3); // nested dir + alpha.txt + beta.txt

    // Subsequent browse should pick up cached size
    const browseRes = await api(`/api/browse?path=${encodeURIComponent(workspaceDir)}`);
    const cachedFolder = browseRes.json.items.find((i) => i.name === 'project-old');
    assert.equal(cachedFolder.sizeReady, true);
    assert.equal(cachedFolder.sizeBytes, 3072);
  });

  it('GET /api/folder-peek returns folder sample contents', async () => {
    const res = await api(`/api/folder-peek?path=${encodeURIComponent(subFolder)}&limit=10`);
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.path, subFolder);
    assert.equal(res.json.totalEntries, 2);
    assert.equal(res.json.sample.length, 2);
    assert.equal(res.json.sample[0].name, 'nested');
    assert.equal(res.json.sample[0].isDirectory, true);
    assert.equal(res.json.sample[1].name, 'alpha.txt');
    assert.equal(res.json.sample[1].sizeBytes, 1024);
  });

  it('GET /api/preview serves text preview and supports Range requests for video', async () => {
    const textRes = await api(`/api/preview?path=${encodeURIComponent(notesFile)}`);
    assert.equal(textRes.status, 200);
    assert.match(textRes.headers.get('content-type') || '', /^text\/plain/);
    assert.match(textRes.text, /Hello Folder Review Bundler/);

    const rangeRes = await api(`/api/preview?path=${encodeURIComponent(videoFile)}`, {
      headers: { Range: 'bytes=0-9' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-9/36');
    assert.equal(rangeRes.text, '0123456789');
  });

  it('POST /api/bundle/add moves items to bundleDir, GET /api/bundle lists them, and restore moves them back', async () => {
    const addRes = await api('/api/bundle/add', {
      method: 'POST',
      body: JSON.stringify({ paths: [notesFile, subFolder] }),
    });
    assert.equal(addRes.status, 200);
    assert.equal(addRes.json.ok, true);
    assert.equal(addRes.json.bundled.length, 2);
    assert.equal(addRes.json.errors.length, 0);

    // Originals are moved out
    assert.equal(await pathExists(notesFile), false);
    assert.equal(await pathExists(subFolder), false);

    // GET /api/bundle lists both
    const bundleRes = await api('/api/bundle');
    assert.equal(bundleRes.status, 200);
    assert.equal(bundleRes.json.ok, true);
    assert.equal(bundleRes.json.totalCount, 2);
    assert.equal(bundleRes.json.activeCount, 2);

    const bundledNotes = bundleRes.json.items.find((i) => i.name === 'notes.md');
    const bundledFolder = bundleRes.json.items.find((i) => i.name === 'project-old');
    assert.ok(bundledNotes);
    assert.ok(bundledFolder);
    assert.equal(await pathExists(bundledNotes.bundledPath), true);
    assert.equal(await pathExists(bundledFolder.bundledPath), true);

    // Restore single item back to original path
    const restoreRes = await api('/api/bundle/restore', {
      method: 'POST',
      body: JSON.stringify({ id: bundledNotes.id }),
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.json.ok, true);
    assert.equal(restoreRes.json.restoredTo, notesFile);
    assert.equal(await pathExists(notesFile), true);
    assert.equal(await pathExists(bundledNotes.bundledPath), false);

    // Verify bundle now has 1 item left
    const afterRestoreOne = await api('/api/bundle');
    assert.equal(afterRestoreOne.json.totalCount, 1);

    // Restore remaining via restore-all
    const restoreAllRes = await api('/api/bundle/restore-all', { method: 'POST' });
    assert.equal(restoreAllRes.status, 200);
    assert.equal(restoreAllRes.json.ok, true);
    assert.equal(restoreAllRes.json.restored.length, 1);
    assert.equal(await pathExists(subFolder), true);
    assert.equal(await pathExists(path.join(subFolder, 'nested', 'beta.txt')), true);

    const emptyBundle = await api('/api/bundle');
    assert.equal(emptyBundle.json.totalCount, 0);
  });

  it('POST /api/keep toggles kept state and hideKept=true filters it out', async () => {
    const keepRes = await api('/api/keep', {
      method: 'POST',
      body: JSON.stringify({ path: notesFile, kept: true }),
    });
    assert.equal(keepRes.status, 200);
    assert.equal(keepRes.json.ok, true);
    assert.ok(keepRes.json.keptPaths.includes(notesFile));

    const hiddenBrowse = await api(
      `/api/browse?path=${encodeURIComponent(workspaceDir)}&hideKept=true`,
    );
    assert.equal(hiddenBrowse.status, 200);
    assert.equal(
      hiddenBrowse.json.items.some((i) => i.path === notesFile),
      false,
    );
    assert.equal(hiddenBrowse.json.stats.keptCount, 1);

    const unkeepRes = await api('/api/keep', {
      method: 'POST',
      body: JSON.stringify({ paths: [notesFile], kept: false }),
    });
    assert.equal(unkeepRes.status, 200);
    assert.equal(unkeepRes.json.keptPaths.includes(notesFile), false);

    const shownAgain = await api(
      `/api/browse?path=${encodeURIComponent(workspaceDir)}&hideKept=true`,
    );
    assert.equal(
      shownAgain.json.items.some((i) => i.path === notesFile),
      true,
    );
  });

  it('POST /api/bundle/add rejects protected paths cleanly without touching anything', async () => {
    const protectedTargets = ['/System', os.homedir(), tempBundleDir, APP_ROOT];
    for (const target of protectedTargets) {
      const res = await api('/api/bundle/add', {
        method: 'POST',
        body: JSON.stringify({ paths: [target] }),
      });
      assert.equal(res.status, 400, `Expected 400 for protected path: ${target}`);
      assert.equal(res.json.ok, false);
      assert.ok(Array.isArray(res.json.errors) && res.json.errors.length === 1);
      assert.equal(res.json.bundled.length, 0);
    }

    assert.equal(await pathExists(os.homedir()), true);
    assert.equal(await pathExists(APP_ROOT), true);
  });

  it('POST /api/settings rejects protected bundleDir, custom roots add/delete work, and bad JSON returns 400', async () => {
    const badSettings = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ bundleDir: '/System' }),
    });
    assert.equal(badSettings.status, 400);
    assert.equal(badSettings.json.ok, false);

    const addCustom = await api('/api/roots/custom', {
      method: 'POST',
      body: JSON.stringify({ path: workspaceDir }),
    });
    assert.equal(addCustom.status, 200);
    assert.ok(addCustom.json.customRoots.includes(workspaceDir));

    const delCustom = await api('/api/roots/custom', {
      method: 'DELETE',
      body: JSON.stringify({ path: workspaceDir }),
    });
    assert.equal(delCustom.status, 200);
    assert.equal(delCustom.json.customRoots.includes(workspaceDir), false);
    assert.equal(await pathExists(workspaceDir), true);

    const malformed = await fetch(`${baseUrl}/api/sizes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    assert.equal(malformed.status, 400);

    const traversal = await api('/%2e%2e/package.json');
    assert.ok(traversal.status === 403 || traversal.status === 404);
  });
});
