#!/usr/bin/env node
/**
 * Verify the bytes and metadata that make a release reviewable.
 *
 * This is deliberately separate from the version/hash synchronizer. The
 * synchronizer answers "what hash belongs in the two channel manifests?";
 * this gate answers "does the candidate directory contain a complete,
 * internally consistent release that is safe to upload?".
 *
 *   node tools/check-release-evidence.mjs \
 *     --artifacts-dir dist --release-meta-dir release-meta \
 *     --expected-version 0.1.0 --repository owner/repo
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { verifyMinisign } from './check-updater-signature.mjs';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const UPDATER_ARTIFACTS = Object.freeze({
  'darwin-aarch64-app': (version) => `MarkdownBuddy_${version}_aarch64-apple-darwin.tar.gz`,
  'darwin-x86_64-app': (version) => `MarkdownBuddy_${version}_x86_64-apple-darwin.tar.gz`,
  'windows-x86_64-nsis': (version) => `MarkdownBuddy_${version}_x64-setup.exe.zip`,
  'windows-x86_64-msi': (version) => `MarkdownBuddy_${version}_x64_en-US.msi.zip`,
  'linux-x86_64-appimage': (version) => `MarkdownBuddy_${version}_amd64.AppImage.tar.gz`,
});

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REQUIRED_CHANNEL_ASSETS = Object.freeze({
  scoop: (version) => `MarkdownBuddy_${version}_x64-portable.zip`,
  winget: (version) => `MarkdownBuddy_${version}_x64-setup.exe`,
  linuxInstaller: (version) => `MarkdownBuddy_${version}_amd64.AppImage`,
});

const RELEASE_META_FILES = new Set(['SHA256SUMS', 'latest.json']);
const LINUX_PACKAGE_SUFFIXES = Object.freeze(['.deb', '.rpm']);

function fail(message) {
  throw new Error(message);
}

function requireFile(path, label) {
  if (!existsSync(path) || !statSync(path).isFile()) fail(`${label} is missing: ${path}`);
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function parseSha256Sums(text, source = 'SHA256SUMS') {
  const entries = new Map();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '') continue;
    const match = line.match(/^([a-f0-9]{64})[ \t]+(?:\*?)(.+)$/);
    if (!match) fail(`${source}:${index + 1}: invalid SHA256SUMS row`);
    const [, hash, name] = match;
    if (name === 'SHA256SUMS' || name.endsWith('.sig')) {
      fail(`${source}:${index + 1}: checksum list must not contain ${name}`);
    }
    if (name.includes('/') || name === '.' || name === '..') {
      fail(`${source}:${index + 1}: checksum name must be a direct release file: ${name}`);
    }
    if (entries.has(name)) fail(`${source}:${index + 1}: duplicate checksum entry: ${name}`);
    entries.set(name, hash);
  }
  if (entries.size === 0) fail(`${source}: checksum list is empty`);
  return entries;
}

function readYamlScalar(text, key, source) {
  const escaped = key.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');
  const rows = text.split(/\r?\n/).filter((line) => new RegExp(`^\\s*${escaped}:`).test(line));
  if (rows.length !== 1) fail(`${source}: expected one ${key}: field, found ${rows.length}`);
  const value = rows[0].slice(rows[0].indexOf(':') + 1).trim();
  return /^['"].*['"]$/.test(value) ? value.slice(1, -1) : value;
}

function expectedUpdaterFiles(version) {
  return new Map(Object.entries(UPDATER_ARTIFACTS).map(([platform, name]) => [platform, name(version)]));
}

function escapedRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Keep the release upload set closed over the files the build job collects.
 *
 * `SHA256SUMS` is an integrity check, not an allow-list: an accidental debug
 * archive would otherwise pass simply by being added to the checksum file.
 * Updater archives have exact names; ordinary installers are allowed only when
 * they identify this product, carry the candidate version, and use one of the
 * extensions collected by the workflow.
 */
