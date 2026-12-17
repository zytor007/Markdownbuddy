import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from './check-release-manifests.mjs';

const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const jobStart = workflow.indexOf('  licenses:');
const jobEnd = workflow.indexOf('  # ---', jobStart);
const licenseJob = workflow.slice(jobStart, jobEnd);

test('Rust license CI overrides cargo-deny-action default arguments', () => {
  assert.ok(jobStart >= 0 && jobEnd > jobStart);
  assert.match(licenseJob, /command: check/);
  assert.match(licenseJob, /arguments:\s*""/);
  assert.doesNotMatch(licenseJob, /arguments:\s*"--(?:all-features|locked)"/);
  assert.match(
    licenseJob,
    /EmbarkStudios\/cargo-deny-action@3c6349835b2b7b196a839186cb8b78e02f7b5f25 # v2\.1\.1/,
  );
});

test('the same desktop build must pass size, lazy chunks and cross-engine recovery gates', () => {
  const build = workflow.indexOf('run: pnpm build:desktop');
  assert.ok(build > 0);
  for (const task of ['pnpm perf:size', 'pnpm chunks:check', 'pnpm test:ui:recovery', 'pnpm perf\n']) {
    assert.ok(workflow.indexOf(task) > build, task);
  }
  assert.match(workflow, /cargo test --locked -p md-typst/);
});
