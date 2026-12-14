'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

for (const file of ['lib.js', 'index.js', 'post.js']) {
  fs.copyFileSync(path.join(srcDir, file), path.join(distDir, file));
}
console.log('Built dist/{lib,index,post}.js');
