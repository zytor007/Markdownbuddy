import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, test } from 'node:test';

import {
  UPDATER_ARTIFACTS,
  parseSha256Sums,
  verifyReleaseEvidence,
} from './check-release-evidence.mjs';
import { REPO_ROOT } from './check-release-manifests.mjs';

const VERSION = '0.1.0';
const REPOSITORY = 'owner/repo';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

const temporaryRoots = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(signedVersion = VERSION) {
  const root = mkdtempSync(join(tmpdir(), 'markdownbuddy-release-evidence-'));
  temporaryRoots.push(root);
  const artifacts = join(root, 'dist');
  const meta = join(root, 'release-meta');
  mkdirSync(artifacts, { recursive: true });
  mkdirSync(join(meta, 'scoop'), { recursive: true });
  mkdirSync(join(meta, 'winget'), { recursive: true });

  const keyPath = join(root, 'updater-key');
  const tauriCli = join(REPO_ROOT, 'apps', 'desktop', 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  execFileSync(process.execPath, [tauriCli, 'signer', 'generate', '--ci', '--password', '', '--write-keys', keyPath], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  const publicKey = readFileSync(`${keyPath}.pub`, 'utf8');

  const updater = Object.fromEntries(Object.entries(UPDATER_ARTIFACTS).map(([platform, make], index) => {
    const name = make(VERSION);
    const bytes = `artifact-${index}`;
    writeFileSync(join(artifacts, name), bytes);
    const versionArgs = signedVersion === null ? [] : ['--app-version', signedVersion];
    execFileSync(process.execPath, [tauriCli, 'signer', 'sign', '--private-key-path', keyPath, '--password', '', ...versionArgs, join(artifacts, name)], {
      cwd: REPO_ROOT,
      stdio: 'ignore',
    });
    const signature = readFileSync(join(artifacts, `${name}.sig`), 'utf8').trim();
    return [platform, { name, signature }];
  }));
  const scoopAsset = `MarkdownBuddy_${VERSION}_x64-portable.zip`;
  const wingetAsset = `MarkdownBuddy_${VERSION}_x64-setup.exe`;
  writeFileSync(join(artifacts, scoopAsset), 'portable');
  writeFileSync(join(artifacts, wingetAsset), 'installer');
  writeFileSync(join(artifacts, `MarkdownBuddy_${VERSION}_amd64.AppImage`), 'installer for the Linux shell script');
  writeFileSync(join(artifacts, 'MarkdownBuddy.png'), readFileSync(join(REPO_ROOT, 'apps/desktop/src-tauri/icons/icon.png')));

  const latest = {
    version: `v${VERSION}`,
    pub_date: '2026-10-02T00:00:00Z',
    platforms: Object.fromEntries(Object.entries(updater).map(([platform, entry]) => [
      platform,
      {
        url: `https://github.com/${REPOSITORY}/releases/download/v${VERSION}/${entry.name}`,
        signature: entry.signature,
      },
    ])),
  };
  writeFileSync(join(artifacts, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);

  const names = readdirSync(artifacts).filter((name) => !name.endsWith('.sig')).sort();
  const sums = names.map((name) => `${sha256(readFileSync(join(artifacts, name)))}  ${name}`).join('\n') + '\n';
  writeFileSync(join(artifacts, 'SHA256SUMS'), sums);
  writeFileSync(join(meta, 'SHA256SUMS'), sums);
  writeFileSync(join(meta, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
  writeFileSync(join(meta, 'scoop', 'markdownbuddy.json'), JSON.stringify({
    version: VERSION,
    architecture: { '64bit': {
      url: `https://github.com/${REPOSITORY}/releases/download/v${VERSION}/${scoopAsset}`,
      hash: sha256('portable'),
    } },
  }));
  writeFileSync(join(meta, 'winget', 'MarkdownBuddy.MarkdownBuddy.installer.yaml'), [
    `PackageVersion: ${VERSION}`,
    `InstallerUrl: https://github.com/${REPOSITORY}/releases/download/v${VERSION}/${wingetAsset}`,
    `InstallerSha256: ${sha256('installer')}`,
  ].join('\n') + '\n');
  writeFileSync(join(meta, 'winget', 'MarkdownBuddy.MarkdownBuddy.yaml'), `PackageIdentifier: MarkdownBuddy.MarkdownBuddy\nPackageVersion: ${VERSION}\n`);
  writeFileSync(join(meta, 'winget', 'MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml'), `PackageIdentifier: MarkdownBuddy.MarkdownBuddy\nPackageVersion: ${VERSION}\n`);
  return { root, artifacts, meta, publicKey };
}

test('parseSha256Sums rejects signatures and duplicate release names', () => {
  assert.throws(() => parseSha256Sums(`${'a'.repeat(64)}  file.sig\n`), /must not contain/);
  assert.throws(() => parseSha256Sums(`${'a'.repeat(64)}  file\n${'b'.repeat(64)}  file\n`), /duplicate/);
});

test('verifies a complete candidate with updater signatures and channel manifests', () => {
  const f = fixture();
  const result = verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  });
  assert.equal(result.artifactCount, 10);
  assert.deepEqual(result.updaterPlatforms.sort(), Object.keys(UPDATER_ARTIFACTS).sort());
});

test('uses the application key when the caller omits a verification key', () => {
  const f = fixture();
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
  }), /signature key id must match public key/);
});

