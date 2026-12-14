'use strict';

const fs = require('fs');

const keyPath = process.env.STATE_SSH_KEY_PATH || '';
if (keyPath && fs.existsSync(keyPath)) {
  try {
    fs.unlinkSync(keyPath);
  } catch (e) {
    process.stderr.write('git-syspec-action post cleanup warning: ' + e.message + '\n');
  }
}
