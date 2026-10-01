import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from './check-release-manifests.mjs';

const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8');
const tauriConfig = JSON.parse(readFileSync(
  join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'),
  'utf8',
));

test('tag builds prepare a review artifact without publishing a GitHub release', () => {
  const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  publish:'));
  assert.match(prepare, /if: github\.event_name == 'push'/);
  assert.match(prepare, /name: release-review/);
  assert.doesNotMatch(prepare, /gh release create/);
});

test('publishing requires explicit confirmation on a version tag', () => {
  const publish = workflow.slice(workflow.indexOf('  publish:'), workflow.indexOf('  # ---', workflow.indexOf('  publish:')));
  assert.match(publish, /inputs\.publish_confirmed/);
  assert.match(publish, /startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(publish, /inputs\.review_run_id/);
  assert.match(publish, /\.path == "\.github\/workflows\/release\.yml"/);
  assert.ok(publish.indexOf('Verify the reviewed build run') < publish.indexOf('download-artifact'));
  assert.ok(publish.indexOf('Verify the reviewed artifact and manifests') < publish.indexOf('gh release create'));
  assert.match(publish, /sha256sum --check SHA256SUMS/);
  assert.match(publish, /--artifacts-dir dist/);
});

test('SHA256SUMS is finalized after latest.json exists', () => {
  const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  publish:'));
  const latest = prepare.indexOf('Generate latest.json');
  const finalize = prepare.indexOf('Finalize SHA256SUMS with updater manifest');
  const upload = prepare.indexOf('name: release-review');
  assert.ok(latest >= 0);
  assert.ok(finalize > latest);
  assert.ok(upload > finalize);
  assert.match(prepare.slice(finalize, upload), /find .*latest\.json|find \./s);
  assert.match(prepare.slice(finalize, upload), /cp SHA256SUMS \.\.\/release-meta\/SHA256SUMS/);
});

test('latest.json uses Tauri updater archives instead of ordinary installers', () => {
  const manifest = workflow.slice(workflow.indexOf('Generate latest.json'), workflow.indexOf('actions/upload-artifact', workflow.indexOf('Generate latest.json')));
  assert.match(manifest, /darwin-aarch64-app/);
  assert.match(manifest, /darwin-x86_64-app/);
  assert.match(manifest, /windows-x86_64-nsis/);
  assert.match(manifest, /windows-x86_64-msi/);
  assert.match(manifest, /linux-x86_64-appimage/);
  assert.match(manifest, /setup\.exe\.zip/);
  assert.match(manifest, /\.msi\.zip/);
  assert.match(manifest, /\.AppImage\.tar\.gz/);
  assert.doesNotMatch(manifest, /win_nsis="[^"]*-setup\.exe"/);
});

test('NOTICE is included and read back from macOS and Windows release archives', () => {
  assert.equal(tauriConfig.bundle.resources['../../../NOTICE'], 'NOTICE');

  const macos = workflow.slice(
    workflow.indexOf('Verify the published tarball still carries the signature (macOS)'),
    workflow.indexOf('Package portable zip (Windows)'),
  );
  assert.match(macos, /Contents\/Resources\/NOTICE/);
  assert.match(macos, /cmp - NOTICE/);

  const windows = workflow.slice(
    workflow.indexOf('Package portable zip (Windows)'),
    workflow.indexOf('Collect artifacts'),
  );
  assert.match(windows, /Copy-Item .*"NOTICE"/);
  assert.match(windows, /Expand-Archive/);
  assert.match(windows, /Get-ChildItem .*NOTICE/);
  assert.match(windows, /portable archive NOTICE differs from repository NOTICE/);
});
