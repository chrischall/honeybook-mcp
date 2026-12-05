// The npm bin and the .mcpb bundle both boot and serve tools/list — the bundle
// copied alone, with no node_modules beside it, as an .mcpb host runs it.
import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  bin: 'dist/bundle.js',
  minTools: 20,
  mustInclude: ['honeybook_healthcheck', 'list_payments', 'use_magic_link'],
});
