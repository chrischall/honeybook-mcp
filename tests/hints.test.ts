// Context-group hints (`_meta.mint`, the mcp-host context-groups contract),
// asserted against the SERVED tool list — what a host actually sees — for
// every registrar the server runs, so a new tool cannot skip the decision.
// The contract rules are the fleet kit's (expectMintHintContract); the intent
// table below is this server's decision.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createTestHarness,
  expectCanonicalReadContract,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  type ListedTool,
} from '@chrischall/mcp-utils/test';
import * as clientModule from '../src/client.js';
import { registrars } from '../src/tools/index.js';
import {
  buildProjectDirectory,
  loadProjectDirectory,
  type ProjectDirectory,
  type ProjectRow,
} from '../src/tools/project-labels.js';
import { briefPaymentLine } from '../src/tools/payments.js';
import { listAllProjects } from '../src/tools/project-labels.js';
import { sessionStore } from '../src/sessions.js';

type Listed = ListedTool & { inputSchema: { properties?: Record<string, any> }; _meta?: { mint?: Record<string, any> } };

async function served(projects: ProjectDirectory | null = null): Promise<Listed[]> {
  return (await listRegisteredTools(registrars.map((r) => (s: Parameters<typeof r>[0]) => r(s, { projects })))) as Listed[];
}

/** The intent every tool declares — this table is the decision; the kit checks the contract. */
const EXPECTED_INTENT: Record<string, string> = {
  use_magic_link: 'other',
  list_active_sessions: 'lookup',
  use_flow_link: 'other',
  get_flow: 'lookup',
  list_workspace_files: 'lookup',
  get_workspace_file: 'lookup',
  get_workspace: 'lookup',
  list_payment_methods: 'lookup',
  sign_contract: 'other',
  pay_invoice: 'other',
  list_projects: 'lookup',
  get_project: 'lookup',
  list_messages: 'whats-new',
  get_message: 'lookup',
  send_message: 'send',
  mark_messages_seen: 'change',
  list_meetings: 'whats-on',
  list_tasks: 'whats-due',
  list_notes: 'lookup',
  list_attachments: 'lookup',
  list_payments: 'whats-due',
};

function byIntent(table: Record<string, string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, intent] of Object.entries(table)) (out[intent] ??= []).push(name);
  for (const names of Object.values(out)) names.sort();
  return out;
}

const BRIEF_LINE = /^.+ — (\d{4}-\d{2}-\d{2}|no date) — (paid|pending|unpaid|overdue)$/;

describe('_meta.mint on the served tool list', () => {
  it('every hint meets the mcp-host contract, all in the money group', async () => {
    expectMintHintContract(await served(), { prefix: 'honeybook', domain: 'money' });
  });

  it('every tool declares the intent in the table, so a new tool cannot skip the decision', async () => {
    const report = mintHintReport(await served(), { prefix: 'honeybook', domain: 'money' });
    const sorted = Object.fromEntries(Object.entries(report.byIntent).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted).toEqual(byIntent(EXPECTED_INTENT));
  });

  it('the healthcheck joins no group', async () => {
    const hc = (await served()).find((t) => t.name === 'honeybook_healthcheck');
    expect(hc).toBeDefined();
    expect(hc!._meta?.mint).toBeUndefined();
  });

  it('no alias is a tool name', async () => {
    for (const t of await served()) {
      for (const a of (t._meta?.mint?.aliases ?? []) as string[]) {
        expect(EXPECTED_INTENT, `${t.name}: alias "${a}" is a tool name`).not.toHaveProperty(a);
      }
    }
  });

  it('the one canonical read is the payment schedule, for what’s due', async () => {
    const tools = await served();
    expect(mintHintReport(tools, { prefix: 'honeybook' }).canonical).toEqual(['list_payments']);
    expect(tools.find((t) => t.name === 'list_payments')!._meta!.mint).toEqual({
      domain: 'money',
      intent: 'whats-due',
      canonical: true,
      subject: 'workspace_id',
      when: { start: 'start', end: 'end' },
      aliases: ['payments', 'payment due', 'what do i owe', 'deposit', 'balance due', 'installment', 'vendor bill'],
    });
  });

  it('every canonical read has a recorded decision: ranged or standing', async () => {
    // Payments carry a due date each, so "what's due this week" is a real range.
    expectCanonicalReadContract(await served(), { list_payments: 'ranged' });
  });
});

