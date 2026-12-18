import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  asNumber,
  asString,
  briefLine,
  briefResult,
  briefWindowParams,
  inBriefWindow,
  minifiedResult,
  schemaOrigin,
  toIsoDateUtc,
} from '@chrischall/mcp-utils';
import { apiPath, getActiveClient } from '../client.js';
import type { ToolResult } from '../types.js';
import { moneyMeta } from './hints.js';
import { today } from './tasks.js';
import type { HoneyBookDeps, ProjectDirectory } from './project-labels.js';

type Raw = Record<string, unknown>;

const BRIEF_WHO_WROTE = 'File titles and payment descriptions are written by your vendor.';

/**
 * A due date as `YYYY-MM-DD`, or undefined when there is none to read.
 *
 * HoneyBook sends a due date as a DATE at midnight UTC
 * (`2026-06-01T00:00:00.000+00:00`), so the head is read lexically, never as
 * an instant in the user's zone (which is what `briefDate` does with a zoned
 * string, and would move every due date a day early west of UTC).
 */
function isoDate(v: unknown): string | undefined {
  const s = asString(v, { trim: true });
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : toIsoDateUtc(new Date(t));
}

/**
 * `paid`, `pending` (HoneyBook is still settling it), `overdue` (unpaid past
 * its due date, against `todayIso`) or `unpaid`.
 */
function paymentStatus(payment: Raw, todayIso: string): 'paid' | 'pending' | 'overdue' | 'unpaid' {
  if (payment.is_paid) return 'paid';
  if (payment.is_pending) return 'pending';
  const due = isoDate(payment.due_date);
  return due !== undefined && due < todayIso ? 'overdue' : 'unpaid';
}

/** The payment rows of one file; none when the file takes no payment. */
function paymentsOf(file: Raw): Raw[] {
  const payments = (file.payments_container as Raw | null | undefined)?.payments;
  return Array.isArray(payments) ? (payments as Raw[]) : [];
}

/**
 * One payment as one brief line (`briefLine`: `title — <ISO date | no date> —
 * <status>`, at most 120 characters, the title shortened first and escaped
 * when it would read as a note). The title is the file it is on, the
 * payment's own description and its amount; the status is `paymentStatus`'s.
 */
export function briefPaymentLine(file: Raw, payment: Raw, todayIso: string = today()): string {
  const fileTitle = asString(file.file_title, { trim: true });
  const description = asString(payment.count_description, { trim: true }) ?? asString(payment.description, { trim: true });
  const amount = asNumber(payment.amount) ?? asNumber(payment.grand_total);
  const currency = asString(file.currency, { trim: true });
  let title = [fileTitle, description].filter(Boolean).join(': ') || '(untitled)';
  if (amount !== undefined) title += ` (${amount}${currency ? ` ${currency}` : ''})`;
  return briefLine({ title, date: isoDate(payment.due_date), status: paymentStatus(payment, todayIso) });
}

/**
 * The portal's Payments tab: every payment on every file in the workspace,
 * paid or not. `/workspaces/<id>/payments` returns the files with their
 * `payments_container`; the per-payment rows are trimmed to what a client
 * reads off the page (payout bookkeeping and reminder timestamps dropped).
 *
 * `start` / `end` keep the payments due in that range, both days included. The
 * endpoint answers the whole schedule in one response and takes no date, so
 * the filter is here, on the same `isoDate` the brief line prints. What is
 * still owed and falls outside it (overdue, or with no due date) is counted
 * rather than silently dropped.
 */