for (const [signedVersion, error] of [[null, /missing a signed version/], ['0.0.9', /signed version must match/]]) {
  test(`rejects a valid signature carrying ${signedVersion ?? 'no version'} for release ${VERSION}`, () => {
    const f = fixture(signedVersion);
    assert.throws(() => verifyReleaseEvidence({
      artifactsDir: f.artifacts,
      releaseMetaDir: f.meta,
      expectedVersion: VERSION,
      repository: REPOSITORY,
      publicKey: f.publicKey,
    }), error);
  });
}

test('rejects a changed artifact even when SHA256SUMS is present', () => {
  const f = fixture();
  writeFileSync(join(f.artifacts, `MarkdownBuddy_${VERSION}_x64-setup.exe`), 'changed');
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /SHA256SUMS mismatch/);
});

test('rejects an unregistered release file even when it is checksummed', () => {
  const f = fixture();
  const name = `MarkdownBuddy_${VERSION}_debug.zip`;
  const bytes = 'debug archive that must never ship';
  writeFileSync(join(f.artifacts, name), bytes);
  const row = `${sha256(bytes)}  ${name}\n`;
  for (const sumsPath of [join(f.artifacts, 'SHA256SUMS'), join(f.meta, 'SHA256SUMS')]) {
    writeFileSync(sumsPath, `${readFileSync(sumsPath, 'utf8')}${row}`);
  }
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /unregistered release files/);
});

test('accepts workflow-collected Linux package files with product and version names', () => {
  const f = fixture();
  const extras = [
    `markdownbuddy_${VERSION}_amd64.deb`,
    `markdownbuddy-${VERSION}-1.x86_64.rpm`,
  ];
  const rows = extras.map((name) => {
    const bytes = `package ${name}`;
    writeFileSync(join(f.artifacts, name), bytes);
    return `${sha256(bytes)}  ${name}`;
  });
  for (const sumsPath of [join(f.artifacts, 'SHA256SUMS'), join(f.meta, 'SHA256SUMS')]) {
    writeFileSync(sumsPath, `${readFileSync(sumsPath, 'utf8')}${rows.join('\n')}\n`);
  }
  const result = verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  });
  assert.equal(result.artifactCount, 12);
});

test('the Linux installer must be downloadable even when its signed updater archive is present', () => {
  const f = fixture();
  const image = `MarkdownBuddy_${VERSION}_amd64.AppImage`;
  rmSync(join(f.artifacts, image));
  for (const directory of [f.artifacts, f.meta]) {
    const sums = join(directory, 'SHA256SUMS');
    const rows = readFileSync(sums, 'utf8').split('\n').filter((line) => !line.endsWith('  ' + image));
    writeFileSync(sums, rows.join('\n'));
  }
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts, releaseMetaDir: f.meta, expectedVersion: VERSION,
    repository: REPOSITORY, publicKey: f.publicKey,
  }), /no required channel asset: .*_amd64\.AppImage/);
});

test('rejects an updater entry whose signature file is missing or empty', () => {
  const f = fixture();
  const name = UPDATER_ARTIFACTS['linux-x86_64-appimage'](VERSION);
  writeFileSync(join(f.artifacts, `${name}.sig`), '');
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /signature file is empty/);
});

test('rejects an updater payload whose signature does not verify', () => {
  const f = fixture();
  const name = UPDATER_ARTIFACTS['linux-x86_64-appimage'](VERSION);
  writeFileSync(join(f.artifacts, name), 'tampered updater payload');
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /updater signature does not verify/);
});

test('rejects an unregistered signature or release-meta file', () => {
  const f = fixture();
  writeFileSync(join(f.artifacts, 'unexpected.sig'), 'signature');
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /exactly one signature/);

  const second = fixture();
  writeFileSync(join(second.meta, 'unexpected.txt'), 'metadata');
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: second.artifacts,
    releaseMetaDir: second.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: second.publicKey,
  }), /release-meta has unexpected top-level entries/);
});

test('rejects a checksum list that omits a release file', () => {
  const f = fixture();
  const sumsPath = join(f.artifacts, 'SHA256SUMS');
  const sums = readFileSync(sumsPath, 'utf8').split('\n').filter((line) => !line.includes('latest.json')).join('\n');
  writeFileSync(sumsPath, sums);
  assert.throws(() => verifyReleaseEvidence({
    artifactsDir: f.artifacts,
    releaseMetaDir: f.meta,
    expectedVersion: VERSION,
    repository: REPOSITORY,
    publicKey: f.publicKey,
  }), /exactly the release files/);
});
