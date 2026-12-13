'use strict';

/**
 * The rename to "Afandi Coder" must never move the owner's data.
 *
 * Electron names the userData folder after package.json (productName, else
 * name). Every install so far keeps its config, stores and logs in
 * %APPDATA%\munder-difflin. These tests pin that: the folder name, the
 * package name Electron falls back to, no productName in package.json, and the
 * pin running first in the main process.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const { USER_DATA_DIR_NAME, pinnedUserDataPath, shouldPinUserData } = loadTs('src/main/userDataFolder.ts');

test('the userData folder stays munder-difflin', () => {
  assert.equal(USER_DATA_DIR_NAME, 'munder-difflin');
  const appData = path.join('C:', 'Users', 'someone', 'AppData', 'Roaming');
  assert.equal(pinnedUserDataPath(appData), path.join(appData, 'munder-difflin'));
});

test('the pin yields only to an explicit --user-data-dir', () => {
  assert.equal(shouldPinUserData(false), true);
  assert.equal(shouldPinUserData(true), false);
});

test('package.json keeps the name Electron derives the folder from, and no productName', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'munder-difflin');
  assert.equal(pkg.productName, undefined, 'a productName here would move userData to a new folder');
});

test('the pin is set in electronPaths, the first import of main', () => {
  const index = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
  const firstImport = index.split('\n').find((l) => /^import\s/.test(l));
  assert.equal(firstImport.trim(), "import './electronPaths';");
  const paths = fs.readFileSync(path.join(root, 'src', 'main', 'electronPaths.ts'), 'utf8');
  assert.match(paths, /app\.setPath\('userData', pinnedUserDataPath\(app\.getPath\('appData'\)\)\)/);
});

test('the installer keeps the old appId and shows the new name', () => {
  const cfg = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  assert.match(cfg, /^appId: local\.sayedafandi\.munderdifflin$/m);
  assert.match(cfg, /^productName: Afandi Coder$/m);
  assert.match(cfg, /artifactName: Afandi-Coder-\$\{version\}-win-x64-setup\.exe/);
  assert.match(cfg, /- munderdifflin$/m, 'the munderdifflin:// link scheme stays');
});

test('the shared bin folder under appData keeps its old name', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'main', 'hiveServices.ts'), 'utf8');
  assert.match(src, /join\(app\.getPath\('appData'\), 'munder-difflin', 'shared', 'bin'\)/);
});