export async function listPayments(
  args: { workspace_id: string; origin?: string; view?: 'full' | 'brief'; start?: string; end?: string },
  projects?: ProjectDirectory | null
): Promise<ToolResult> {
  const { start, end } = args;
  if (start !== undefined && end !== undefined && start > end) {
    throw new Error(`start (${start}) is after end (${end}); both are inclusive YYYY-MM-DD days.`);
  }
  // A project label (from the enum published at start) names its workspace
  // and its portal; an explicit origin still wins.
  const target = projects ? projects.resolve(args.workspace_id) : { workspace_id: args.workspace_id };
  const workspaceId = target.workspace_id;
  const client = await getActiveClient(args.origin ?? target.origin);
  const res = await client.request<{ workspace_files?: Raw[] } | null>(
    'GET',
    apiPath`/api/v2/workspaces/${workspaceId}/payments`
  );
  const workspaceFiles = res?.workspace_files ?? [];
  const todayIso = today();
  const ranged = start !== undefined || end !== undefined;
  const inRange = (p: Raw) => inBriefWindow(isoDate(p.due_date), start, end);
  const left = workspaceFiles.flatMap(paymentsOf).filter((p) => !inRange(p));
  const overdueLeft = left.filter((p) => paymentStatus(p, todayIso) === 'overdue').length;
  const undatedLeft = left.filter((p) => !p.is_paid && isoDate(p.due_date) === undefined).length;

  if (args.view === 'brief') {
    const lines = workspaceFiles.flatMap((f) =>
      paymentsOf(f)
        .filter(inRange)
        .map((p) => briefPaymentLine(f, p, todayIso))
    );
    const count = (n: number, what: string) => `${n} ${what} payment${n === 1 ? '' : 's'}`;
    const header = [
      ...(overdueLeft ? [`${count(overdueLeft, 'overdue')} due outside these dates, not shown`] : []),
      ...(undatedLeft ? [`${count(undatedLeft, 'unpaid')} with no due date, not shown`] : []),
    ];
    // File titles and payment descriptions are the vendor's text, so the lines
    // ride the fleet's untrusted-data envelope as `data: string[]`.
    return briefResult(lines, { whoWrote: BRIEF_WHO_WROTE, header });
  }
  // Totals are kept PER CURRENCY: each file names its own, and a workspace
  // can mix them, so one bare number would be in no currency at all.
  const totals: Record<string, { paid: number; unpaid: number }> = {};
  const files = workspaceFiles.map((f) => {
    const container = (f.payments_container ?? null) as Raw | null;
    const currency = typeof f.currency === 'string' && f.currency ? f.currency : 'unknown';
    const payments = paymentsOf(f).filter(inRange).map((p) => {
      const amount = asNumber(p.amount) ?? asNumber(p.grand_total) ?? 0;
      const t = (totals[currency] ??= { paid: 0, unpaid: 0 });
      if (p.is_paid) t.paid += amount;
      else t.unpaid += amount;
      return {
        _id: p._id,
        description: p.count_description ?? null,
        amount: p.amount ?? null,
        grand_total: p.grand_total ?? null,
        tip_paid: p.tip_paid ?? null,
        due_date: p.due_date ?? null,
        is_paid: p.is_paid ?? null,
        is_pending: p.is_pending ?? null,
        charge_date: p.charge_date ?? null,
        charge_description: p.charge_description ?? null,
        invoice: p.invoice ?? null,
      };
    });
    return {
      file_id: f._id,
      file_title: f.file_title,
      file_type: f.file_type,
      status: f.status,
      currency: f.currency,
      has_pending_payment: f.has_pending_payment ?? null,
      unpaid_payments_left: container?.unpaid_payments_left ?? null,
      payments,
    };
  });
  const range = ranged
    ? { range: { start, end, overdue_not_shown: overdueLeft, undated_unpaid_not_shown: undatedLeft } }
    : {};
  return minifiedResult({ workspace_id: workspaceId, ...range, totals, files });
}

const WORKSPACE_DESC = 'The workspace _id (from list_projects).';

/**
 * `workspace_id` publishes the project LABELS as a JSON Schema `enum` when the
 * server could list them at start, via `.meta()`. With no listing the property
 * is published plain: an empty `enum` is invalid JSON Schema.
 *
 * The enum holds the NAMES only, each project once — the gateway reads a
 * top-level `enum` and nothing else, and adding the ids would make a host that
 * fans out over the enum's values read every project twice. So the schema
 * contract is the names, and that is what the description says. The server
 * stays lenient underneath: the runtime schema is still any string, and the
 * handler resolves a workspace _id from list_projects through
 * `ProjectDirectory.resolve`, so a caller that does not validate against the
 * schema may still send the raw id.
 */
function workspaceIdArg(projects: ProjectDirectory | null | undefined) {
  if (!projects) return z.string().describe(WORKSPACE_DESC);
  return z
    .string()
    .describe(
      'The project, by name as listed here. The server also resolves a workspace _id from list_projects, ' +
        'but this schema offers the names only.'
    )
    .meta({ enum: projects.labels });
}

export function registerPaymentTools(server: McpServer, deps: HoneyBookDeps = {}): void {
  const projects = deps.projects ?? null;
  server.registerTool(
    'list_payments',
    {
      description:
        'Payment schedule for a workspace — the portal\'s Payments tab: each file\'s payments with amount, ' +
        'due date, paid/pending state, how it was paid and the invoice number, plus paid/unpaid totals per currency. ' +
        'With start and/or end, only the payments due on those days (totals included), plus a count of the ' +
        'overdue and undated unpaid ones left out. ' +
        'To pay one, use pay_invoice.',
      inputSchema: z.object({
        workspace_id: workspaceIdArg(projects),
        origin: schemaOrigin.describe(
          'Portal origin (e.g. https://<vendor>.hbportal.co). Optional when only one session is active, or when workspace_id is a listed project name.'
        ),
        ...briefWindowParams(),
        view: z
          .enum(['full', 'brief'])
          .optional()
          .describe(
            '"full" (default): the files, payments and per-currency totals. "brief": one line per payment — ' +
              'file: description (amount) — due <ISO date or "no date"> — <paid|pending|overdue|unpaid>, ' +
              'inside the untrusted-data envelope as data: string[]; "-- none" when there is no payment, and other "-- " lines count what start/end left out.'
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: moneyMeta('whats-due', {
        canonical: true,
        subject: 'workspace_id',
        when: { start: 'start', end: 'end' },
        aliases: ['payments', 'payment due', 'what do i owe', 'deposit', 'balance due', 'installment', 'vendor bill'],
      }),
    },
    (args) => listPayments(args, projects)
  );
}
