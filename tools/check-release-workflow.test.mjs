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

test('tag builds and manual candidate dispatches prepare review artifacts without publishing', () => {
  const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  publish:'));
  assert.match(workflow, /options:\s*\n\s+- candidate\s*\n\s+- publish/);
  assert.match(workflow, /default: candidate/);
  assert.match(prepare, /github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.mode == 'candidate'\)/);
  assert.match(workflow.slice(workflow.indexOf('  build:'), workflow.indexOf('  # ---', workflow.indexOf('  build:'))), /inputs\.mode == 'candidate'/);
  assert.match(prepare, /name: release-review/);
  assert.doesNotMatch(prepare, /gh release create/);
});

test('candidate platform builds wait for successful CI on the exact commit', () => {
  const preflight = workflow.slice(workflow.indexOf('  ci-preflight:'), workflow.indexOf('  # ---', workflow.indexOf('  ci-preflight:')));
  const build = workflow.slice(workflow.indexOf('  build:'), workflow.indexOf('  # ---', workflow.indexOf('  build:')));
  assert.match(preflight, /actions\/workflows\/ci\.yml\/runs\?head_sha=\$\{CANDIDATE_SHA\}/);
  assert.match(preflight, /\.head_sha == \$sha and \.status == "completed" and \.conclusion == "success"/);
  assert.match(build, /needs: ci-preflight/);
});

test('publishing requires explicit confirmation and the exact reviewed candidate commit', () => {
  const topPermissions = workflow.slice(workflow.indexOf('\npermissions:'), workflow.indexOf('\nenv:'));
  const publish = workflow.slice(workflow.indexOf('  publish:'), workflow.indexOf('  # ---', workflow.indexOf('  publish:')));
  assert.match(publish, /inputs\.mode == 'publish'/);
  assert.match(publish, /inputs\.publish_confirmed/);
  assert.match(topPermissions, /contents: read/);
  assert.match(publish, /contents: write/);
  assert.match(publish, /inputs\.review_run_id/);
  assert.match(publish, /\.path == "\.github\/workflows\/release\.yml"/);
  assert.match(publish, /\.event == "push" or \.event == "workflow_dispatch"/);
  assert.ok(publish.indexOf('Verify the reviewed build run') < publish.indexOf('download-artifact'));
  assert.ok(publish.indexOf('Verify the reviewed artifact and manifests') < publish.indexOf('gh release create'));
  assert.match(publish, /sha256sum --check SHA256SUMS/);
  assert.match(publish, /--artifacts-dir dist/);
  assert.match(publish, /--target "\$GITHUB_SHA"/);
});

