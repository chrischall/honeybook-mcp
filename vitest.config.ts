import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

export default defineFleetConfig({
  setupFiles: ['./tests/setup.ts'],
  test: { coverage: { provider: 'v8' } },
});
