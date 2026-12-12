import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { APP_ROOT, DEFAULT_BUNDLE_DIR, loadConfig, saveConfig } from '../src/backend/config.mjs';
import {
  expandHome,
  isPathInside,
  isProtectedPath,
  normalizePath,
  validateBrowsePath,
  validateBundleDir,
  validateBundleTarget,
} from '../src/backend/safety.mjs';
import {
  MANIFEST_FILENAME,
  bundleItems,
  cleanupMissingManifestEntries,
  getBundleState,
  getPathStatsFast,
  inferCategory,
  readManifest,
  restoreAll,
  restoreItem,
} from '../src/backend/bundler.mjs';

async function exists(targetPath) {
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

describe('config, safety, and bundler engine', () => {
  let tempRoot;
  let workspaceDir;
  let bundleDir;

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tidystage-test-'));
    workspaceDir = path.join(tempRoot, 'workspace');
    bundleDir = path.join(tempRoot, 'Review_Before_Delete');
    await fs.mkdir(workspaceDir, { recursive: true });
  });

  after(async () => {
    if (tempRoot && tempRoot.startsWith(os.tmpdir())) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  describe('config.mjs', () => {
    it('returns defaults when missing or corrupt and persists atomically', async () => {
      const cfgPath = path.join(tempRoot, 'data', 'config.json');

      const missingCfg = await loadConfig(cfgPath);
      assert.equal(missingCfg.bundleDir, DEFAULT_BUNDLE_DIR);
      assert.deepEqual(missingCfg.customRoots, []);
      assert.deepEqual(missingCfg.keptPaths, []);
      assert.equal(missingCfg.showHidden, false);

      const saved = await saveConfig(
        {
          bundleDir,
          customRoots: [workspaceDir, workspaceDir],
          keptPaths: [path.join(workspaceDir, 'keep.txt')],
          showHidden: true,
        },
        cfgPath
      );

      assert.equal(saved.bundleDir, bundleDir);
      assert.deepEqual(saved.customRoots, [workspaceDir]);
      assert.equal(saved.showHidden, true);

      const reloaded = await loadConfig(cfgPath);
      assert.deepEqual(reloaded, saved);

      // Corrupt JSON falls back gracefully to defaults
      await fs.writeFile(cfgPath, '{ invalid json !!!', 'utf8');
      const recovered = await loadConfig(cfgPath);
      assert.equal(recovered.bundleDir, DEFAULT_BUNDLE_DIR);
      assert.equal(recovered.showHidden, false);
    });
  });

  describe('safety.mjs', () => {
    it('expands home and enforces exact path boundaries in isPathInside', () => {
      assert.equal(expandHome('~'), os.homedir());
      assert.equal(expandHome('~/Desktop/test.txt'), path.join(os.homedir(), 'Desktop', 'test.txt'));
      assert.equal(
        normalizePath('~/Desktop/../Desktop/a.txt'),
        path.join(os.homedir(), 'Desktop', 'a.txt')
      );

      assert.equal(isPathInside('/a/b', '/a'), true);
      assert.equal(isPathInside('/a/bc', '/a/b'), false);
      assert.equal(isPathInside('/a', '/a'), true);
      assert.equal(isPathInside('/a/b/..weird', '/a/b'), true);
      assert.equal(isPathInside('/a', '/a/b'), false);
      assert.equal(isPathInside('', '/a'), false);
    });

    it('strictly rejects protected system, sensitive home, bundle, and app paths', () => {
      const home = os.homedir();
      const protectedCases = [
        '',
        null,
        '/tmp/bad\0path',
        '/',
        '/System',
        '/System/Library/CoreServices',
        '/Library',
        '/Applications',
        '/usr/bin',
        '/etc/hosts',
        '/var',
        '/var/log',
        '/private',
        '/private/etc',
        '/Volumes',
        '/Users',
        '~',
        home,
        path.join(home, 'Desktop'),
        path.join(home, 'Downloads'),
        path.join(home, 'Documents'),
        path.join(home, 'Pictures'),
        path.join(home, 'Movies'),
        path.join(home, 'Music'),
        path.join(home, 'Library'),
        path.join(home, 'Library', 'Preferences'),
        path.join(home, '.ssh'),
        path.join(home, '.ssh', 'id_ed25519'),
        path.join(home, '.gnupg'),
        path.join(home, '.aws'),
        path.join(home, '.Trash'),
        path.join(home, '.zshrc'),
        path.join(home, '.gitconfig'),
        path.join(home, '.kube'),
        path.join(home, '.docker'),
        bundleDir,
        path.join(bundleDir, 'Screenshots', 'shot.png'),
        tempRoot, // ancestor of bundleDir
        APP_ROOT,
        path.join(APP_ROOT, 'src', 'backend', 'bundler.mjs'),
      ];

      for (const candidate of protectedCases) {
        const res = isProtectedPath(candidate, { bundleDir, appRoot: APP_ROOT });
        assert.equal(res.protected, true, `Expected protected=true for: ${String(candidate)}`);
        assert.ok(typeof res.reason === 'string' && res.reason.length > 0);

        const targetCheck = validateBundleTarget(candidate, { bundleDir, appRoot: APP_ROOT });
        assert.equal(
          targetCheck.ok,
          false,
          `Expected validateBundleTarget ok=false for: ${String(candidate)}`
        );
      }
    });

    it('allows bundling items inside standard home folders and temp workspaces', () => {
      const home = os.homedir();
      const allowedCases = [
        path.join(home, 'Desktop', 'old-screenshot.png'),
        path.join(home, 'Downloads', 'invoice.pdf'),
        path.join(home, 'Documents', 'draft.docx'),
        path.join(workspaceDir, 'sample.txt'),
      ];

      for (const candidate of allowedCases) {
        const check = validateBundleTarget(candidate, { bundleDir, appRoot: APP_ROOT });
        assert.equal(check.ok, true, `Expected allowed for ${candidate}, got: ${check.reason}`);
      }
    });

    it('validates browse paths and candidate bundle directories properly', () => {
      assert.equal(validateBrowsePath('~').ok, true);
      assert.equal(validateBrowsePath('~/Downloads').ok, true);
      assert.equal(validateBrowsePath('/Volumes').ok, true);
      assert.equal(validateBrowsePath('/tmp').ok, true);
      assert.equal(validateBrowsePath(workspaceDir).ok, true);
      assert.equal(validateBrowsePath('/System').ok, false);
      assert.equal(validateBrowsePath('/etc').ok, false);
      assert.equal(validateBrowsePath('').ok, false);
      assert.equal(validateBrowsePath('/tmp/bad\0').ok, false);

      assert.equal(validateBundleDir('~/Desktop/Review_Before_Delete').ok, true);
      assert.equal(validateBundleDir(bundleDir).ok, true);
      assert.equal(validateBundleDir('~').ok, false);
      assert.equal(validateBundleDir('~/Desktop').ok, false);
      assert.equal(validateBundleDir('~/Downloads').ok, false);
      assert.equal(validateBundleDir('~/Documents').ok, false);
      assert.equal(validateBundleDir('/System/Review').ok, false);
      assert.equal(validateBundleDir(APP_ROOT).ok, false);
      assert.equal(validateBundleDir(path.join(APP_ROOT, 'sub')).ok, false);
    });
  });

  describe('bundler.mjs', () => {
    it('infers categories accurately for screenshots, home dirs, hints, and other', () => {
      const home = os.homedir();
      assert.equal(inferCategory(path.join(home, 'Desktop', 'Screenshot 2026-01-01.png')), 'Screenshots');
      assert.equal(inferCategory(path.join(home, 'Desktop', 'Screen Shot 2026-01-01.png')), 'Screenshots');
      assert.equal(inferCategory(path.join(home, 'Downloads', 'CleanShot 2026.png')), 'Screenshots');
      assert.equal(inferCategory(path.join(workspaceDir, 'Screenshots', 'img.png')), 'Screenshots');
      assert.equal(inferCategory(path.join(home, 'Desktop', 'notes.txt')), 'Desktop');
      assert.equal(inferCategory(path.join(home, 'Downloads', 'archive.zip')), 'Downloads');
      assert.equal(inferCategory(path.join(home, 'Documents', 'cv.pdf')), 'Documents');
      assert.equal(inferCategory(path.join(workspaceDir, 'random.bin')), 'Other');
      assert.equal(inferCategory(path.join(workspaceDir, 'random.bin'), 'Movies'), 'Movies');
    });

    it('handles symlink loops safely in getPathStatsFast', async () => {
      const loopDir = path.join(workspaceDir, 'symlink-loop-test');
      await fs.mkdir(loopDir, { recursive: true });
      await fs.writeFile(path.join(loopDir, 'hello.txt'), '12345', 'utf8');
      await fs.symlink(loopDir, path.join(loopDir, 'self-link'), process.platform === 'win32' ? 'junction' : 'dir');

      const stats = await getPathStatsFast(loopDir);
      assert.equal(stats.truncated, false);
      assert.equal(stats.itemCount, 2);
      assert.ok(stats.bytes >= 5);

      await fs.rm(loopDir, { recursive: true, force: true });
    });

    it('bundles single file, nested folder, and screenshot with manifest and README, and rejects protected paths', async () => {
      const singleFile = path.join(workspaceDir, 'draft.txt');
      await fs.writeFile(singleFile, 'hello world', 'utf8');

      const nestedDir = path.join(workspaceDir, 'old-project');
      await fs.mkdir(path.join(nestedDir, 'sub'), { recursive: true });
      await fs.writeFile(path.join(nestedDir, 'README.md'), '# Old Project', 'utf8');
      await fs.writeFile(path.join(nestedDir, 'sub', 'data.json'), '{"ok":true}', 'utf8');

      const screenshotFile = path.join(workspaceDir, 'Screenshot 2026-12-11 at 10.00.00.png');
      await fs.writeFile(screenshotFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

      const result = await bundleItems(
        [singleFile, nestedDir, screenshotFile, '/System', path.join(os.homedir(), 'Desktop')],
        { bundleDir, appRoot: APP_ROOT }
      );

      assert.equal(result.bundled.length, 3);
      assert.equal(result.errors.length, 2);

      // Originals moved away
      assert.equal(await exists(singleFile), false);
      assert.equal(await exists(nestedDir), false);
      assert.equal(await exists(screenshotFile), false);

      // Manifest and README created
      assert.equal(await exists(path.join(bundleDir, MANIFEST_FILENAME)), true);
      assert.equal(await exists(path.join(bundleDir, 'README_BEFORE_DELETING.txt')), true);

      // Categorized subfolders
      const bundledSingle = result.bundled.find((b) => b.name === 'draft.txt');
      const bundledFolder = result.bundled.find((b) => b.name === 'old-project');
      const bundledShot = result.bundled.find((b) => b.name.startsWith('Screenshot'));

      assert.equal(bundledSingle.category, 'Other');
      assert.equal(bundledSingle.isDirectory, false);
      assert.equal(bundledSingle.extension, '.txt');
      assert.equal(await fs.readFile(bundledSingle.bundledPath, 'utf8'), 'hello world');

      assert.equal(bundledFolder.category, 'Other');
      assert.equal(bundledFolder.isDirectory, true);
      assert.equal(bundledFolder.extension, '');
      assert.equal(
        await fs.readFile(path.join(bundledFolder.bundledPath, 'sub', 'data.json'), 'utf8'),
        '{"ok":true}'
      );

      assert.equal(bundledShot.category, 'Screenshots');
      assert.equal(bundledShot.extension, '.png');
      assert.equal(await exists(bundledShot.bundledPath), true);

      // State checks
      assert.equal(result.state.exists, true);
      assert.equal(result.state.totalCount, 3);
      assert.equal(result.state.activeCount, 3);
      assert.equal(result.state.externalDeletedCount, 0);
      assert.equal(result.state.categories.Other, 2);
      assert.equal(result.state.categories.Screenshots, 1);
      assert.ok(result.state.totalBytes > 0);
    });

    it('never overwrites when bundling two files or folders with identical names', async () => {
      const dirA = path.join(workspaceDir, 'srcA');
      const dirB = path.join(workspaceDir, 'srcB');
      await fs.mkdir(dirA, { recursive: true });
      await fs.mkdir(dirB, { recursive: true });

      const fileA = path.join(dirA, 'duplicate.txt');
      const fileB = path.join(dirB, 'duplicate.txt');
      await fs.writeFile(fileA, 'content from A', 'utf8');
      await fs.writeFile(fileB, 'content from B', 'utf8');

      const folderA = path.join(dirA, 'same-dir');
      const folderB = path.join(dirB, 'same-dir');
      await fs.mkdir(folderA, { recursive: true });
      await fs.mkdir(folderB, { recursive: true });
      await fs.writeFile(path.join(folderA, 'id.txt'), 'folder A', 'utf8');
      await fs.writeFile(path.join(folderB, 'id.txt'), 'folder B', 'utf8');

      const res = await bundleItems([fileA, fileB, folderA, folderB], {
        bundleDir,
        appRoot: APP_ROOT,
      });

      assert.equal(res.errors.length, 0);
      assert.equal(res.bundled.length, 4);

      const [bFileA, bFileB, bFolderA, bFolderB] = res.bundled;
      assert.equal(path.basename(bFileA.bundledPath), 'duplicate.txt');
      assert.equal(path.basename(bFileB.bundledPath), 'duplicate (2).txt');
      assert.equal(await fs.readFile(bFileA.bundledPath, 'utf8'), 'content from A');
      assert.equal(await fs.readFile(bFileB.bundledPath, 'utf8'), 'content from B');

      assert.equal(path.basename(bFolderA.bundledPath), 'same-dir');
      assert.equal(path.basename(bFolderB.bundledPath), 'same-dir (2)');
      assert.equal(await fs.readFile(path.join(bFolderA.bundledPath, 'id.txt'), 'utf8'), 'folder A');
      assert.equal(await fs.readFile(path.join(bFolderB.bundledPath, 'id.txt'), 'utf8'), 'folder B');
    });

    it('restores a single item cleanly and handles restore collisions without overwriting', async () => {
      const stateBefore = await getBundleState(bundleDir);
      const draftEntry = stateBefore.items.find((i) => i.name === 'draft.txt');
      const shotEntry = stateBefore.items.find((i) => i.category === 'Screenshots');
      assert.ok(draftEntry);
      assert.ok(shotEntry);

      // 1-click restore with no collision
      const restoredShot = await restoreItem(shotEntry.id, { bundleDir });
      assert.equal(restoredShot.restoredTo, shotEntry.originalPath);
      assert.equal(restoredShot.renamedDueToCollision, false);
      assert.equal(await exists(shotEntry.originalPath), true);
      assert.equal(await exists(shotEntry.bundledPath), false);
      // Empty Screenshots category folder cleaned up
      assert.equal(await exists(path.join(bundleDir, 'Screenshots')), false);

      // Create a new file at draft.txt's original location to trigger restore collision
      await fs.writeFile(draftEntry.originalPath, 'brand new draft', 'utf8');

      const restoredDraft = await restoreItem(draftEntry.id, { bundleDir });
      assert.equal(restoredDraft.renamedDueToCollision, true);
      assert.equal(
        restoredDraft.restoredTo,
        path.join(path.dirname(draftEntry.originalPath), 'draft (restored).txt')
      );
      // Brand new file untouched!
      assert.equal(await fs.readFile(draftEntry.originalPath, 'utf8'), 'brand new draft');
      // Restored file has original contents!
      assert.equal(await fs.readFile(restoredDraft.restoredTo, 'utf8'), 'hello world');

      // Test second restore collision produces "(restored 2)"
      const secondTestFile = path.join(workspaceDir, 'collision-check.txt');
      await fs.writeFile(secondTestFile, 'v1', 'utf8');
      const b1 = await bundleItems([secondTestFile], { bundleDir, appRoot: APP_ROOT });
      await fs.writeFile(secondTestFile, 'v2', 'utf8');
      await fs.writeFile(path.join(workspaceDir, 'collision-check (restored).txt'), 'v1.5', 'utf8');

      const r2 = await restoreItem(b1.bundled[0].id, { bundleDir });
      assert.equal(r2.renamedDueToCollision, true);
      assert.equal(r2.restoredTo, path.join(workspaceDir, 'collision-check (restored 2).txt'));
      assert.equal(await fs.readFile(secondTestFile, 'utf8'), 'v2');
      assert.equal(
        await fs.readFile(path.join(workspaceDir, 'collision-check (restored).txt'), 'utf8'),
        'v1.5'
      );
      assert.equal(await fs.readFile(r2.restoredTo, 'utf8'), 'v1');
    });

    it('detects external manual deletions and cleans only missing manifest rows', async () => {
      const extFile = path.join(workspaceDir, 'manual-delete-me.txt');
      await fs.writeFile(extFile, 'delete me manually in finder', 'utf8');

      const bundled = await bundleItems([extFile], { bundleDir, appRoot: APP_ROOT });
      const entry = bundled.bundled[0];
      assert.ok(entry);

      // Simulate user manually deleting the staged file inside the temp bundle folder
      await fs.unlink(entry.bundledPath);

      const state = await getBundleState(bundleDir);
      assert.equal(state.externalDeletedCount, 1);
      const missingItem = state.items.find((i) => i.id === entry.id);
      assert.equal(missingItem.existsInBundle, false);

      // Attempting to restore a manually deleted file throws cleanly
      await assert.rejects(() => restoreItem(entry.id, { bundleDir }), /no longer exists/i);

      const activeBeforeCleanup = state.activeCount;
      const cleanupResult = await cleanupMissingManifestEntries({ bundleDir });
      assert.equal(cleanupResult.removedCount, 1);
      assert.equal(cleanupResult.state.externalDeletedCount, 0);
      assert.equal(cleanupResult.state.activeCount, activeBeforeCleanup);

      // Verify manifest on disk no longer contains the deleted entry
      const manifest = await readManifest(bundleDir);
      assert.equal(manifest.items.some((i) => i.id === entry.id), false);
    });

    it('restoreAll restores every remaining active item cleanly', async () => {
      const beforeAll = await getBundleState(bundleDir);
      assert.ok(beforeAll.activeCount > 0);

      const res = await restoreAll({ bundleDir });
      assert.equal(res.errors.length, 0);
      assert.equal(res.restored.length, beforeAll.activeCount);
      assert.equal(res.state.activeCount, 0);
      assert.equal(res.state.totalCount, 0);
      assert.equal(res.state.totalBytes, 0);

      // Confirm every restored item exists at its restoredTo location
      for (const item of res.restored) {
        assert.equal(await exists(item.restoredTo), true);
      }
    });
  });
});
