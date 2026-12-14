'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { URL } = require('url');

const COMMENT_MARKER = '<!-- git-syspec-action:comment -->';

const BLOCKING_STATUSES = new Set([
  'SPEC_DRIFT',
  'SPEC_MOVED',
  'SPEC_REMOVED',
  'FILTER_CHANGED',
  'CASE_MISMATCH',
  'COMMIT_ORPHANED'
]);

function mapPlatformArch(platform, arch) {
  let goOS;
  if (platform === 'linux') goOS = 'linux';
  else if (platform === 'darwin') goOS = 'darwin';
  else if (platform === 'win32') goOS = 'windows';
  else throw new Error('Unsupported OS platform: ' + platform);

  let goArch;
  if (arch === 'x64') goArch = 'amd64';
  else if (arch === 'arm64') goArch = 'arm64';
  else throw new Error('Unsupported CPU architecture: ' + arch);

  const ext = goOS === 'windows' ? 'zip' : 'tar.gz';
  const binName = goOS === 'windows' ? 'git-syspec.exe' : 'git-syspec';
  return { goOS, goArch, ext, binName };
}

function buildArchiveName(versionNoV, goOS, goArch, ext) {
  return 'git-syspec_' + versionNoV + '_' + goOS + '_' + goArch + '.' + ext;
}

function parseSha256Sums(content) {
  const map = {};
  const lines = String(content || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      map[match[2].trim()] = match[1].toLowerCase();
    }
  }
  return map;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex').toLowerCase();
}

function verifyChecksum(archivePath, archiveName, sumsContent) {
  const sums = parseSha256Sums(sumsContent);
  const expected = sums[archiveName];
  if (!expected) {
    throw new Error('Archive ' + archiveName + ' not found in SHA256SUMS');
  }
  const actual = sha256File(archivePath);
  if (actual !== expected) {
    throw new Error(
      'SHA-256 checksum mismatch for ' + archiveName +
      ': expected ' + expected + ', got ' + actual
    );
  }
  return { expected, actual };
}

