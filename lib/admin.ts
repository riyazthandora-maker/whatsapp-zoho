import PDFDocument from 'pdfkit';
import { supabase } from './supabase';
import { syncCustomers } from './sync';
import { getAllOpenTasks, getOpenTasksByRepName, addToAllowlist, setDunningFilterMode, clearAllowlist, getAllowlistedPhones, getDunningFilterMode, getPhonesForSalesExec, normalizePhone as normPhone } from './dunning';
import { runDunningJob } from './dunning-runner';
import { getFollowupSchedule, updateFollowupSchedule } from './dunning-config';

export type AdminCommand =
  | { type: 'add_rep'; name: string; phone: string }
  | { type: 'remove_rep'; phone: string }
  | { type: 'list_reps' }
  | { type: 'audit'; limit: number }
  | { type: 'sync' }
  | { type: 'run_dunning' }
  | { type: 'tasks' }
  | { type: 'tasks_of'; name: string }
  | { type: 'allow_phones'; raw: string }
  | { type: 'allow_rep'; name: string }
  | { type: 'allow_all' }
  | { type: 'allow_on' }
  | { type: 'allow_status' }
  | { type: 'allow_clear' }
  | { type: 'dunning_status' }
  | { type: 'dunning_config' }
  | { type: 'set_dunning_advance'; days: number }
  | { type: 'set_dunning_followup'; n: 1 | 2 | 3; days: number }
  | { type: 'set_dunning_holiday_add'; date: string }
  | { type: 'set_dunning_holiday_remove'; date: string }
  | { type: 'set_dunning_holiday_clear' }
  | { type: 'help' }
  | { type: 'unknown' };

export function parseAdminCommand(text: string): AdminCommand {
  const t = text.trim();

  // add rep <Name>, <phone>
  const addMatch = t.match(/^add\s+rep\s+(.+),\s*(\+?\d[\d\s\-()+]{6,})/i);
  if (addMatch) {
    return {
      type: 'add_rep',
      name: addMatch[1].trim(),
      phone: normalizePhone(addMatch[2]),
    };
  }

  // remove rep <phone>
  const removeMatch = t.match(/^remove\s+rep\s+(\+?\d[\d\s\-()+]{6,})/i);
  if (removeMatch) {
    return { type: 'remove_rep', phone: normalizePhone(removeMatch[1]) };
  }

  if (/^(list|show)\s+reps?$/i.test(t)) return { type: 'list_reps' };

  const auditMatch = t.match(/^audit(?:\s+(\d+))?$/i);
  if (auditMatch) {
    return { type: 'audit', limit: auditMatch[1] ? parseInt(auditMatch[1], 10) : 10 };
  }

  if (/^sync$/i.test(t)) return { type: 'sync' };
  if (/^run\s+dunning$/i.test(t)) return { type: 'run_dunning' };
  const tasksOfMatch = t.match(/^tasks\s+of\s+(.+)$/i);
  if (tasksOfMatch) return { type: 'tasks_of', name: tasksOfMatch[1].trim() };
  if (/^tasks$/i.test(t)) return { type: 'tasks' };
  if (/^allow\s+all$/i.test(t)) return { type: 'allow_all' };
  if (/^allow\s+on$/i.test(t)) return { type: 'allow_on' };
  if (/^allow\s+status$/i.test(t)) return { type: 'allow_status' };
  if (/^allow\s+clear$/i.test(t)) return { type: 'allow_clear' };
  const allowRepMatch = t.match(/^allow\s+rep\s+(.+)$/i);
  if (allowRepMatch) return { type: 'allow_rep', name: allowRepMatch[1].trim() };
  const allowMatch = t.match(/^allow\s+(.+)$/i);
  if (allowMatch) return { type: 'allow_phones', raw: allowMatch[1] };
  if (/^dunning\s+status$/i.test(t)) return { type: 'dunning_status' };
  if (/^dunning\s+config$/i.test(t)) return { type: 'dunning_config' };

  const setAdvanceMatch = t.match(/^dunning\s+set\s+advance\s+(\d+)$/i);
  if (setAdvanceMatch) return { type: 'set_dunning_advance', days: parseInt(setAdvanceMatch[1], 10) };

  const setFollowupMatch = t.match(/^dunning\s+set\s+followup([123])\s+(\d+)$/i);
  if (setFollowupMatch) return { type: 'set_dunning_followup', n: parseInt(setFollowupMatch[1], 10) as 1|2|3, days: parseInt(setFollowupMatch[2], 10) };

  const holidayAddMatch = t.match(/^dunning\s+set\s+holiday\s+add\s+(\d{4}-\d{2}-\d{2})$/i);
  if (holidayAddMatch) return { type: 'set_dunning_holiday_add', date: holidayAddMatch[1] };

  const holidayRemoveMatch = t.match(/^dunning\s+set\s+holiday\s+remove\s+(\d{4}-\d{2}-\d{2})$/i);
  if (holidayRemoveMatch) return { type: 'set_dunning_holiday_remove', date: holidayRemoveMatch[1] };

  if (/^dunning\s+set\s+holiday\s+clear$/i.test(t)) return { type: 'set_dunning_holiday_clear' };

  if (/^(admin\s+)?help$/i.test(t)) return { type: 'help' };

  return { type: 'unknown' };
}

