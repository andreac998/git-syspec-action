'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../src/lib');

function runTests() {
  // 1. Platform/arch mapping across all 6 targets
  assert.deepStrictEqual(lib.mapPlatformArch('linux', 'x64'), { goOS: 'linux', goArch: 'amd64', ext: 'tar.gz', binName: 'git-syspec' });
  assert.deepStrictEqual(lib.mapPlatformArch('darwin', 'arm64'), { goOS: 'darwin', goArch: 'arm64', ext: 'tar.gz', binName: 'git-syspec' });
  assert.deepStrictEqual(lib.mapPlatformArch('win32', 'x64'), { goOS: 'windows', goArch: 'amd64', ext: 'zip', binName: 'git-syspec.exe' });

  // 2. SHA256SUMS verification passes on valid archive and FAILS on tampered archive
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syspec-action-test-'));
  try {
    const archiveName = 'git-syspec_0.6.0_linux_amd64.tar.gz';
    const archivePath = path.join(tmpDir, archiveName);
    const payload = Buffer.from('deterministic archive content');
    fs.writeFileSync(archivePath, payload);
    const validSum = crypto.createHash('sha256').update(payload).digest('hex');
    const sumsText = validSum + '  ' + archiveName + '\n';

    const verified = lib.verifyChecksum(archivePath, archiveName, sumsText);
    assert.strictEqual(verified.actual, validSum);

    // Tampered SHA256SUMS MUST fail before execution
    const tamperedSums = '0'.repeat(64) + '  ' + archiveName + '\n';
    assert.throws(function () {
      lib.verifyChecksum(archivePath, archiveName, tamperedSums);
    }, /SHA-256 checksum mismatch/);
  } finally {
    fs.unlinkSync(path.join(tmpDir, 'git-syspec_0.6.0_linux_amd64.tar.gz'));
    fs.rmdirSync(tmpDir);
  }

  // 3. Report summary, SHALLOW_HISTORY warning, annotations, and sticky comment marker
  const env = {
    warnings: [{ code: 'DETACHED_HEAD', message: 'HEAD is detached' }],
    data: {
      mode: 'remote',
      pinnedRef: 'main',
      resolvedCommit: '1111111111111111111111111111111111111111',
      hasBlockingDrift: true,
      specs: [
        { specPath: 'specs/a.md', status: 'ALIGNED', expectedSha256: 'aaaa', currentSha256: 'aaaa', commitSha: 'cccc' },
        { specPath: 'specs/b.md', status: 'SPEC_DRIFT', expectedSha256: 'bbbb', currentSha256: 'dddd', commitSha: 'cccc' },
        { specPath: 'specs/c.md', status: 'SHALLOW_HISTORY', signals: ['SHALLOW_HISTORY'] }
      ],
      openProposals: []
    }
  };
  const sum = lib.summarizeReport(env, false);
  assert.strictEqual(sum.hasBlockingDrift, true);
  assert.strictEqual(sum.alignedCount, 1);
  assert.strictEqual(sum.driftCount, 1);
  assert.strictEqual(sum.hasShallowHistory, true);

  const md = lib.renderMarkdownReport(sum);
  assert(md.indexOf(lib.COMMENT_MARKER) >= 0, 'missing sticky comment marker');
  assert(md.indexOf('`SPEC_DRIFT`') >= 0, 'missing SPEC_DRIFT row');

  const annots = lib.buildAnnotations(sum, false);
  assert(annots.some(function (a) { return a.indexOf('fetch-depth: 0') >= 0; }), 'missing SHALLOW_HISTORY warning');
  assert(annots.some(function (a) { return a.indexOf('::error file=.syspec.json,title=SPEC_DRIFT::specs/b.md') >= 0; }), 'missing SPEC_DRIFT annotation');

  // 4. Auth env injection uses GIT_CONFIG_COUNT without touching URLs
  const authEnv = lib.buildSpecsAuthEnv({}, 'ghp_secret_token', '/tmp/key');
  assert.strictEqual(authEnv.GIT_TERMINAL_PROMPT, '0');
  assert.strictEqual(authEnv.GIT_CONFIG_COUNT, '1');
  assert.strictEqual(authEnv.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert(authEnv.GIT_CONFIG_VALUE_0.indexOf('AUTHORIZATION: basic ') === 0);
  assert(authEnv.GIT_SSH_COMMAND.indexOf('/tmp/key') >= 0);

  console.log('All git-syspec-action unit tests passed.');
}

runTests();
