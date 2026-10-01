import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from './check-release-manifests.mjs';

const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8');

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
  assert.ok(publish.indexOf('Verify the reviewed build run') < publish.indexOf('download-artifact'));
  assert.ok(publish.indexOf('Verify the reviewed artifact and manifests') < publish.indexOf('gh release create'));
  assert.match(publish, /sha256sum --check SHA256SUMS/);
  assert.match(publish, /--artifacts-dir dist/);
});