function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '');
}

export async function addRep(name: string, phone: string): Promise<string> {
  const { error } = await supabase
    .from('sales_reps')
    .insert({ name, whatsapp_number: phone, role: 'rep', is_active: true });

  if (error) {
    if (error.code === '23505') return `${phone} is already registered.`;
    return `Failed to add rep: ${error.message}`;
  }

  return `Added *${name}* (${phone}) as a sales rep.`;
}

export async function removeRep(phone: string): Promise<string> {
  const { data, error } = await supabase
    .from('sales_reps')
    .update({ is_active: false })
    .eq('whatsapp_number', phone)
    .select('name')
    .single();

  if (error || !data) return `No active rep found with number ${phone}.`;

  return `Deactivated *${(data as { name: string }).name}* (${phone}).`;
}

export async function listReps(): Promise<string> {
  const { data, error } = await supabase
    .from('sales_reps')
    .select('name, whatsapp_number, role, is_active')
    .order('name');

  if (error || !data?.length) return 'No sales reps found.';

  type Row = { name: string; whatsapp_number: string; role: string; is_active: boolean };
  const lines = (data as Row[]).map((r) => {
    const tag = r.role === 'admin' ? ' _(admin)_' : '';
    const inactive = r.is_active ? '' : ' _(inactive)_';
    return `• *${r.name}*${tag} — ${r.whatsapp_number}${inactive}`;
  });

  return `*Sales Reps*\n\n${lines.join('\n')}`;
}

export async function getRecentAudit(limit: number): Promise<string> {
  const safeLimit = Math.min(Math.max(limit, 1), 25);

  const { data, error } = await supabase
    .from('audit_log')
    .select('rep_name, customer_name, statement_from, statement_to, requested_at, delivery_status')
    .order('requested_at', { ascending: false })
    .limit(safeLimit);

  if (error || !data?.length) return 'No audit entries found.';

  type Row = {
    rep_name: string;
    customer_name: string;
    statement_from: string;
    statement_to: string;
    requested_at: string;
    delivery_status: string;
  };

  const lines = (data as Row[]).map((r) => {
    const date = new Date(r.requested_at).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
    });
    const failed = r.delivery_status === 'failed' ? ' ✗' : '';
    return `• ${date} *${r.rep_name}*: ${r.customer_name} (${r.statement_from} → ${r.statement_to})${failed}`;
  });

  return `*Last ${safeLimit} Requests*\n\n${lines.join('\n')}`;
}

export async function runSync(): Promise<string> {
  try {
    const count = await syncCustomers();
    return `Synced *${count}* customers from Zoho.`;
  } catch (err) {
    console.error('Admin sync error:', err);
    return 'Sync failed. Check server logs.';
  }
}

