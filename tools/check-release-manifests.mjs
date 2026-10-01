#!/usr/bin/env node
/**
 * Validate release versions and synchronize channel hashes from built artifacts.
 *
 *   node tools/check-release-manifests.mjs --versions-only
 *   node tools/check-release-manifests.mjs --artifacts-dir dist --write
 *   node tools/check-release-manifests.mjs --artifacts-dir dist
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DESKTOP_PACKAGE = 'markdownbuddy-desktop';
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function readCargoMetadata(repoRoot, supplied) {
  if (supplied !== undefined) return supplied;
  const output = execFileSync(
    'cargo',
    ['metadata', '--no-deps', '--format-version', '1', '--manifest-path', join(repoRoot, 'Cargo.toml')],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  return JSON.parse(output);
}

function readYamlScalar(text, key, filePath) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rows = text.split(/\r?\n/).filter((line) => new RegExp(`^\\s*${escaped}:`).test(line));
  if (rows.length !== 1) {
    throw new Error(`${filePath}: expected one ${key}: field, found ${rows.length}`);
  }
  const value = rows[0].slice(rows[0].indexOf(':') + 1).trim();
  if (/^['"].*['"]$/.test(value)) return value.slice(1, -1);
  return value;
}

function replaceYamlScalar(text, key, value, filePath) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^([ \\t]*${escaped}:[ \\t]*).*$`, 'm');
  const matches = text.match(new RegExp(pattern.source, 'gm')) ?? [];
  if (matches.length !== 1) {
    throw new Error(`${filePath}: expected one ${key}: field, found ${matches.length}`);
  }
  return text.replace(pattern, `$1${value}`);
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function readReleaseVersionState({ repoRoot = REPO_ROOT, cargoMetadata } = {}) {
  const metadata = readCargoMetadata(repoRoot, cargoMetadata);
  const desktop = metadata.packages?.find((entry) => entry.name === DESKTOP_PACKAGE);
  if (!desktop) throw new Error(`cargo metadata has no ${DESKTOP_PACKAGE} package`);

  const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const tauri = JSON.parse(readFileSync(
    join(repoRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'),
    'utf8',
  ));
  const scoopPath = join(repoRoot, 'packaging', 'scoop', 'markdownbuddy.json');
  const scoop = JSON.parse(readFileSync(scoopPath, 'utf8'));
  const wingetRoot = join(repoRoot, 'packaging', 'winget', 'manifests', 'm', 'MarkdownBuddy', 'MarkdownBuddy');
  const wingetDir = join(wingetRoot, String(tauri.version));
  const wingetVersionPath = join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.yaml');
  const wingetInstallerPath = join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.installer.yaml');
  const wingetLocalePath = join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml');

  return {
    cargo: desktop.version,
    package: packageJson.version,
    tauri: tauri.version,
    scoop: scoop.version,
    wingetDirectory: wingetDir.slice(wingetRoot.length + 1),
    winget: readYamlScalar(readFileSync(wingetVersionPath, 'utf8'), 'PackageVersion', wingetVersionPath),
    wingetInstaller: readYamlScalar(readFileSync(wingetInstallerPath, 'utf8'), 'PackageVersion', wingetInstallerPath),
    wingetLocale: readYamlScalar(readFileSync(wingetLocalePath, 'utf8'), 'PackageVersion', wingetLocalePath),
  };
}

export function releaseVersionProblems(state, expectedVersion) {
  const problems = [];
  const entries = Object.entries(state);
  for (const [source, version] of entries) {
    if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
      problems.push(`${source} has an invalid release version: ${String(version)}`);
    }
  }

  const versions = new Set(entries.map(([, version]) => version));
  if (versions.size > 1) {
    problems.push(`release versions do not match: ${entries.map(([source, version]) => `${source}=${version}`).join(', ')}`);
  }
  if (expectedVersion !== undefined && state.package !== expectedVersion) {
    problems.push(`requested version ${expectedVersion} does not match repository version ${state.package}`);
  }
  return problems;
}

export async function synchronizeReleaseHashes({ repoRoot = REPO_ROOT, artifactsDir, version, write = false }) {
  if (!VERSION_PATTERN.test(version ?? '')) throw new Error(`invalid release version: ${String(version)}`);
  if (typeof artifactsDir !== 'string' || artifactsDir === '') throw new Error('an artifacts directory is required');

  const scoopAsset = `MarkdownBuddy_${version}_x64-portable.zip`;
  const wingetAsset = `MarkdownBuddy_${version}_x64-setup.exe`;
  const scoopAssetPath = join(artifactsDir, scoopAsset);
  const wingetAssetPath = join(artifactsDir, wingetAsset);
  const scoopHash = await sha256File(scoopAssetPath);
  const wingetHash = await sha256File(wingetAssetPath);

  const scoopPath = join(repoRoot, 'packaging', 'scoop', 'markdownbuddy.json');
  const scoop = JSON.parse(readFileSync(scoopPath, 'utf8'));
  const scoopUrl = scoop.architecture?.['64bit']?.url;
  if (typeof scoopUrl !== 'string' || !scoopUrl.endsWith(`/v${version}/${scoopAsset}`)) {
    throw new Error(`${scoopPath}: 64-bit URL does not target ${scoopAsset}`);
  }
  const scoopHashValue = scoop.architecture?.['64bit']?.hash;
  if (typeof scoopHashValue !== 'string' || !HASH_PATTERN.test(scoopHashValue)) {
    throw new Error(`${scoopPath}: 64-bit hash must be a 64-character lowercase SHA-256`);
  }

  const wingetDir = join(
    repoRoot,
    'packaging', 'winget', 'manifests', 'm', 'MarkdownBuddy', 'MarkdownBuddy', version,
  );
  const wingetPath = join(wingetDir, 'MarkdownBuddy.MarkdownBuddy.installer.yaml');
  let wingetText = readFileSync(wingetPath, 'utf8');
  const wingetUrl = readYamlScalar(wingetText, 'InstallerUrl', wingetPath);
  if (!wingetUrl.endsWith(`/v${version}/${wingetAsset}`)) {
    throw new Error(`${wingetPath}: InstallerUrl does not target ${wingetAsset}`);
  }
  const wingetHashValue = readYamlScalar(wingetText, 'InstallerSha256', wingetPath);
  if (!HASH_PATTERN.test(wingetHashValue)) {
    throw new Error(`${wingetPath}: InstallerSha256 must be a 64-character lowercase SHA-256`);
  }

  if (!write) {
    if (scoopHashValue !== scoopHash) {
      throw new Error(`Scoop hash mismatch for ${scoopAsset}: manifest=${scoopHashValue}, artifact=${scoopHash}`);
    }
    if (wingetHashValue !== wingetHash) {
      throw new Error(`winget hash mismatch for ${wingetAsset}: manifest=${wingetHashValue}, artifact=${wingetHash}`);
    }
    return { scoopAsset, scoopHash, wingetAsset, wingetHash };
  }

  scoop.architecture['64bit'].hash = scoopHash;
  const updatedScoop = `${JSON.stringify(scoop, null, 4)}\n`;
  wingetText = replaceYamlScalar(wingetText, 'InstallerSha256', wingetHash, wingetPath);
  writeFileSync(scoopPath, updatedScoop, 'utf8');
  writeFileSync(wingetPath, wingetText, 'utf8');
  return { scoopAsset, scoopHash, wingetAsset, wingetHash };
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const log = io.log ?? ((line) => process.stdout.write(`${line}\n`));
  const { values } = parseArgs({
    args: argv,
    options: {
      'artifacts-dir': { type: 'string' },
      'expected-version': { type: 'string' },
      'versions-only': { type: 'boolean' },
      write: { type: 'boolean' },
    },
    strict: true,
  });
  const state = readReleaseVersionState({ repoRoot: io.repoRoot, cargoMetadata: io.cargoMetadata });
  const problems = releaseVersionProblems(state, values['expected-version']);
  if (problems.length > 0) throw new Error(problems.join('\n'));

  const version = state.package;
  log(`release version=${version} sources=Cargo,package.json,tauri.conf.json,Scoop,winget`);
  if (values['versions-only']) return 0;
  if (!values['artifacts-dir']) throw new Error('pass --artifacts-dir or --versions-only');

  const hashes = await synchronizeReleaseHashes({
    repoRoot: io.repoRoot,
    artifactsDir: values['artifacts-dir'],
    version,
    write: values.write,
  });
  log(`Scoop ${hashes.scoopAsset} sha256=${hashes.scoopHash}`);
  log(`winget ${hashes.wingetAsset} sha256=${hashes.wingetHash}`);
  log(values.write ? 'release hashes written from these artifacts' : 'release hashes match these artifacts');
  return 0;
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
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    process.stderr.write(`\nrelease manifest check failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
