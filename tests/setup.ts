// Global test setup — runs before any test module is imported.
//
// `src/sessions.ts` builds its `sessionStore` singleton at import time from
// `HONEYBOOK_SESSIONS_DIR`, defaulting to the developer's REAL credential store
// (`~/.honeybook-mcp`). So the temp dir is applied NOW, before `src/*` is
// imported (isolateStateDir re-applies it before every test), and the home
// tripwire fails the suite if a test ever writes the real store anyway.
import { CONFIRM_ENV_KEYS, installHomeLeakGuard, isolateStateDir } from '@chrischall/mcp-utils/test';

const { dir, realHome } = isolateStateDir({
  prefix: 'honeybook-mcp-test-',
  env: { HONEYBOOK_SESSIONS_DIR: (d) => d },
});
process.env.HONEYBOOK_SESSIONS_DIR = dir;
installHomeLeakGuard({ home: realHome, stateDirs: ['.honeybook-mcp'] });

// A confirm mode set in the developer's shell must not change what the
// confirm-flow tests see; each file restores them with restoreEnvAfterEach.
for (const key of CONFIRM_ENV_KEYS) delete process.env[key];
