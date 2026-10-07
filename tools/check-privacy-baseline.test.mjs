import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkPrivacyBaseline } from './check-privacy-baseline.mjs';

test('privacy and security baseline is wired to the current application', () => {
  const result = checkPrivacyBaseline();
  assert.equal(result.rawHtmlDisabled, true);
  assert.equal(result.localAssetFetchAllowed, true);
  assert.equal(result.telemetryDependencies, 0);
  assert.match(result.updaterEndpoint, /^https:\/\/github\.com\//);
});

test('the documented remote-image policy matches the CSP', () => {
  assert.doesNotThrow(() => checkPrivacyBaseline());
});
