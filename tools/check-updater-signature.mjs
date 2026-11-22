#!/usr/bin/env node

/**
 * Tauri updater's smallest local trust-chain check.
 *
 * The CLI creates a Minisign signature in the same format consumed by
 * tauri-plugin-updater. This script verifies that format without adding a
 * second runtime dependency, then scans tracked/unignored workspace files for
 * private-key material. Generated keys and signatures live only in a temp dir.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createPublicKey, verify as verifyEd25519 } from 'node:crypto';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tauriCli = join(repoRoot, 'apps/desktop/node_modules/@tauri-apps/cli/tauri.js');

function runTauriSigner(args) {
  execFileSync(process.execPath, [tauriCli, 'signer', ...args], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: 'true' },
  });
}

function decodeBase64(value, label) {
  const decoded = Buffer.from(value.trim(), 'base64');
  assert(decoded.length > 0, `${label} must decode to bytes`);
  return decoded;
}

export function parsePublicKey(publicKeyText) {
  const outer = publicKeyText.trim();
  const decodedOuter = decodeBase64(outer, 'public key');
  const decodedText = decodedOuter.toString('utf8');
  const lines = decodedText.includes('\n') ? decodedText.trim().split(/\r?\n/) : [outer];
  const raw = decodeBase64(lines.length === 1 ? lines[0] : lines[1], 'public key');
  assert.equal(raw.length, 42, 'Minisign public key must be 42 bytes');
  return { keyId: raw.subarray(2, 10), rawKey: raw.subarray(10) };
}

export function parseSignature(signatureText) {
  const decoded = decodeBase64(signatureText, 'signature envelope').toString('utf8');
  const lines = decoded.trim().split(/\r?\n/);
  assert.equal(lines.length, 4, 'Minisign signature must have four lines');
  const first = decodeBase64(lines[1], 'signature');
  const global = decodeBase64(lines[3], 'global signature');
  assert.equal(first.length, 74, 'Minisign signature payload must be 74 bytes');
  assert.equal(global.length, 64, 'Minisign global signature must be 64 bytes');
  assert(lines[2].startsWith('trusted comment: '), 'signature must carry a trusted comment');
  return {
    algorithm: first.subarray(0, 2),
    keyId: first.subarray(2, 10),
    signature: first.subarray(10),
    trustedComment: Buffer.from(lines[2].slice('trusted comment: '.length)),
    globalSignature: global,
  };
}

export function verifyMinisign(payload, signatureText, publicKeyText, expectedVersion) {
  const publicKey = parsePublicKey(publicKeyText);
  const signature = parseSignature(signatureText);
  assert.deepEqual(signature.keyId, publicKey.keyId, 'signature key id must match public key');

  // Tauri's current signer emits Ed (0x45, 0x44), which signs a BLAKE2b-512
  // digest. Keep the legacy Ed25519 path explicit so a format change fails
  // loudly instead of silently verifying a different message.
  let message = payload;
  if (signature.algorithm[0] === 0x45 && signature.algorithm[1] === 0x44) {
    message = createHash('blake2b512').update(payload).digest();
  } else {
    assert.deepEqual(signature.algorithm, Buffer.from([0x45, 0x44]), 'unexpected Minisign algorithm');
  }

  const spki = Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    publicKey.rawKey,
  ]);
  const publicKeyObject = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  assert(
    verifyEd25519(null, message, publicKeyObject, signature.signature),
    'payload signature must verify',
  );
  assert(
    verifyEd25519(
      null,
      Buffer.concat([signature.signature, signature.trustedComment]),
      publicKeyObject,
      signature.globalSignature,
    ),
    'trusted comment signature must verify',
  );
  if (expectedVersion !== undefined) {
    const field = signature.trustedComment.toString('utf8').split('\t')
      .find((entry) => entry.startsWith('version:'));
    assert(field, 'updater signature is missing a signed version');
    const signedVersion = field.slice('version:'.length).replace(/^v/, '');
    assert.equal(signedVersion, expectedVersion, 'signed version must match the release version');
  }
  return true;
}

function workspaceFiles() {
  const output = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: repoRoot,
    encoding: 'buffer',
  });
  return output
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((file) => join(repoRoot, file));
}

function findPrivateKeyMaterial() {
  const findings = [];
  for (const file of workspaceFiles()) {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
      continue;
    }
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(text)) {
      findings.push(relative(repoRoot, file));
      continue;
    }

    // Tauri stores its updater keys as one base64 line. Decode candidate lines
    // so a private key cannot hide behind the public-key-shaped text form.
    for (const line of text.split(/\r?\n/)) {
      if (!/^[A-Za-z0-9+/=]{80,}$/.test(line)) {
        continue;
      }
      const decoded = Buffer.from(line, 'base64').toString('utf8');
      if (/^untrusted comment: .*secret key/i.test(decoded)) {
        findings.push(relative(repoRoot, file));
        break;
      }
    }
  }
  return [...new Set(findings)];
}

function main() {
  assert.equal(statSync(tauriCli).isFile(), true, `missing Tauri CLI: ${tauriCli}`);

  const tempRoot = mkdtempSync(join(tmpdir(), 'markdownbuddy-updater-'));

  const keyA = join(tempRoot, 'key-a');
  const keyB = join(tempRoot, 'key-b');
  const payload = join(tempRoot, 'MarkdownBuddy_0.1.0_x64-updater.zip');
  const otherPayload = join(tempRoot, 'other-payload.zip');
  writeFileSync(payload, Buffer.from('release candidate bytes\n'));
  writeFileSync(otherPayload, Buffer.from('different bytes\n'));

  runTauriSigner(['generate', '--ci', '--password', '', '--write-keys', keyA]);
  runTauriSigner(['generate', '--ci', '--password', '', '--write-keys', keyB]);
  runTauriSigner(['sign', '--private-key-path', keyA, '--password', '', payload]);
  runTauriSigner(['sign', '--private-key-path', keyB, '--password', '', otherPayload]);

  const publicKeyA = readFileSync(`${keyA}.pub`, 'utf8');
  const signatureA = readFileSync(`${payload}.sig`, 'utf8');
  const signatureB = readFileSync(`${otherPayload}.sig`, 'utf8');
  const payloadBytes = readFileSync(payload);

  verifyMinisign(payloadBytes, signatureA, publicKeyA);

  const mutated = Buffer.from(payloadBytes);
  mutated[0] ^= 0x01;
  assert.throws(
    () => verifyMinisign(mutated, signatureA, publicKeyA),
    /payload signature must verify/,
    'mutating the payload must invalidate its signature',
  );
  assert.throws(
    () => verifyMinisign(payloadBytes, signatureB, publicKeyA),
    /signature key id must match public key/,
    'a signature from another key must be rejected',
  );

  const privateKeyFindings = findPrivateKeyMaterial();
  assert.deepEqual(privateKeyFindings, [], `private updater key material found: ${privateKeyFindings.join(', ')}`);

  console.log('updater signature checks: payload pass, mutation reject, wrong-key reject');
  console.log(`private-key scan: ${workspaceFiles().length} workspace files, no private material`);
}

export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main();
}
