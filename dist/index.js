'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const lib = require('./lib');

function getInput(name, defaultVal) {
  const key = 'INPUT_' + name.replace(/ /g, '_').toUpperCase();
  const val = process.env[key];
  if (val === undefined || val === null || val === '') return defaultVal || '';
  return val.trim();
}

async function resolveReleaseTag(requestedVersion, githubToken) {
  if (requestedVersion && requestedVersion !== 'latest') {
    return requestedVersion.startsWith('v') ? requestedVersion : 'v' + requestedVersion;
  }
  const headers = { Accept: 'application/vnd.github+json' };
  if (githubToken) headers.Authorization = 'Bearer ' + githubToken;
  const res = await lib.httpRequest('GET', 'https://api.github.com/repos/andreac998/Git-SySpec/releases/latest', headers);
  if (res.statusCode !== 200) {
    throw new Error('Failed resolving latest git-syspec release (HTTP ' + res.statusCode + ')');
  }
  const parsed = JSON.parse(res.body.toString('utf8'));
  if (!parsed.tag_name) throw new Error('GitHub latest release response missing tag_name');
  return parsed.tag_name;
}

function extractArchive(archivePath, destDir, ext) {
  fs.mkdirSync(destDir, { recursive: true });
  if (ext === 'zip') {
    if (process.platform === 'win32') {
      execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Expand-Archive -LiteralPath "' + archivePath.replace(/"/g, '""') + '" -DestinationPath "' + destDir.replace(/"/g, '""') + '" -Force'
      ], { stdio: 'inherit' });
    } else {
      execFileSync('unzip', ['-oq', archivePath, '-d', destDir], { stdio: 'inherit' });
    }
  } else {
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir], { stdio: 'inherit' });
  }
}

async function ensureBinary(versionInput, githubToken) {
  const { goOS, goArch, ext, binName } = lib.mapPlatformArch(process.platform, process.arch);
  const tag = await resolveReleaseTag(versionInput, githubToken);
  const versionNoV = tag.replace(/^v/, '');

  const cacheRoot = process.env.RUNNER_TOOL_CACHE || path.join(os.tmpdir(), 'git-syspec-tool-cache');
  const cacheDir = path.join(cacheRoot, 'git-syspec', versionNoV, goArch);
  const cachedBin = path.join(cacheDir, binName);
  if (fs.existsSync(cachedBin)) {
    lib.addGitHubPath(cacheDir);
    return cachedBin;
  }

  const archiveName = lib.buildArchiveName(versionNoV, goOS, goArch, ext);
  const baseUrl = 'https://github.com/andreac998/Git-SySpec/releases/download/' + encodeURIComponent(tag);
  const headers = githubToken ? { Authorization: 'Bearer ' + githubToken } : {};

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-syspec-dl-'));
  try {
    const archivePath = path.join(tmpDir, archiveName);
    const [archRes, sumRes] = await Promise.all([
      lib.httpRequest('GET', baseUrl + '/' + archiveName, headers),
      lib.httpRequest('GET', baseUrl + '/SHA256SUMS', headers)
    ]);
    if (archRes.statusCode !== 200) {
      throw new Error('Failed downloading ' + archiveName + ' (HTTP ' + archRes.statusCode + ')');
    }
    if (sumRes.statusCode !== 200) {
      throw new Error('Failed downloading SHA256SUMS for ' + tag + ' (HTTP ' + sumRes.statusCode + ')');
    }
    fs.writeFileSync(archivePath, archRes.body);
    lib.verifyChecksum(archivePath, archiveName, sumRes.body.toString('utf8'));

    extractArchive(archivePath, cacheDir, ext);
    if (!fs.existsSync(cachedBin)) {
      throw new Error('Extracted archive did not contain expected binary ' + binName);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(cachedBin, 0o755);
    }
    lib.addGitHubPath(cacheDir);
    return cachedBin;
  } finally {
    fs.rmSync ? fs.rmSync(tmpDir, { recursive: true, force: true }) : null;
  }
}

async function upsertPRComment(markdownBody, githubToken, mode) {
  if (mode === 'never') return;
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const eventPath = process.env.GITHUB_EVENT_PATH || '';
  const repoFull = process.env.GITHUB_REPOSITORY || '';
  if (!githubToken || !repoFull || !eventPath || !fs.existsSync(eventPath)) return;
  if (mode === 'auto' && eventName !== 'pull_request' && eventName !== 'pull_request_target') return;

  let prNumber = null;
  try {
    const ev = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
    prNumber = ev.pull_request && ev.pull_request.number ? ev.pull_request.number : (ev.number || null);
  } catch (e) {
    return;
  }
  if (!prNumber) return;

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + githubToken,
    'Content-Type': 'application/json'
  };
  const listUrl = 'https://api.github.com/repos/' + repoFull + '/issues/' + prNumber + '/comments?per_page=100';
  try {
    const listRes = await lib.httpRequest('GET', listUrl, headers);
    if (listRes.statusCode === 403 || listRes.statusCode === 401) {
      process.stdout.write('::notice::Skipping sticky PR comment due to read-only token permissions (e.g. fork PR).\n');
      return;
    }
    if (listRes.statusCode !== 200) return;

    const comments = JSON.parse(listRes.body.toString('utf8'));
    let existingId = null;
    for (let i = 0; i < comments.length; i++) {
      if (comments[i] && typeof comments[i].body === 'string' && comments[i].body.indexOf(lib.COMMENT_MARKER) >= 0) {
        existingId = comments[i].id;
        break;
      }
    }

    const payload = JSON.stringify({ body: markdownBody });
    const writeRes = existingId
      ? await lib.httpRequest('PATCH', 'https://api.github.com/repos/' + repoFull + '/issues/comments/' + existingId, headers, payload)
      : await lib.httpRequest('POST', 'https://api.github.com/repos/' + repoFull + '/issues/' + prNumber + '/comments', headers, payload);

    if (writeRes.statusCode === 403 || writeRes.statusCode === 401) {
      process.stdout.write('::notice::Unable to write sticky PR comment (insufficient pull-requests: write permission); drift status preserved.\n');
    }
  } catch (err) {
    process.stdout.write('::notice::Sticky PR comment skipped: ' + err.message + '\n');
  }
}

