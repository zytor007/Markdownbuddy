#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  invokedDirectly,
  readReleaseVersionState,
  releaseVersionProblems,
  synchronizeReleaseHashes,
} from './check-release-manifests.mjs';

const VERSION = '0.1.0';
const HASH = '0000000000000000000000000000000000000000000000000000000000000000';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-release-'));
  const artifacts = join(root, 'artifacts');
  const wingetDir = join(root, 'packaging', 'winget', 'manifests', 'm', 'MarkdownBuddy', 'MarkdownBuddy', VERSION);
  mkdirSync(artifacts, { recursive: true });
  mkdirSync(wingetDir, { recursive: true });
  mkdirSync(join(root, 'packaging', 'scoop'), { recursive: true });
  mkdirSync(join(root, 'apps', 'desktop', 'src-tauri'), { recursive: true });

  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: VERSION }));
  writeFileSync(join(root, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'), JSON.stringify({ version: VERSION }));
  writeFileSync(join(root, 'packaging', 'scoop', 'markdownbuddy.json'), JSON.stringify({
    version: VERSION,
    architecture: { '64bit': { url: `https://example.invalid/download/v${VERSION}/MarkdownBuddy_${VERSION}_x64-portable.zip`, hash: HASH } },
  }, null, 4));
  writeFileSync(join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.yaml'), `PackageVersion: ${VERSION}\n`);
  writeFileSync(join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml'), `PackageVersion: ${VERSION}\n`);
  writeFileSync(join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.installer.yaml'), [
    `PackageVersion: ${VERSION}`,
    `  InstallerUrl: https://example.invalid/download/v${VERSION}/MarkdownBuddy_${VERSION}_x64-setup.exe`,
    `  InstallerSha256: ${HASH}`,
    '',
  ].join('\n'));
  writeFileSync(join(artifacts, `MarkdownBuddy_${VERSION}_x64-portable.zip`), 'scoop artifact bytes');
  writeFileSync(join(artifacts, `MarkdownBuddy_${VERSION}_x64-setup.exe`), 'winget artifact bytes');

  const cargoMetadata = { packages: [{ name: 'markdownbuddy-desktop', version: VERSION }] };
  return { root, artifacts, wingetDir, cargoMetadata };
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

test('module import does not invoke the CLI', () => {
  assert.equal(invokedDirectly(), false);
});

test('direct CLI invocation rejects a release tag that differs from repository manifests', () => {
  const scriptPath = fileURLToPath(new URL('./check-release-manifests.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [
    scriptPath,
    '--versions-only',
    '--expected-version',
    '9.9.9',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requested version 9\.9\.9 does not match repository version 0\.1\.0/);
});

test('reads app versions from Cargo metadata, package.json, Tauri and all channel manifests', () => {
  const f = fixture();
  const state = readReleaseVersionState({ repoRoot: f.root, cargoMetadata: f.cargoMetadata });
  assert.deepEqual(state, {
    cargo: VERSION,
    package: VERSION,
    tauri: VERSION,
    scoop: VERSION,
    wingetDirectory: VERSION,
    winget: VERSION,
    wingetInstaller: VERSION,
    wingetLocale: VERSION,
  });
  assert.deepEqual(releaseVersionProblems(state), []);
});

test('reports each version mismatch and a tag mismatch', () => {
  const state = {
    cargo: VERSION,
    package: VERSION,
    tauri: '0.2.0',
    scoop: VERSION,
    wingetDirectory: VERSION,
    winget: VERSION,
    wingetInstaller: VERSION,
    wingetLocale: VERSION,
  };
  const problems = releaseVersionProblems(state, '0.3.0');
  assert.equal(problems.length, 2);
  assert.match(problems[0], /tauri=0\.2\.0/);
  assert.match(problems[1], /requested version 0\.3\.0/);
});

test('writes both hashes from artifact bytes and verifies the updated manifests', async () => {
  const f = fixture();
  const expectedScoop = digest('scoop artifact bytes');
  const expectedWinget = digest('winget artifact bytes');
  const written = await synchronizeReleaseHashes({
    repoRoot: f.root,
    artifactsDir: f.artifacts,
    version: VERSION,
    write: true,
  });
  assert.equal(written.scoopHash, expectedScoop);
  assert.equal(written.wingetHash, expectedWinget);

  const scoop = JSON.parse(readFileSync(join(f.root, 'packaging', 'scoop', 'markdownbuddy.json'), 'utf8'));
  const winget = readFileSync(join(f.wingetDir, 'MarkdownBuddy.MarkdownBuddy.installer.yaml'), 'utf8');
  assert.equal(scoop.architecture['64bit'].hash, expectedScoop);
  assert.match(winget, new RegExp(`InstallerSha256: ${expectedWinget}`));
  const checked = await synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: VERSION });
  assert.deepEqual(checked, written);
});

test('rejects placeholder or incorrect hashes against real artifact bytes', async () => {
  const f = fixture();
  await assert.rejects(
    synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: VERSION }),
    /Scoop hash mismatch/,
  );
  await synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: VERSION, write: true });
  writeFileSync(join(f.artifacts, `MarkdownBuddy_${VERSION}_x64-setup.exe`), 'changed bytes');
  await assert.rejects(
    synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: VERSION }),
    /winget hash mismatch/,
  );
});

test('rejects an ambiguous YAML hash field instead of updating the wrong value', async () => {
  const f = fixture();
  const installer = join(f.wingetDir, 'MarkdownBuddy.MarkdownBuddy.installer.yaml');
  writeFileSync(installer, `${readFileSync(installer, 'utf8')}  InstallerSha256: ${HASH}\n`);
  await assert.rejects(
    synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: VERSION, write: true }),
    /expected one InstallerSha256: field, found 2/,
  );
});

test('rejects a release version that is not a semantic version', async () => {
  const f = fixture();
  await assert.rejects(
    synchronizeReleaseHashes({ repoRoot: f.root, artifactsDir: f.artifacts, version: '../0.1.0' }),
    /invalid release version/,
  );
});
