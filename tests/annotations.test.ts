// fleet-audit#504: every tool states its hints explicitly (the fleet rules,
// checked by the kit's annotationProblems on the served tool list), and the
// deep-link tools (pay_invoice, sign_contract) and the credential-capture tools
// are not advertised as destructive.
import { beforeAll, describe, it, expect } from 'vitest';
import { annotationProblems, listRegisteredTools, type ListedTool } from '@chrischall/mcp-utils/test';
import { registrars } from '../src/tools/index.js';

let tools: ListedTool[];
const byName = (name: string) => tools.find((t) => t.name === name)?.annotations;

beforeAll(async () => {
  tools = await listRegisteredTools(registrars.map((r) => (s: Parameters<typeof r>[0]) => r(s, { projects: null })));
});

describe('tool annotations', () => {
  it('every tool follows the fleet annotation rules', () => {
    expect(tools.length).toBeGreaterThan(20);
    expect(annotationProblems(tools)).toEqual([]);
  });

  it('every write also states idempotentHint', () => {
    for (const t of tools.filter((x) => x.annotations?.readOnlyHint === false)) {
      expect(typeof t.annotations?.idempotentHint, `${t.name}.idempotentHint`).toBe('boolean');
    }
  });

  it('pay_invoice and sign_contract only return a deep link, so they are read-only', () => {
    for (const name of ['pay_invoice', 'sign_contract']) {
      expect(byName(name)).toMatchObject({ readOnlyHint: true, openWorldHint: true });
      expect(byName(name)?.destructiveHint).not.toBe(true);
    }
  });

  it('the capture tools only write the local credential store: not destructive, idempotent', () => {
    for (const name of ['use_magic_link', 'use_flow_link']) {
      expect(byName(name)).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    }
  });

  it('mark_messages_seen and send_message reach HoneyBook (open world)', () => {
    expect(byName('mark_messages_seen')?.openWorldHint).toBe(true);
    expect(byName('send_message')).toMatchObject({ destructiveHint: true, openWorldHint: true });
  });

  // The inverse test: a write is additive only if a later call in this tool set
  // restores the prior state. Nothing here marks a feed item UNseen, so the
  // unseen state mark_messages_seen clears cannot be put back.
  it('mark_messages_seen has no inverse tool, so it is destructive', () => {
    expect(tools.some((t) => /unseen|unread/.test(t.name))).toBe(false);
    expect(byName('mark_messages_seen')).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
  });
});