function isAllowedReleaseFile(name, version, updater) {
  if (RELEASE_META_FILES.has(name) || name === 'MarkdownBuddy.png') return true;
  const exactArtifacts = [
    ...updater.values(),
    ...Object.values(REQUIRED_CHANNEL_ASSETS).map((make) => make(version)),
    `MarkdownBuddy_${version}_x64_en-US.msi`,
    `MarkdownBuddy_${version}_x64-setup.exe`,
  ];
  if (exactArtifacts.some((artifact) => name === `${artifact}.sig`)) return true;
  if (exactArtifacts.some((artifact) => name === artifact)) return true;

  const lower = name.toLowerCase();
  const versionMarker = new RegExp(`(?:^|[_-])${escapedRegExp(version)}(?:[_-]|\\.|$)`, 'i');
  if (!lower.includes('markdownbuddy') || !versionMarker.test(name)) return false;
  return LINUX_PACKAGE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function readUpdaterPublicKey(repoRoot) {
  const configPath = join(repoRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  requireFile(configPath, 'Tauri configuration');
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail(`Tauri configuration is not valid JSON: ${error.message}`);
  }
  const publicKey = config.plugins?.updater?.pubkey;
  if (typeof publicKey !== 'string' || publicKey.trim() === '') {
    fail('Tauri updater public key is missing');
  }
  return publicKey;
}

function verifyLatest({ artifactsDir, version, repository, publicKey }) {
  const path = join(artifactsDir, 'latest.json');
  requireFile(path, 'latest.json');
  let latest;
  try {
    latest = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`latest.json is not valid JSON: ${error.message}`);
  }

  if (latest.version !== `v${version}`) {
    fail(`latest.json version must be v${version}, got ${String(latest.version)}`);
  }
  const expected = expectedUpdaterFiles(version);
  const actualPlatforms = Object.keys(latest.platforms ?? {}).sort();
  const expectedPlatforms = [...expected.keys()].sort();
  if (JSON.stringify(actualPlatforms) !== JSON.stringify(expectedPlatforms)) {
    fail(`latest.json platforms mismatch: expected ${expectedPlatforms.join(', ')}, got ${actualPlatforms.join(', ')}`);
  }

  for (const [platform, artifact] of expected) {
    const entry = latest.platforms[platform];
    const expectedUrl = `https://github.com/${repository}/releases/download/v${version}/${artifact}`;
    if (entry?.url !== expectedUrl) fail(`${platform}: latest.json URL must target ${expectedUrl}`);
    if (typeof entry.signature !== 'string' || entry.signature.trim() === '') {
      fail(`${platform}: latest.json signature is empty`);
    }
    if (/^0+$/.test(entry.signature.trim())) fail(`${platform}: latest.json signature is a placeholder`);
    requireFile(join(artifactsDir, artifact), `${platform} updater artifact`);
    const signaturePath = join(artifactsDir, `${artifact}.sig`);
    requireFile(signaturePath, `${platform} updater signature`);
    const signature = readFileSync(signaturePath, 'utf8').trim();
    if (signature === '') fail(`${platform}: updater signature file is empty`);
    if (signature !== entry.signature.trim()) {
      fail(`${platform}: latest.json signature does not match ${artifact}.sig`);
    }
    try {
      verifyMinisign(readFileSync(join(artifactsDir, artifact)), signature, publicKey, version);
    } catch (error) {
      fail(`${platform}: updater signature does not verify: ${error.message}`);
    }
  }
  return expected;
}

function directFileNames(dir, label) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const unsupported = entries
    .filter((entry) => !entry.isDirectory() && !entry.isFile())
    .map((entry) => entry.name);
  if (directories.length > 0) {
    fail(`${label} must contain release files directly; unexpected directories: ${directories.join(', ')}`);
  }
  if (unsupported.length > 0) {
    fail(`${label} contains unsupported filesystem entries: ${unsupported.join(', ')}`);
  }
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

