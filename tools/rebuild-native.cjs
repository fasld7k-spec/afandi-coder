'use strict';

const { existsSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { rebuild } = require('@electron/rebuild');
const { version: electronVersion } = require('electron/package.json');

const buildPath = resolve(__dirname, '..');
const ptyPackage = dirname(require.resolve('node-pty/package.json'));
const prebuildPath = join(ptyPackage, 'prebuilds', `win32-${process.arch}`);
const hasWindowsPty = process.platform === 'win32'
  && process.env.npm_config_build_from_source !== 'true'
  && ['pty.node', 'conpty.node', 'conpty_console_list.node'].every((name) => existsSync(join(prebuildPath, name)));

// node-pty ships Windows Node-API binaries that Electron can load directly.
// Forcing their rebuild unnecessarily requires Spectre-enabled MSVC libraries.
// better-sqlite3 still needs the per-Electron ABI build.
rebuild({ buildPath, electronVersion, force: true, ...(hasWindowsPty ? { onlyModules: ['better-sqlite3'] } : {}) })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