export async function triggerDunningRun(): Promise<string> {
  try {
    const r = await runDunningJob();
    const lines: string[] = [
      `*Dunning run complete* (${r.elapsed_ms}ms)`,
      `• Sent: ${r.sent}  |  Advanced: ${r.advanced}  |  Finalized: ${r.finalized}`,
    ];
    if (r.preview.length) {
      lines.push('', '*Messages sent:*');
      r.preview.forEach(p => lines.push(`  ${p}`));
    }
    if (r.errors.length) {
      lines.push('', `⚠️ *Errors (${r.errors.length}):*`);
      r.errors.slice(0, 5).forEach(e => lines.push(`  ${e}`));
      if (r.errors.length > 5) lines.push(`  ...and ${r.errors.length - 5} more`);
    }
    if (!r.sent && !r.advanced && !r.finalized) {
      lines.push('', '_No messages sent — no eligible customers at this time._');
    }
    return lines.join('\n');
  } catch (err: any) {
    console.error('Admin run-dunning error:', err);
    return `Dunning run failed: ${err?.message ?? 'unknown error'}`;
  }
}

const fmtAED = (n: number) =>
  `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const taskIcon = (t: string) => t === 'collection' ? '📞' : t === 'escalation' ? '🚨' : '🔔';
const taskLabel = (t: string) => t === 'collection' ? 'Collect' : t === 'escalation' ? 'Escalation' : 'Follow up';

function formatTaskLines(tasks: Awaited<ReturnType<typeof getAllOpenTasks>>, startIndex = 0): string {
  return tasks.map((t, i) => {
    const due = t.due_date
      ? ` | ${new Date(t.due_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}`
      : '';
    const rep = t.rep_name ? ` | ${t.rep_name}` : '';
    return `${startIndex + i + 1}. ${taskIcon(t.task_type)} *${taskLabel(t.task_type)}* — ${t.customer_name}\n   ${t.invoice_number} | ${fmtAED(t.amount)}${due}${rep}`;
  }).join('\n\n');
}

export async function getAdminTasks(): Promise<string> {
  const tasks = await getAllOpenTasks(25);
  if (!tasks.length) return 'No open tasks across all reps. 🎉';

  const total = tasks.reduce((sum, t) => sum + Number(t.amount), 0);
  return (
    `*All Open Tasks (${tasks.length})*\n\n` +
    `${formatTaskLines(tasks)}\n\n` +
    `_Total exposure: ${fmtAED(total)}_`
  );
}

export async function getAdminTasksForRep(name: string): Promise<string> {
  const { tasks, repName } = await getOpenTasksByRepName(name);
  if (!repName) return `No active rep found matching *"${name}"*.`;
  if (!tasks.length) return `No open tasks for *${repName}*. 🎉`;

  const total = tasks.reduce((sum, t) => sum + Number(t.amount), 0);
  return (
    `*Tasks for ${repName} (${tasks.length})*\n\n` +
    `${formatTaskLines(tasks)}\n\n` +
    `_Total exposure: ${fmtAED(total)}_`
  );
}

export async function addAllowedPhones(raw: string): Promise<string> {
  const phones = raw
    .split(',')
    .map(s => normPhone(s.trim()))
    .filter(p => p.length >= 7);

  if (!phones.length) return 'No valid phone numbers found. Use international format, comma-separated.';

  const added = await addToAllowlist(phones);
  const mode = await getDunningFilterMode();
  const modeNote = mode === 'all' ? '\n\n_Note: filter is currently OFF (allow all). Send *ALLOW STATUS* to check._' : '';
  return `✅ Added ${added} phone(s) to the dunning allowlist (${phones.length - added} already existed).${modeNote}`;
}

export async function setAllowAll(): Promise<string> {
  await setDunningFilterMode('all');
  return '🌐 Dunning filter disabled. Messages will be sent to *all* customers.';
}

export async function setAllowList(): Promise<string> {
  await setDunningFilterMode('allowlist');
  const phones = await getAllowlistedPhones();
  return `🔒 Dunning filter enabled. Messages will only be sent to *${phones.size}* phone(s) in the allowlist.`;
}

export async function getAllowStatus(): Promise<string> {
  const [mode, phones] = await Promise.all([getDunningFilterMode(), getAllowlistedPhones()]);
  const modeLabel = mode === 'all' ? '🌐 *Filter OFF* — sending to all customers' : `🔒 *Filter ON* — allowlist (${phones.size} phones)`;
  if (!phones.size) return `${modeLabel}\n\n_Allowlist is empty._`;
  const list = [...phones].sort().map(p => `• ${p}`).join('\n');
  return `${modeLabel}\n\n${list}`;
}

export async function clearAllowedPhones(): Promise<string> {
  await clearAllowlist();
  return '🗑️ Allowlist cleared. Add phones with *ALLOW <number>, <number>, ...*';
}

export async function addAllowedRep(name: string): Promise<string> {
  const phones = await getPhonesForSalesExec(name);
  if (!phones.length) {
    return `No customers found assigned to a salesman matching *"${name}"*. Check the name and try again.`;
  }
  const added = await addToAllowlist(phones);
  const mode = await getDunningFilterMode();
  const modeNote = mode === 'all' ? '\n\n_Note: filter is currently OFF (allow all). Send *ALLOW ON* to enable it._' : '';
  return `✅ Added *${added}* phone(s) for salesman matching *"${name}"* (${phones.length - added} already in list, ${phones.length} total customers).${modeNote}`;
}

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

type CommRow = {
  customer_name: string; invoice_number: string; amount: number;
  customer_phone: string; status: string; committed_date: string | null; created_at: string;
  sales_reps: { name: string } | null;
};
type TaskRow = {
  customer_name: string; invoice_number: string; amount: number;
  task_type: string; status: string; note: string | null;
  due_date: string | null; created_at: string;
  sales_reps: { name: string } | null;
};

export async function generateReportPdf(repId?: string): Promise<Buffer> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  let cQuery = supabase
    .from('collection_commitments')
    .select('customer_name, invoice_number, amount, customer_phone, status, committed_date, created_at, sales_reps(name)')
    .gte('created_at', since)
    .order('created_at', { ascending: false });

  let tQuery = supabase
    .from('rep_tasks')
    .select('customer_name, invoice_number, amount, task_type, status, note, due_date, created_at, sales_reps(name)')
    .gte('created_at', since)
    .order('created_at', { ascending: false });

  if (repId) {
    cQuery = cQuery.eq('assigned_rep_id', repId);
    tQuery = tQuery.eq('rep_id', repId);
  }

  const [{ data: rawC }, { data: rawT }] = await Promise.all([cQuery, tQuery]);
  const commitments = (rawC ?? []) as unknown as CommRow[];
  const tasks = (rawT ?? []) as unknown as TaskRow[];

  // Fetch phones for tasks via their invoice numbers (rep_tasks has no phone column)
  const taskInvoices = [...new Set(tasks.map(t => t.invoice_number))];
  const phoneByInvoice = new Map<string, string>();
  if (taskInvoices.length) {
    const { data: phoneRows } = await supabase
      .from('collection_commitments')
      .select('invoice_number, customer_phone')
      .in('invoice_number', taskInvoices);
    for (const row of (phoneRows ?? []) as { invoice_number: string; customer_phone: string }[]) {
      if (row.customer_phone) phoneByInvoice.set(row.invoice_number, row.customer_phone);
    }
  }

  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const today = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const lineWidth = doc.page.width - 100;

    // ── Header ────────────────────────────────────────────────────────────────
    doc.fontSize(20).font('Helvetica-Bold').text('Collection Report', { align: 'center' });
    doc.fontSize(10).font('Helvetica').fillColor('#555555')
      .text(`${since30} – ${today}`, { align: 'center' });
    doc.fillColor('#000000').moveDown(1.5);

    // ── Section 1: Commitments ────────────────────────────────────────────────
    doc.fontSize(13).font('Helvetica-Bold').text(`Collection Commitments (${commitments.length})`);
    doc.moveTo(50, doc.y + 2).lineTo(50 + lineWidth, doc.y + 2).strokeColor('#cccccc').stroke().moveDown(0.6);

    if (!commitments.length) {
      doc.fontSize(10).font('Helvetica').fillColor('#888888').text('No commitments in this period.').fillColor('#000000').moveDown();
    } else {
      for (const c of commitments) {
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#000000')
          .text(`${c.customer_name}  ·  ${c.invoice_number}`);
        doc.font('Helvetica').fillColor('#333333')
          .text(`${fmtAED(c.amount)}  |  ${c.status.toUpperCase()}  |  Rep: ${c.sales_reps?.name ?? '—'}`);
        const extra: string[] = [`Phone: ${c.customer_phone || '—'}`, `Created: ${fmtDate(c.created_at)}`];
        if (c.committed_date) extra.push(`Committed: ${fmtDate(c.committed_date)}`);
        doc.text(extra.join('  |  '));
        doc.fillColor('#000000').moveDown(0.6);
      }
    }

    doc.moveDown(0.8);

    // ── Section 2: Tasks ──────────────────────────────────────────────────────
    doc.fontSize(13).font('Helvetica-Bold').fillColor('#000000').text(`Rep Tasks (${tasks.length})`);
    doc.moveTo(50, doc.y + 2).lineTo(50 + lineWidth, doc.y + 2).strokeColor('#cccccc').stroke().moveDown(0.6);

    if (!tasks.length) {
      doc.fontSize(10).font('Helvetica').fillColor('#888888').text('No tasks in this period.').fillColor('#000000').moveDown();
    } else {
      const typeLabel = (t: string) =>
        t === 'collection' ? 'Collect Cheque' : t === 'escalation' ? 'Escalation' : 'Follow Up';

      for (const t of tasks) {
        const phone = phoneByInvoice.get(t.invoice_number) || '—';
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#000000')
          .text(`${t.customer_name}  ·  ${t.invoice_number}`);
        doc.font('Helvetica').fillColor('#333333')
          .text(`${fmtAED(t.amount)}  |  ${typeLabel(t.task_type)}  |  ${t.status.toUpperCase()}  |  Rep: ${t.sales_reps?.name ?? '—'}`);
        const extra: string[] = [`Phone: ${phone}`, `Created: ${fmtDate(t.created_at)}`];
        if (t.due_date) extra.push(`Due: ${fmtDate(t.due_date)}`);
        doc.text(extra.join('  |  '));
        if (t.note) doc.text(`Note: ${t.note}`);
        doc.fillColor('#000000').moveDown(0.6);
      }
    }

    doc.end();
  });
}

export async function getDunningConfig(): Promise<string> {
  const s = await getFollowupSchedule();
  const lines = [
    '*Dunning Schedule Config*',
    '',
    `📅 Advance notice:  *${s.advance_days} days* before due date`,
    `🔁 Follow-up 1:     *${s.followup_1_days} days* after overdue notice`,
    `🔁 Follow-up 2:     *${s.followup_2_days} days* after follow-up 1`,
    `⚠️ Follow-up 3:     *${s.followup_3_days} days* after follow-up 2`,
    '',
    '🚫 *Holiday skip:* Sundays (always)',
  ];
  if (s.holidays.length) {
    lines.push('', '*Public holidays:*');
    s.holidays.slice().sort().forEach(d => lines.push(`  • ${d}`));
  } else {
    lines.push('_No public holidays configured._');
  }
  return lines.join('\n');
}

export async function setDunningAdvance(days: number): Promise<string> {
  if (days < 1 || days > 60) return '❌ Advance days must be between 1 and 60.';
  await updateFollowupSchedule({ advance_days: days });
  return `✅ Advance notice set to *${days} days* before due date.`;
}

export async function setDunningFollowup(n: 1 | 2 | 3, days: number): Promise<string> {
  if (days < 1 || days > 30) return '❌ Follow-up days must be between 1 and 30.';
  const key = `followup_${n}_days` as 'followup_1_days' | 'followup_2_days' | 'followup_3_days';
  await updateFollowupSchedule({ [key]: days });
  return `✅ Follow-up ${n} set to *${days} days* after the previous message.`;
}

export async function setDunningHolidayAdd(date: string): Promise<string> {
  const s = await getFollowupSchedule();
  if (s.holidays.includes(date)) return `_${date} is already in the holiday list._`;
  await updateFollowupSchedule({ holidays: [...s.holidays, date].sort() });
  return `✅ Added *${date}* to holidays. Total: ${s.holidays.length + 1} date(s).`;
}

export async function setDunningHolidayRemove(date: string): Promise<string> {
  const s = await getFollowupSchedule();
  if (!s.holidays.includes(date)) return `_${date} was not in the holiday list._`;
  await updateFollowupSchedule({ holidays: s.holidays.filter(d => d !== date) });
  return `✅ Removed *${date}* from holidays.`;
}

export async function setDunningHolidayClear(): Promise<string> {
  await updateFollowupSchedule({ holidays: [] });
  return '🗑️ All public holidays cleared.';
}

export async function getDunningStatus(): Promise<string> {
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  // Shift to Dubai midnight (UTC+4)
  const dubaiMidnightUTC = new Date(todayStart.getTime() - 4 * 60 * 60 * 1000);

  const { data, error } = await supabase
    .from('collection_commitments')
    .select('template_step, customer_name, invoice_number, amount, status')
    .gte('template_sent_at', dubaiMidnightUTC.toISOString());

  if (error) return `Failed to fetch dunning status: ${error.message}`;

  const rows = (data ?? []) as { template_step: number; customer_name: string; invoice_number: string; amount: number; status: string }[];

  if (!rows.length) return '*Dunning Status — Today*\n\n_No messages sent today._';

  const stepLabel: Record<number, string> = {
    2: '📨 Initial',
    3: '🔁 Follow-up',
    4: '⚠️ Final notice',
  };

  const byStep = new Map<number, typeof rows>();
  for (const r of rows) {
    const list = byStep.get(r.template_step) ?? [];
    list.push(r);
    byStep.set(r.template_step, list);
  }

  const totalAmount = rows.reduce((s, r) => s + Number(r.amount), 0);
  const lines: string[] = [`*Dunning Status — Today (${rows.length} message${rows.length !== 1 ? 's' : ''})*`];

  for (const step of [2, 3, 4]) {
    const group = byStep.get(step);
    if (!group?.length) continue;
    const label = stepLabel[step] ?? `Step ${step}`;
    const stepTotal = group.reduce((s, r) => s + Number(r.amount), 0);
    lines.push(`\n${label} — *${group.length}* sent (${fmtAED(stepTotal)})`);
    for (const r of group) {
      lines.push(`  • ${r.customer_name} · ${r.invoice_number} · ${fmtAED(r.amount)}`);
    }
  }

  lines.push(`\n_Total exposure today: ${fmtAED(totalAmount)}_`);
  return lines.join('\n');
}

export const ADMIN_HELP =
  `*Admin Commands*\n\n` +
  `• \`add rep <Name>, <+phone>\` — Register a new rep\n` +
  `• \`remove rep <+phone>\` — Deactivate a rep\n` +
  `• \`list reps\` — Show all reps\n` +
  `• \`audit [N]\` — Last N requests (default 10)\n` +
  `• \`sync\` — Refresh Zoho customer list now\n` +
  `• \`run dunning\` — Manually trigger a dunning run now\n` +
  `• \`dunning status\` — Today's dunning messages by step\n` +
  `• \`dunning config\` — Show follow-up schedule & holidays\n` +
  `• \`dunning set advance <N>\` — Advance notice days before due\n` +
  `• \`dunning set followup1 <N>\` — Days after overdue notice\n` +
  `• \`dunning set followup2 <N>\` — Days after follow-up 1\n` +
  `• \`dunning set followup3 <N>\` — Days after follow-up 2\n` +
  `• \`dunning set holiday add YYYY-MM-DD\` — Add public holiday\n` +
  `• \`dunning set holiday remove YYYY-MM-DD\` — Remove holiday\n` +
  `• \`dunning set holiday clear\` — Clear all holidays\n` +
  `• \`tasks\` — View all open collection tasks (max 25)\n` +
  `• \`tasks of <name>\` — View tasks for a specific rep\n` +
  `• \`report\` — PDF: last 30 days commitments & tasks (available to all)\n\n` +
  `*Dunning Filter*\n\n` +
  `• \`allow rep <name>\` — Add all customers under a salesman (partial match)\n` +
  `• \`allow <+971...>, <+971...>\` — Add specific phones to allowlist\n` +
  `• \`allow all\` — Disable filter, send to all customers\n` +
  `• \`allow on\` — Re-enable the allowlist filter\n` +
  `• \`allow status\` — Show current filter mode + allowlist\n` +
  `• \`allow clear\` — Wipe the allowlist\n\n` +
  `*Rep Commands*\n\n` +
  `• \`Stock <product>\` — Show stock for matching products\n` +
  `• \`TASKS\` — View your open tasks\n` +
  `• \`DONE N\` — Mark task N as collected\n` +
  `• \`BROKEN N\` — Mark task N as broken commitment\n` +
  `• \`CALL N\` — Log a call attempt on task N\n` +
  `• \`NOTE N <text>\` — Add a note to task N\n` +
  `• _"Statement for Gulf Trading"_ — Send customer statement`;