describe('list_payments view: "brief"', () => {
  let fakeClient: { request: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    fakeClient = { request: vi.fn() };
    vi.spyOn(clientModule, 'getActiveClient').mockResolvedValue(fakeClient as unknown as clientModule.HoneyBookClient);
  });
  afterEach(() => vi.restoreAllMocks());

  const PAYMENTS = {
    workspace_files: [
      { _id: 'brochure', file_title: 'Brochure', file_type: 'brochure', currency: 'USD', payments_container: null },
      {
        _id: 'proposal',
        file_title: 'Photography Proposal',
        file_type: 'proposal',
        currency: 'USD',
        payments_container: {
          payments: [
            { _id: 'p1', due_date: '2026-04-25', amount: 500, is_paid: true, count_description: '1 of 3 payments / Retainer' },
            { _id: 'p2', due_date: '2026-06-01T00:00:00.000+00:00', amount: 750, is_paid: false, is_pending: true, count_description: '2 of 3 payments' },
            { _id: 'p3', due_date: null, amount: 750, is_paid: false, count_description: '3 of 3 payments' },
          ],
        },
      },
    ],
  };

  it('answers one line per payment, ≤ 120 chars, "title — <ISO date | no date> — <status>"', async () => {
    fakeClient.request.mockResolvedValueOnce(PAYMENTS);
    const h = await createTestHarness((server) => {
      for (const register of registrars) register(server, { projects: null });
    });
    try {
      const res = (await h.callTool('list_payments', { workspace_id: 'ws_1', view: 'brief' })) as {
        content: Array<{ text: string }>;
      };
      // File titles and payment descriptions are the vendor's text, so the
      // lines ride the fleet's untrusted-data envelope, minified, note first.
      const text = res.content[0].text;
      expect(text).not.toContain('\n  ');
      const body = JSON.parse(text) as { untrusted_content: boolean; note: string; data: string[] };
      expect(Object.keys(body)).toEqual(['untrusted_content', 'note', 'data']);
      expect(body.untrusted_content).toBe(true);
      expect(body.note).toMatch(/vendor/);
      const lines = body.data;
      expect(lines).toEqual([
        'Photography Proposal: 1 of 3 payments / Retainer (500 USD) — 2026-04-25 — paid',
        'Photography Proposal: 2 of 3 payments (750 USD) — 2026-06-01 — pending',
        'Photography Proposal: 3 of 3 payments (750 USD) — no date — unpaid',
      ]);
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(120);
        expect(line).toMatch(BRIEF_LINE);
      }
    } finally {
      await h.close();
    }
  });

  it('calls an unpaid payment past its due date overdue, and shortens a long title to fit 120', () => {
    const file = { file_title: 'X'.repeat(200), currency: 'EUR' };
    const line = briefPaymentLine(file, { due_date: '2026-01-02', amount: 10, is_paid: false }, '2026-03-01');
    expect(line.length).toBeLessThanOrEqual(120);
    expect(line).toMatch(BRIEF_LINE);
    expect(line.endsWith(' — 2026-01-02 — overdue')).toBe(true);
    expect(briefPaymentLine({}, {}, '2026-03-01')).toBe('(untitled) — no date — unpaid');
  });

  it('answers the single note line "-- none" inside the envelope when there is no payment', async () => {
    fakeClient.request.mockResolvedValueOnce({ workspace_files: [PAYMENTS.workspace_files[0]] });
    const h = await createTestHarness((server) => {
      for (const register of registrars) register(server, { projects: null });
    });
    try {
      const res = (await h.callTool('list_payments', { workspace_id: 'ws_1', view: 'brief' })) as {
        content: Array<{ text: string }>;
      };
      const body = JSON.parse(res.content[0].text) as { untrusted_content: boolean; data: string[] };
      expect(body.untrusted_content).toBe(true);
      expect(body.data).toEqual(['-- none']);
    } finally {
      await h.close();
    }
  });

  it('escapes a title that starts with "-- " or "\\" with one leading backslash', () => {
    expect(briefPaymentLine({ file_title: '-- none' }, {}, '2026-03-01')).toBe('\\-- none — no date — unpaid');
    expect(briefPaymentLine({ file_title: '\\x' }, {}, '2026-03-01')).toBe('\\\\x — no date — unpaid');
    const long = briefPaymentLine({ file_title: '-- ' + 'Y'.repeat(200) }, {}, '2026-03-01');
    expect(long.startsWith('\\-- Y')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(120);
  });
});