function verifyChecksums({ artifactsDir, releaseMetaDir, expectedVersion, updater }) {
  const sumsPath = join(artifactsDir, 'SHA256SUMS');
  requireFile(sumsPath, 'SHA256SUMS');
  const sumsText = readFileSync(sumsPath, 'utf8');
  const entries = parseSha256Sums(sumsText, sumsPath);
  const files = directFileNames(artifactsDir, 'dist')
    .filter((name) => name !== 'SHA256SUMS' && !name.endsWith('.sig'))
    .sort();
  const unregistered = files.filter((name) => !isAllowedReleaseFile(name, expectedVersion, updater));
  if (unregistered.length > 0) {
    fail(`dist contains unregistered release files: ${unregistered.join(', ')}`);
  }
  const listed = [...entries.keys()].sort();
  if (JSON.stringify(files) !== JSON.stringify(listed)) {
    fail(`SHA256SUMS must cover exactly the release files; missing or extra entries: ${[...new Set([...files, ...listed])].filter((name) => files.includes(name) !== listed.includes(name)).join(', ')}`);
  }
  for (const [name, expected] of entries) {
    const actual = sha256File(join(artifactsDir, name));
    if (actual !== expected) fail(`SHA256SUMS mismatch for ${name}: listed=${expected}, actual=${actual}`);
  }
  const signatureNames = directFileNames(artifactsDir, 'dist').filter((name) => name.endsWith('.sig')).sort();
  const expectedSignatures = [...updater.values()].map((name) => `${name}.sig`).sort();
  if (JSON.stringify(signatureNames) !== JSON.stringify(expectedSignatures)) {
    fail(`dist must contain exactly one signature for each updater artifact; got ${signatureNames.join(', ')}`);
  }
  if (releaseMetaDir !== undefined) {
    const metaPath = join(releaseMetaDir, 'SHA256SUMS');
    requireFile(metaPath, 'release-meta/SHA256SUMS');
    if (readFileSync(metaPath, 'utf8') !== sumsText) fail('release-meta/SHA256SUMS differs from dist/SHA256SUMS');
    const metaLatestPath = join(releaseMetaDir, 'latest.json');
    requireFile(metaLatestPath, 'release-meta/latest.json');
    if (readFileSync(metaLatestPath, 'utf8') !== readFileSync(join(artifactsDir, 'latest.json'), 'utf8')) {
      fail('release-meta/latest.json differs from dist/latest.json');
    }
    const metaEntries = readdirSync(releaseMetaDir, { withFileTypes: true })
      .map((entry) => `${entry.name}/${entry.isDirectory() ? '' : 'file'}`)
      .sort();
    if (JSON.stringify(metaEntries) !== JSON.stringify(['SHA256SUMS/file', 'latest.json/file', 'scoop/', 'winget/'])) {
      fail(`release-meta has unexpected top-level entries: ${metaEntries.join(', ')}`);
    }
    const scoopEntries = directFileNames(join(releaseMetaDir, 'scoop'), 'release-meta/scoop');
    if (JSON.stringify(scoopEntries) !== JSON.stringify(['markdownbuddy.json'])) {
      fail(`release-meta/scoop has unexpected files: ${scoopEntries.join(', ')}`);
    }
    const wingetEntries = directFileNames(join(releaseMetaDir, 'winget'), 'release-meta/winget');
    const expectedWinget = [
      'MarkdownBuddy.MarkdownBuddy.installer.yaml',
      'MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml',
      'MarkdownBuddy.MarkdownBuddy.yaml',
    ].sort();
    if (JSON.stringify(wingetEntries) !== JSON.stringify(expectedWinget)) {
      fail(`release-meta/winget has unexpected files: ${wingetEntries.join(', ')}`);
    }
  }
  return entries;
}

