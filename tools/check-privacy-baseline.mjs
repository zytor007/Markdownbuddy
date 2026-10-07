#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function requireText(text, pattern, label) {
  if (!pattern.test(text)) throw new Error(`privacy baseline missing ${label}`);
}

export function validateDesktopCsp(csp) {
  if (typeof csp !== 'string' || !csp.includes("default-src 'self'") || !csp.includes("script-src 'self'")) {
    throw new Error('Tauri CSP must keep document and scripts same-origin');
  }
  if (/script-src[^;]*unsafe-eval/.test(csp)) throw new Error('Tauri CSP must not allow unsafe-eval');
  const directives = csp.split(';').map((part) => part.trim());
  const imgDirective = directives.find((part) => part.startsWith('img-src '));
  const imgSources = imgDirective?.split(/\s+/).slice(1) ?? [];
  if (!imgSources.includes('https:')) throw new Error('Tauri CSP must allow documented HTTPS remote images');
  const arbitraryHttpSources = imgSources.filter((source) => source.startsWith('http:') && source !== 'http://asset.localhost');
  if (arbitraryHttpSources.length > 0) throw new Error('Tauri CSP must not allow arbitrary HTTP remote images');

  const connectDirective = directives.find((part) => part.startsWith('connect-src '));
  const connectSources = connectDirective?.split(/\s+/).slice(1) ?? [];
  if (!connectSources.includes('http://asset.localhost')) {
    throw new Error('Tauri CSP must allow fetch access to local document assets');
  }
  const arbitraryHttpConnections = connectSources.filter(
    (source) => source.startsWith('http:') && !['http://asset.localhost', 'http://ipc.localhost'].includes(source),
  );
  if (arbitraryHttpConnections.length > 0) {
    throw new Error('Tauri CSP must not allow arbitrary HTTP connections');
  }
}

export function checkPrivacyBaseline(repoRoot = REPO_ROOT) {
  const privacy = readFileSync(join(repoRoot, 'PRIVACY.md'), 'utf8');
  const support = readFileSync(join(repoRoot, 'SUPPORT.md'), 'utf8');
  const tauri = JSON.parse(readFileSync(
    join(repoRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'),
    'utf8',
  ));
  const render = readFileSync(join(repoRoot, 'packages', 'md-render', 'src', 'render.ts'), 'utf8');
  const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const desktopPackage = JSON.parse(readFileSync(
    join(repoRoot, 'apps', 'desktop', 'package.json'),
    'utf8',
  ));

  requireText(privacy, /does not send Markdown files/i, 'local-file data boundary');
  requireText(privacy, /no built-in analytics, advertising, crash reporter,\s+telemetry/i, 'no telemetry claim');
  requireText(privacy, /latest\/download\/latest\.json/, 'updater endpoint');
  requireText(privacy, /remote image/i, 'remote image disclosure');
  requireText(support, /signing\s+keys/i, 'support redaction guidance');
  requireText(support, /SHA256SUMS/i, 'release evidence support guidance');

  const updaterEndpoint = tauri.plugins?.updater?.endpoints?.[0];
  if (typeof updaterEndpoint !== 'string' || !privacy.includes(updaterEndpoint)) {
    throw new Error('PRIVACY.md must name the configured updater endpoint');
  }
  const csp = tauri.app?.security?.csp;
  validateDesktopCsp(csp);
  requireText(privacy, /plain external `http` images are blocked/i, 'HTTP remote image CSP boundary');
  if (!/html\s*:\s*false/.test(render)) throw new Error('Markdown renderer must keep raw HTML disabled');

  const dependencyText = JSON.stringify({
    root: packageJson.dependencies,
    desktop: desktopPackage.dependencies,
  }).toLowerCase();
  for (const name of ['sentry', 'posthog', 'segment', 'mixpanel', 'amplitude']) {
    if (dependencyText.includes(name)) throw new Error(`unexpected telemetry dependency: ${name}`);
  }

  return { updaterEndpoint, rawHtmlDisabled: true, localAssetFetchAllowed: true, telemetryDependencies: 0 };
}

function invokedDirectly() {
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
    const result = checkPrivacyBaseline();
    process.stdout.write(`privacy baseline passed: updater=${result.updaterEndpoint}, raw-html=disabled, telemetry-dependencies=${result.telemetryDependencies}\n`);
  } catch (error) {
    process.stderr.write(`privacy baseline failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
