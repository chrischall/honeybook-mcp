// Publish-time invariants that only fail once a tag exists: package.json
// files/bin, the plugin manifest's `mcpServers` key, `.mcp.json` launching the
// published package (never a dist/ path a git-source plugin install lacks,
// fleet-audit#1195), server.json's 100-char description and schema date, the
// mcpb manifest schema and roster, and release-please's version-bearing files.
// The checks are the fleet kit's (@chrischall/mcp-utils/test).
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  checkManifestRoster,
  checkPackaging,
  checkReleaseFiles,
  listRegisteredTools,
} from '@chrischall/mcp-utils/test';
import { registrars } from '../src/tools/index.js';

const root = join(import.meta.dirname, '..');

describe('packaging', () => {
  it('package.json, plugin.json, .mcp.json, server.json and manifest.json pass the fleet checks', () => {
    expect(checkPackaging({ root })).toEqual([]);
  });

  it('manifest.json lists exactly the served tools', async () => {
    const registered = await listRegisteredTools(registrars.map((r) => (s: Parameters<typeof r>[0]) => r(s, { projects: null })));
    expect(checkManifestRoster({ root, registered })).toEqual([]);
  });

  it('every version-bearing file is registered with release-please and in sync', () => {
    expect(checkReleaseFiles({ root, versionFiles: ['src/version.ts'] })).toEqual([]);
  });
});