describe('list_payments start / end', () => {
  let request: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 20, 12) });
    request = vi.fn();
    vi.spyOn(clientModule, 'getActiveClient').mockResolvedValue({ request } as unknown as clientModule.HoneyBookClient);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const row = (count_description: string, due_date: string | null, extra: Record<string, unknown> = {}) => ({
    _id: count_description,
    count_description,
    due_date,
    amount: 100,
    is_paid: false,
    ...extra,
  });
  const files = (...payments: unknown[]) => ({
    workspace_files: [{ _id: 'f1', file_title: 'Gala', currency: 'USD', payments_container: { payments } }],
  });
  const SCHEDULE = files(
    row('before', '2026-05-31T00:00:00.000+00:00'),
    row('first day', '2026-06-01T00:00:00.000+00:00'),
    row('last day', '2026-06-30T00:00:00.000+00:00', { is_paid: true }),
    row('after', '2026-07-01')
  );

  async function call(args: Record<string, unknown>, body: unknown) {
    request.mockResolvedValue(body);
    const h = await createTestHarness((server) => {
      for (const register of registrars) register(server, { projects: null });
    });
    try {
      return (await h.callTool('list_payments', { workspace_id: 'ws_1', ...args })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
    } finally {
      await h.close();
    }
  }
  const brief = async (args: Record<string, unknown>, body: unknown): Promise<string[]> =>
    JSON.parse((await call({ view: 'brief', ...args }, body)).content[0].text).data;

  it('keeps both inclusive ends and leaves out the days either side, with one unchanged request', async () => {
    expect(await brief({ start: '2026-06-01', end: '2026-06-30' }, SCHEDULE)).toEqual([
      'Gala: first day (100 USD) — 2026-06-01 — unpaid',
      'Gala: last day (100 USD) — 2026-06-30 — paid',
    ]);
    expect(request.mock.calls).toEqual([['GET', '/api/v2/workspaces/ws_1/payments']]);
  });

  it('leaves an omitted end open', async () => {
    expect(await brief({ start: '2026-07-01' }, SCHEDULE)).toEqual(['Gala: after (100 USD) — 2026-07-01 — unpaid']);
    expect(await brief({ end: '2026-05-31' }, SCHEDULE)).toEqual(['Gala: before (100 USD) — 2026-05-31 — unpaid']);
  });

  it('notes the overdue and the undated open payments the range leaves out, not the paid ones', async () => {
    const body = files(
      row('late', '2026-05-19'),
      row('late but paid', '2026-05-01', { is_paid: true }),
      row('settling', '2026-05-02', { is_pending: true }),
      row('due today', '2026-05-20'),
      row('someday', null),
      row('someday too', null),
      row('undated paid', null, { is_paid: true })
    );
    const notes = [
      '-- 1 overdue payment due outside these dates, not shown',
      '-- 2 unpaid payments with no due date, not shown',
    ];
    expect(await brief({ start: '2026-06-01', end: '2026-06-30' }, body)).toEqual([...notes, '-- none']);
    // A window in the past leaves out what fell overdue after it too.
    expect(await brief({ end: '2026-05-10' }, body)).toEqual([
      ...notes,
      'Gala: late but paid (100 USD) — 2026-05-01 — paid',
      'Gala: settling (100 USD) — 2026-05-02 — pending',
    ]);
    // An overdue payment INSIDE the range is a line, not a note.
    expect(await brief({ start: '2026-05-19', end: '2026-05-19' }, body)).toEqual([
      notes[1],
      'Gala: late (100 USD) — 2026-05-19 — overdue',
    ]);
  });

  it('with no dates lists everything, with no note', async () => {
    expect(await brief({}, files(row('late', '2026-05-19'), row('someday', null)))).toEqual([
      'Gala: late (100 USD) — 2026-05-19 — overdue',
      'Gala: someday (100 USD) — no date — unpaid',
    ]);
  });

  it('applies to the full view too: payments and totals for the range, and what it left out', async () => {
    const body = files(
      row('late', '2026-05-19'),
      row('first day', '2026-06-01'),
      row('last day', '2026-06-30', { is_paid: true }),
      row('someday', null)
    );
    const full = JSON.parse((await call({ start: '2026-06-01', end: '2026-06-30' }, body)).content[0].text);
    expect(full.range).toEqual({ start: '2026-06-01', end: '2026-06-30', overdue_not_shown: 1, undated_unpaid_not_shown: 1 });
    expect(full.totals).toEqual({ USD: { paid: 100, unpaid: 100 } });
    expect(full.files[0].payments.map((p: { _id: string }) => p._id)).toEqual(['first day', 'last day']);

    const all = JSON.parse((await call({}, body)).content[0].text);
    expect(Object.keys(all)).toEqual(['workspace_id', 'totals', 'files']);
    expect(all.files[0].payments).toHaveLength(4);
  });

  it('refuses a range that ends before it starts, and a date that is not YYYY-MM-DD', async () => {
    const inverted = await call({ start: '2026-06-30', end: '2026-06-01' }, SCHEDULE);
    expect(inverted.isError).toBe(true);
    expect(inverted.content[0].text).toMatch(/start .*2026-06-30.* after end/);
    expect((await call({ start: '06/01/2026' }, SCHEDULE)).isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('briefPaymentLine on the shared brief contract', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reads a midnight-UTC due date as the date it names, whatever the user zone', () => {
    vi.stubEnv('MCP_USER_TZ', 'America/Los_Angeles');
    expect(briefPaymentLine({ file_title: 'Gala' }, { due_date: '2026-06-01T00:00:00.000+00:00' }, '2026-03-01')).toBe(
      'Gala — 2026-06-01 — unpaid'
    );
  });

  it('escapes a bare "--" title, which the date tail would otherwise turn into a note', () => {
    expect(briefPaymentLine({ file_title: '--' }, {}, '2026-03-01')).toBe('\\-- — no date — unpaid');
  });

  it('flattens a multi-line vendor title onto one line', () => {
    expect(briefPaymentLine({ file_title: 'Spring\nGala' }, {}, '2026-03-01')).toBe('Spring Gala — no date — unpaid');
  });
});

describe('project labels on list_payments’ workspace_id', () => {
  const ROWS: ProjectRow[] = [
    { label: 'Spring Gala', workspace_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', origin: 'https://vendor-one.hbportal.co' },
    { label: 'Office Party', workspace_id: 'bbbbbbbbbbbbbbbbbbbbbbbb', origin: 'https://vendor-one.hbportal.co' },
    { label: 'Spring Gala', workspace_id: 'cccccccccccccccccccccccc', origin: 'https://vendor-two.hbportal.co' },
  ];

  it('labels each project once, disambiguating a shared name with the vendor', () => {
    expect(buildProjectDirectory(ROWS)!.labels).toEqual([
      'Spring Gala (vendor-one)',
      'Office Party',
      'Spring Gala (vendor-two)',
    ]);
  });

  it('never builds an empty directory', () => {
    expect(buildProjectDirectory([])).toBeNull();
  });

  it('resolves a label (any case) to its workspace and portal, passes a raw id through, refuses anything else', () => {
    const dir = buildProjectDirectory(ROWS)!;
    expect(dir.resolve(' office party ')).toEqual({ workspace_id: 'bbbbbbbbbbbbbbbbbbbbbbbb', origin: 'https://vendor-one.hbportal.co' });
    expect(dir.resolve('cccccccccccccccccccccccc')).toEqual({ workspace_id: 'cccccccccccccccccccccccc', origin: 'https://vendor-two.hbportal.co' });
    expect(dir.resolve('dddddddddddddddddddddddd')).toEqual({ workspace_id: 'dddddddddddddddddddddddd' });
    expect(() => dir.resolve('Birthday')).toThrow(/No HoneyBook project named "Birthday".*Office Party/);
  });

  it('answers null — no enum — when the listing fails, is empty or misses its deadline', async () => {
    expect(await loadProjectDirectory(async () => { throw new Error('no session'); })).toBeNull();
    expect(await loadProjectDirectory(async () => [])).toBeNull();
    expect(await loadProjectDirectory(() => new Promise<ProjectRow[]>(() => {}), 10)).toBeNull();
    expect((await loadProjectDirectory(async () => ROWS))!.labels).toHaveLength(3);
  });

  it('publishes the labels as an enum on workspace_id, and the plain property without a listing', async () => {
    const dir = buildProjectDirectory(ROWS);
    const withEnum = (await served(dir)).find((t) => t.name === 'list_payments')!;
    expect(withEnum.inputSchema.properties!.workspace_id.enum).toEqual(dir!.labels);
    const plain = (await served(null)).find((t) => t.name === 'list_payments')!;
    expect(plain.inputSchema.properties!.workspace_id).not.toHaveProperty('enum');
    expect(plain.inputSchema.properties!.workspace_id.type).toBe('string');
  });

  it('a label reads that project’s workspace on its own portal', async () => {
    const fakeClient = { request: vi.fn().mockResolvedValue({ workspace_files: [] }) };
    const spy = vi
      .spyOn(clientModule, 'getActiveClient')
      .mockResolvedValue(fakeClient as unknown as clientModule.HoneyBookClient);
    const dir = buildProjectDirectory(ROWS);
    const h = await createTestHarness((server) => {
      for (const register of registrars) register(server, { projects: dir });
    });
    try {
      await h.callTool('list_payments', { workspace_id: 'Spring Gala (vendor-two)' });
      expect(spy).toHaveBeenCalledWith('https://vendor-two.hbportal.co');
      expect(fakeClient.request).toHaveBeenCalledWith('GET', '/api/v2/workspaces/cccccccccccccccccccccccc/payments');
    } finally {
      await h.close();
      vi.restoreAllMocks();
    }
  });

  it('says the names are the schema contract while the server still resolves a raw id', async () => {
    const dir = buildProjectDirectory(ROWS);
    const property = (await served(dir)).find((t) => t.name === 'list_payments')!.inputSchema.properties!.workspace_id;
    expect(property.enum).not.toContain('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(property.description).toBe(
      'The project, by name as listed here. The server also resolves a workspace _id from list_projects, ' +
        'but this schema offers the names only.'
    );
  });

  it('the handler still accepts a raw workspace id when the enum is published', async () => {
    const fakeClient = { request: vi.fn().mockResolvedValue({ workspace_files: [] }) };
    const spy = vi
      .spyOn(clientModule, 'getActiveClient')
      .mockResolvedValue(fakeClient as unknown as clientModule.HoneyBookClient);
    const dir = buildProjectDirectory(ROWS);
    const h = await createTestHarness((server) => {
      for (const register of registrars) register(server, { projects: dir });
    });
    try {
      // A listed id reads on its own portal; an unlisted id passes through.
      const listed = (await h.callTool('list_payments', { workspace_id: 'cccccccccccccccccccccccc' })) as { isError?: boolean };
      expect(listed.isError).toBeFalsy();
      expect(spy).toHaveBeenLastCalledWith('https://vendor-two.hbportal.co');
      expect(fakeClient.request).toHaveBeenLastCalledWith('GET', '/api/v2/workspaces/cccccccccccccccccccccccc/payments');
      const unlisted = (await h.callTool('list_payments', { workspace_id: 'dddddddddddddddddddddddd' })) as { isError?: boolean };
      expect(unlisted.isError).toBeFalsy();
      expect(fakeClient.request).toHaveBeenLastCalledWith('GET', '/api/v2/workspaces/dddddddddddddddddddddddd/payments');
    } finally {
      await h.close();
      vi.restoreAllMocks();
    }
  });

  it('carries the id too when one vendor repeats a project name', () => {
    const o = 'https://vendor-one.hbportal.co';
    expect(
      buildProjectDirectory([
        { label: 'Gala', workspace_id: 'eeeeeeeeeeeeeeeeeeeeeeee', origin: o },
        { label: 'gala', workspace_id: 'ffffffffffffffffffffffff', origin: o },
      ])!.labels
    ).toEqual(['Gala (vendor-one, eeeeeeeeeeeeeeeeeeeeeeee)', 'gala (vendor-one, ffffffffffffffffffffffff)']);
  });

  it('lists every page of every captured portal session', async () => {
    sessionStore.resetForTest();
    sessionStore.add({ portalOrigin: 'https://vendor-one.hbportal.co', companyName: 'One', authToken: 't1', userId: 'u1', capturedAt: 1 });
    sessionStore.add({ portalOrigin: 'https://vendor-two.hbportal.co', companyName: 'Two', authToken: 't2', userId: 'u2', capturedAt: 2 });
    const pages: Record<string, unknown[]> = {
      'https://vendor-one.hbportal.co': [
        { data: [{ workspace_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', event_name: ' Spring Gala ' }], last_page: false, total_pages: 2 },
        { data: [{ workspace_id: 'bbbbbbbbbbbbbbbbbbbbbbbb', event_name: '' }, { event_name: 'no workspace' }], last_page: true },
      ],
      'https://vendor-two.hbportal.co': [{ data: [{ workspace_id: 'cccccccccccccccccccccccc', event_name: 'Office Party' }] }],
    };
    const spy = vi.spyOn(clientModule, 'getActiveClient').mockImplementation(async (origin?: string) => {
      const queue = pages[origin!];
      return { request: vi.fn(async () => queue.shift()) } as unknown as clientModule.HoneyBookClient;
    });
    try {
      expect(await listAllProjects()).toEqual([
        { label: 'Spring Gala', workspace_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', origin: 'https://vendor-one.hbportal.co' },
        { label: 'bbbbbbbbbbbbbbbbbbbbbbbb', workspace_id: 'bbbbbbbbbbbbbbbbbbbbbbbb', origin: 'https://vendor-one.hbportal.co' },
        { label: 'Office Party', workspace_id: 'cccccccccccccccccccccccc', origin: 'https://vendor-two.hbportal.co' },
      ]);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      sessionStore.resetForTest();
    }
  });
});
