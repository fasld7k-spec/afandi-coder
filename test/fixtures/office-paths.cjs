'use strict';

const path = require('node:path');
const loadTs = require('../load-ts.cjs');

module.exports = function registerOfficePaths(userData) {
  const { setOfficePaths } = loadTs('src/core/paths.ts');
  const root = path.resolve(__dirname, '../..');
  setOfficePaths({
    userData: () => userData,
    bundled: (name) => name === 'kg-core.cjs'
      ? path.join(root, 'src', 'main', name)
      : path.join(root, 'resources', name)
  });
};