function verifyChannelManifests({ repoRoot, releaseMetaDir, version, sums }) {
  if (releaseMetaDir === undefined) return;
  const scoopPath = join(releaseMetaDir, 'scoop', 'markdownbuddy.json');
  const wingetPath = join(releaseMetaDir, 'winget', 'MarkdownBuddy.MarkdownBuddy.installer.yaml');
  requireFile(scoopPath, 'release-meta Scoop manifest');
  requireFile(wingetPath, 'release-meta winget installer manifest');
  const scoop = JSON.parse(readFileSync(scoopPath, 'utf8'));
  const scoopAsset = REQUIRED_CHANNEL_ASSETS.scoop(version);
  if (scoop.version !== version) fail(`Scoop manifest version must be ${version}`);
  if (scoop.architecture?.['64bit']?.url?.endsWith(`/${scoopAsset}`) !== true) {
    fail(`Scoop manifest URL must target ${scoopAsset}`);
  }
  if (scoop.architecture?.['64bit']?.hash !== sums.get(scoopAsset)) {
    fail(`Scoop manifest hash does not match SHA256SUMS for ${scoopAsset}`);
  }

  const wingetAsset = REQUIRED_CHANNEL_ASSETS.winget(version);
  const wingetText = readFileSync(wingetPath, 'utf8');
  if (readYamlScalar(wingetText, 'PackageVersion', wingetPath) !== version) {
    fail(`winget manifest version must be ${version}`);
  }
  if (!readYamlScalar(wingetText, 'InstallerUrl', wingetPath).endsWith(`/${wingetAsset}`)) {
    fail(`winget InstallerUrl must target ${wingetAsset}`);
  }
  if (readYamlScalar(wingetText, 'InstallerSha256', wingetPath) !== sums.get(wingetAsset)) {
    fail(`winget InstallerSha256 does not match SHA256SUMS for ${wingetAsset}`);
  }

  // This check is intentionally only used when the caller is inside the
  // checkout. It catches a stale repository manifest before publish copies the
  // reviewed metadata over it, without making the artifact gate depend on the
  // local checkout's current placeholder values.
  if (repoRoot !== undefined) {
    const packagePath = join(repoRoot, 'package.json');
    requireFile(packagePath, 'repository package.json');
    const packageVersion = JSON.parse(readFileSync(packagePath, 'utf8')).version;
    if (packageVersion !== version) fail(`repository package.json version must be ${version}`);
  }
}

export function verifyReleaseEvidence({
  artifactsDir,
  releaseMetaDir,
  expectedVersion,
  repository = 'zytor007/Markdownbuddy',
  repoRoot,
  publicKey,
}) {
  if (typeof artifactsDir !== 'string' || artifactsDir === '') fail('an artifacts directory is required');
  if (!VERSION_PATTERN.test(expectedVersion ?? '')) fail(`invalid release version: ${String(expectedVersion)}`);
  if (!/^[^/]+\/[^/]+$/.test(repository)) fail(`repository must be owner/name: ${repository}`);
  const artifacts = realpathSync(artifactsDir);
  const configuredPublicKey = publicKey ?? readUpdaterPublicKey(repoRoot ?? REPO_ROOT);
  const updater = verifyLatest({
    artifactsDir: artifacts,
    version: expectedVersion,
    repository,
    publicKey: configuredPublicKey,
  });
  const sums = verifyChecksums({
    artifactsDir: artifacts,
    releaseMetaDir,
    expectedVersion,
    updater,
  });
  const scoopAsset = REQUIRED_CHANNEL_ASSETS.scoop(expectedVersion);
  const wingetAsset = REQUIRED_CHANNEL_ASSETS.winget(expectedVersion);
  for (const asset of [scoopAsset, wingetAsset, REQUIRED_CHANNEL_ASSETS.linuxInstaller(expectedVersion)]) {
    if (!sums.has(asset)) fail(`SHA256SUMS has no required channel asset: ${asset}`);
  }
  verifyChannelManifests({ repoRoot, releaseMetaDir, version: expectedVersion, sums });
  return {
    version: expectedVersion,
    artifactCount: sums.size,
    updaterPlatforms: [...updater.keys()],
    channelAssets: [scoopAsset, wingetAsset],
  };
}

export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        'artifacts-dir': { type: 'string' },
        'release-meta-dir': { type: 'string' },
        'expected-version': { type: 'string' },
        repository: { type: 'string' },
      },
      strict: true,
    });
    const version = values['expected-version'] ?? JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
    const result = verifyReleaseEvidence({
      artifactsDir: values['artifacts-dir'],
      releaseMetaDir: values['release-meta-dir'],
      expectedVersion: version,
      repository: values.repository ?? process.env.GITHUB_REPOSITORY ?? 'zytor007/Markdownbuddy',
      repoRoot: REPO_ROOT,
    });
    process.stdout.write(`release evidence verified version=${result.version} artifacts=${result.artifactCount} updater-platforms=${result.updaterPlatforms.length}\n`);
  } catch (error) {
    process.stderr.write(`\nrelease evidence check failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