async function run() {
  const versionInput = getInput('version', 'latest');
  const workingDir = getInput('working-directory', '.');
  const doFetch = lib.parseBool(getInput('fetch', 'true'), true);
  const failOnDrift = lib.parseBool(getInput('fail-on-drift', 'true'), true);
  const failOnUnknown = lib.parseBool(getInput('fail-on-unknown', 'false'), false);
  const strictHeuristics = lib.parseBool(getInput('strict-heuristics', 'false'), false);
  const timeoutSec = getInput('timeout', '60');
  const specsToken = getInput('specs-token', '');
  const specsSshKey = getInput('specs-ssh-key', '');
  const commentPr = getInput('comment-pr', 'auto').toLowerCase();
  const jobSummary = lib.parseBool(getInput('job-summary', 'true'), true);
  const annotations = lib.parseBool(getInput('annotations', 'true'), true);
  const githubToken = getInput('github-token', process.env.GITHUB_TOKEN || '');

  lib.maskSecret(specsToken);
  lib.maskSecret(specsSshKey);

  let sshKeyPath = '';
  if (specsSshKey) {
    const tempBase = process.env.RUNNER_TEMP || os.tmpdir();
    sshKeyPath = path.join(tempBase, 'syspec-ssh-' + crypto.randomBytes(8).toString('hex') + '.key');
    fs.writeFileSync(sshKeyPath, specsSshKey.trim() + '\n', { mode: 0o600 });
    lib.setGitHubState('SSH_KEY_PATH', sshKeyPath);
  }

  const binPath = await ensureBinary(versionInput, githubToken);

  const args = ['drift', '--json'];
  if (doFetch) args.push('--fetch');
  if (failOnDrift) args.push('--fail-on-drift');
  if (failOnUnknown) args.push('--fail-on-unknown');
  if (strictHeuristics) args.push('--strict-heuristics');
  if (timeoutSec) args.push('--timeout', timeoutSec);

  const runEnv = lib.buildSpecsAuthEnv(process.env, specsToken, sshKeyPath);
  const result = spawnSync(binPath, args, {
    cwd: path.resolve(workingDir),
    env: runEnv,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });

  const exitCode = typeof result.status === 'number' ? result.status : 1;
  const stdoutText = (result.stdout || '').trim();
  const stderrText = (result.stderr || '').trim();
  if (stderrText) process.stderr.write(stderrText + '\n');

  let envelope = null;
  if (stdoutText) {
    try {
      envelope = JSON.parse(stdoutText);
    } catch (e) {
      throw new Error('git-syspec returned non-JSON stdout: ' + stdoutText.slice(0, 400));
    }
  }

  const summary = lib.summarizeReport(envelope || {}, failOnUnknown);
  lib.setGitHubOutput('has-blocking-drift', summary.hasBlockingDrift ? 'true' : 'false');
  lib.setGitHubOutput('exit-code', String(exitCode));
  lib.setGitHubOutput('drift-count', String(summary.driftCount));
  lib.setGitHubOutput('aligned-count', String(summary.alignedCount));

  if (stdoutText.length > 512 * 1024) {
    const reportPath = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'syspec-drift-report.json');
    fs.writeFileSync(reportPath, stdoutText, 'utf8');
    lib.setGitHubOutput('report-json', reportPath);
  } else {
    lib.setGitHubOutput('report-json', stdoutText || '{}');
  }

  const markdown = lib.renderMarkdownReport(summary);
  if (jobSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n', 'utf8');
  }

  if (annotations) {
    const lines = lib.buildAnnotations(summary, failOnUnknown);
    for (let i = 0; i < lines.length; i++) {
      process.stdout.write(lines[i] + '\n');
    }
  }

  await upsertPRComment(markdown, githubToken, commentPr);

  if (exitCode !== 0) {
    if (envelope && envelope.error && envelope.error.message) {
      process.stdout.write('::error title=' + lib.escapeCommandValue(envelope.error.code || 'ERROR') + '::' + lib.escapeCommandValue(envelope.error.message) + '\n');
    }
    process.exitCode = exitCode;
  }
}

run().catch(function (err) {
  process.stdout.write('::error::' + lib.escapeCommandValue(err && err.message ? err.message : String(err)) + '\n');
  process.exitCode = 1;
});