test('distribution uses the reviewed manifest version, not the dispatch branch name', () => {
  const distribute = workflow.slice(workflow.indexOf('  distribute:'), workflow.indexOf('  # ---', workflow.indexOf('  distribute:')));
  assert.match(distribute, /inputs\.mode == 'publish'/);
  assert.match(distribute, /meta\/scoop\/markdownbuddy\.json/);
  assert.doesNotMatch(distribute, /GITHUB_REF_NAME/);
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

test('candidate and publish jobs verify the uploaded release evidence', () => {
  const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  publish:'));
  const publish = workflow.slice(workflow.indexOf('  publish:'), workflow.indexOf('  # ---', workflow.indexOf('  publish:')));
  assert.match(prepare, /name: Verify complete release evidence/);
  assert.match(prepare, /check-release-evidence\.mjs/);
  assert.match(publish, /check-release-evidence\.mjs/);
  assert.match(prepare, /--release-meta-dir release-meta/);
  assert.match(publish, /--release-meta-dir release-meta/);
});

test('evidence checks use the repository selected by GitHub, not a local default', () => {
  const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  publish:'));
  const publish = workflow.slice(workflow.indexOf('  publish:'), workflow.indexOf('  # ---', workflow.indexOf('  publish:')));
  assert.match(prepare, /--repository "\$\{\{ github\.repository \}\}"/);
  assert.match(publish, /--repository "\$\{\{ github\.repository \}\}"/);
});

test('latest.json uses Tauri updater archives instead of ordinary installers', () => {
  const manifest = workflow.slice(workflow.indexOf('Generate latest.json'), workflow.indexOf('actions/upload-artifact', workflow.indexOf('Generate latest.json')));
  assert.match(manifest, /darwin-aarch64-app/);
  assert.match(manifest, /darwin-x86_64-app/);
  assert.equal(tauriConfig.bundle.createUpdaterArtifacts, 'v1Compatible');
  assert.match(manifest, /windows-x86_64-nsis/);
  assert.match(manifest, /windows-x86_64-msi/);
  assert.match(manifest, /linux-x86_64-appimage/);
  assert.match(manifest, /setup\.exe\.zip/);
  assert.match(manifest, /\.msi\.zip/);
  assert.match(manifest, /\.AppImage\.tar\.gz/);
  assert.doesNotMatch(manifest, /win_nsis="[^"]*-setup\.exe"/);
});

test('macOS packages and collects the version-bound updater archive for its matrix target', () => {
  const pack = workflow.slice(workflow.indexOf('name: Package distributable tarball'), workflow.indexOf('name: Verify the published tarball'));
  const collect = workflow.slice(workflow.indexOf('name: Collect artifacts'), workflow.indexOf('name: dist-${{ matrix.triple }}'));
  assert.ok(pack.includes('OUT="${APP_NAME}_${VERSION}_${{ matrix.triple }}.tar.gz"'));
  assert.ok(pack.includes('TARBALL=$(pwd)/$OUT'));
  assert.ok(pack.includes('tauri signer sign --app-version "$VERSION" "$(pwd)/$OUT"'));
  assert.ok(collect.includes('mv "$TARBALL" "$TARBALL.sig" dist/'));
});

test('collection ships signatures for the archives named in latest.json', () => {
  const collect = workflow.slice(workflow.indexOf('name: Collect artifacts'), workflow.indexOf('name: dist-${{ matrix.triple }}'));
  for (const suffix of ['AppImage.tar.gz.sig', 'exe.zip.sig', 'msi.zip.sig']) {
    assert.ok(collect.includes(`-name '*.${suffix}'`));
  }
  assert.ok(!collect.includes("-name '*.sig'"));
});

test('release archives include licenses and the portable PDF font resources', () => {
  assert.equal(tauriConfig.bundle.resources['../../../NOTICE'], 'NOTICE');
  const licenseNames = ['EPL-2.0.txt', 'SIL-OFL-1.1.txt', 'CDLA-Permissive-2.0.txt'];
  for (const licenseName of licenseNames) {
    assert.equal(
      tauriConfig.bundle.resources['../../../LICENSES/' + licenseName],
      'LICENSES/' + licenseName,
    );
  }

  const macos = workflow.slice(
    workflow.indexOf('Verify the published tarball preserves app resources (macOS)'),
    workflow.indexOf('Package portable zip (Windows)'),
  );
  assert.match(macos, /Contents\/Resources\/NOTICE/);
  assert.match(macos, /cmp - NOTICE/);
  assert.match(macos, /Contents\/Resources\/LICENSES\/\$license/);
  assert.match(macos, /cmp "LICENSES\/\$license" -/);

  const windows = workflow.slice(
    workflow.indexOf('Package portable zip (Windows)'),
    workflow.indexOf('Collect artifacts'),
  );
  assert.match(windows, /Copy-Item .*"NOTICE"/);
  assert.match(windows, /\$licenseNames/);
  assert.match(windows, /\$licenseDir/);
  assert.match(windows, /Expand-Archive/);
  assert.match(windows, /Get-ChildItem .*NOTICE/);
  assert.match(windows, /portable archive NOTICE differs from repository NOTICE/);
  assert.match(windows, /Get-FileHash/);
  assert.match(windows, /portable archive license differs/);
  for (const licenseName of licenseNames) assert.ok(windows.includes(licenseName));
  assert.equal(tauriConfig.bundle.resources.fonts, 'fonts');
  assert.ok(windows.includes('Get-ChildItem -LiteralPath "apps/desktop/src-tauri/fonts"'));
  assert.ok(windows.includes('Copy-Item -LiteralPath $fonts.FullName -Destination $fontDir'));
  assert.ok(windows.includes('Join-Path $check "MarkdownBuddy\\fonts\\$($font.Name)"'));
  assert.match(windows, /portable archive font differs/);
});