function escapeCommandValue(s) {
  return String(s || '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function shortSha(s) {
  const v = String(s || '').trim();
  if (!v) return '-';
  return v.length > 10 ? v.slice(0, 10) : v;
}

function summarizeReport(envelope, failOnUnknown) {
  const data = (envelope && envelope.data) || {};
  const specs = Array.isArray(data.specs) ? data.specs : [];
  let driftCount = 0;
  let alignedCount = 0;
  let hasShallowHistory = false;

  for (let i = 0; i < specs.length; i++) {
    const item = specs[i] || {};
    const status = String(item.status || '');
    const signals = Array.isArray(item.signals) ? item.signals : [];
    if (status === 'ALIGNED') alignedCount++;
    if (BLOCKING_STATUSES.has(status) || (failOnUnknown && status === 'UNKNOWN')) {
      driftCount++;
    }
    if (status === 'SHALLOW_HISTORY' || signals.indexOf('SHALLOW_HISTORY') >= 0) {
      hasShallowHistory = true;
    }
  }

  return {
    hasBlockingDrift: Boolean(data.hasBlockingDrift),
    driftCount,
    alignedCount,
    hasShallowHistory,
    specs,
    openProposals: Array.isArray(data.openProposals) ? data.openProposals : [],
    warnings: Array.isArray(envelope && envelope.warnings) ? envelope.warnings : [],
    mode: data.mode || '',
    pinnedRef: data.pinnedRef || '-',
    resolvedCommit: data.resolvedCommit || '',
    updateAvailable: Boolean(data.updateAvailable),
    upstreamLatest: data.upstreamLatest || '',
    refDiverged: Boolean(data.refDiverged)
  };
}

function renderMarkdownReport(summary) {
  const header = summary.hasBlockingDrift
    ? 'Blocking specification drift detected'
    : 'All specifications aligned';
  const lines = [
    COMMENT_MARKER,
    '### `git-syspec` Drift Report — ' + header,
    '',
    '- **Mode:** `' + (summary.mode || '-') + '` | **Ref:** `' + summary.pinnedRef + '` | **Commit:** `' + shortSha(summary.resolvedCommit) + '`'
  ];
  if (summary.updateAvailable) {
    lines.push('- **Upstream update available:** `' + shortSha(summary.upstreamLatest) + '` (diverged=' + summary.refDiverged + ')');
  }
  lines.push('');

  if (summary.specs.length === 0) {
    lines.push('_No specifications indexed._');
  } else {
    lines.push('| Specification | Status | Expected SHA | Current SHA | Commit | Details |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (let i = 0; i < summary.specs.length; i++) {
      const sp = summary.specs[i];
      const details = [];
      if (sp.building && sp.building.assignee) details.push('by ' + sp.building.assignee);
      if (Array.isArray(sp.signals) && sp.signals.length > 0) details.push(sp.signals.join(', '));
      if (sp.toPath) details.push('-> ' + sp.toPath);
      lines.push(
        '| `' + sp.specPath + '` | `' + sp.status + '` | `' +
        shortSha(sp.expectedSha256) + '` | `' + shortSha(sp.currentSha256) + '` | `' +
        shortSha(sp.commitSha) + '` | ' + (details.length ? details.join(' | ') : '-') + ' |'
      );
    }
  }

  if (summary.openProposals.length > 0) {
    lines.push('');
    lines.push('#### Open Proposals (' + summary.openProposals.length + ')');
    for (let i = 0; i < summary.openProposals.length; i++) {
      const op = summary.openProposals[i];
      lines.push('- `' + (op.specPath || '-') + '` -> `' + op.branch + '` (' + op.source + ')');
    }
  }

  if (summary.hasBlockingDrift) {
    lines.push('');
    lines.push('> **Next step:** Run `git syspec diff --spec <specPath>`, update code, commit code first, then run `git syspec mark --spec <specPath> --commit HEAD --files-mode merge --stage` and commit `.syspec.json` separately.');
  }
  return lines.join('\n') + '\n';
}

function buildAnnotations(summary, failOnUnknown) {
  const out = [];
  if (summary.hasShallowHistory) {
    out.push('::warning title=SHALLOW_HISTORY::Shallow clone detected by git-syspec. Set `fetch-depth: 0` on `actions/checkout@v4` so commit reachability can be verified.');
  }
  if (summary.refDiverged) {
    out.push('::error file=.syspec.json,title=REF_DIVERGED::Upstream ref ' + escapeCommandValue(summary.pinnedRef) + ' diverged non-fast-forward to ' + shortSha(summary.upstreamLatest));
  }
  for (let i = 0; i < summary.warnings.length; i++) {
    const w = summary.warnings[i];
    out.push('::warning title=git-syspec ' + escapeCommandValue(w.code) + '::' + escapeCommandValue(w.message));
  }
  for (let i = 0; i < summary.specs.length; i++) {
    const sp = summary.specs[i];
    if (BLOCKING_STATUSES.has(sp.status) || (failOnUnknown && sp.status === 'UNKNOWN')) {
      out.push('::error file=.syspec.json,title=' + escapeCommandValue(sp.status) + '::' + escapeCommandValue(sp.specPath) + ' (expected=' + shortSha(sp.expectedSha256) + ' current=' + shortSha(sp.currentSha256) + ')');
    } else if (Array.isArray(sp.signals) && sp.signals.length > 0) {
      out.push('::warning file=.syspec.json,title=' + escapeCommandValue(sp.signals.join(',')) + '::' + escapeCommandValue(sp.specPath));
    }
  }
  return out;
}

function buildSpecsAuthEnv(baseEnv, specsToken, sshKeyPath) {
  const env = Object.assign({}, baseEnv, {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never'
  });
  if (specsToken) {
    const existingCount = parseInt(env.GIT_CONFIG_COUNT || '0', 10) || 0;
    const authB64 = Buffer.from('x-access-token:' + specsToken, 'utf8').toString('base64');
    env.GIT_CONFIG_COUNT = String(existingCount + 1);
    env['GIT_CONFIG_KEY_' + existingCount] = 'http.https://github.com/.extraheader';
    env['GIT_CONFIG_VALUE_' + existingCount] = 'AUTHORIZATION: basic ' + authB64;
  }
  if (sshKeyPath) {
    const safePath = sshKeyPath.replace(/\\/g, '/');
    env.GIT_SSH_COMMAND = 'ssh -i "' + safePath + '" -o StrictHostKeyChecking=accept-new -o BatchMode=yes';
  }
  return env;
}

function httpRequest(method, urlStr, headers, body, redirectsLeft) {
  const maxRedirects = typeof redirectsLeft === 'number' ? redirectsLeft : 5;
  return new Promise(function (resolve, reject) {
    const parsed = new URL(urlStr);
    const reqOpts = {
      method: method,
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      headers: Object.assign({ 'User-Agent': 'andreac998-git-syspec-action' }, headers || {})
    };
    const req = https.request(reqOpts, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        const nextHeaders = Object.assign({}, headers || {});
        // Strip Authorization header when redirecting across hosts (e.g. GitHub -> S3/CDN)
        if (new URL(nextUrl).hostname !== parsed.hostname) {
          delete nextHeaders.Authorization;
        }
        res.resume();
        httpRequest(method, nextUrl, nextHeaders, body, maxRedirects - 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function parseBool(v, defaultVal) {
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!s) return defaultVal;
  return s === 'true' || s === '1' || s === 'yes';
}

function setGitHubOutput(name, value) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile) return;
  const val = String(value);
  if (val.indexOf('\n') >= 0) {
    const delim = 'SYSPEC_EOF_' + crypto.randomBytes(8).toString('hex');
    fs.appendFileSync(outFile, name + '<<' + delim + '\n' + val + '\n' + delim + '\n', 'utf8');
  } else {
    fs.appendFileSync(outFile, name + '=' + val + '\n', 'utf8');
  }
}

function setGitHubState(name, value) {
  const stateFile = process.env.GITHUB_STATE;
  if (!stateFile) return;
  fs.appendFileSync(stateFile, name + '=' + String(value) + '\n', 'utf8');
}

function addGitHubPath(dirPath) {
  const pathFile = process.env.GITHUB_PATH;
  if (pathFile) {
    fs.appendFileSync(pathFile, dirPath + '\n', 'utf8');
  }
  process.env.PATH = dirPath + path.delimiter + (process.env.PATH || '');
}

function maskSecret(secret) {
  if (!secret) return;
  const lines = String(secret).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (ln) process.stdout.write('::add-mask::' + ln + '\n');
  }
}

module.exports = {
  COMMENT_MARKER,
  BLOCKING_STATUSES,
  mapPlatformArch,
  buildArchiveName,
  parseSha256Sums,
  sha256File,
  verifyChecksum,
  escapeCommandValue,
  shortSha,
  summarizeReport,
  renderMarkdownReport,
  buildAnnotations,
  buildSpecsAuthEnv,
  httpRequest,
  parseBool,
  setGitHubOutput,
  setGitHubState,
  addGitHubPath,
  maskSecret
};
