// Edge Function: whatsapp-aid-import
// تستقبل من n8n كشف أسماء (docx / xlsx) + سطر «اسم المشروع + المبلغ»، وتسجّل المستفيدين والمساعدات
// في نفس جداول الموقع (beneficiaries / aid_programs / aid_records / import_batches).
//
// الأسرار المطلوبة (Edge Functions ➜ Secrets):
//   WA_IMPORT_SECRET   كلمة سر طويلة عشوائية، نفسها تُوضع في n8n (ترويسة x-import-secret)
// النشر: Edge Functions ➜ Deploy a new function ➜ الاسم: whatsapp-aid-import ➜ أوقف "Verify JWT".
//
// الطلب (POST JSON):
//   { action: 'import', sender, messageId, fileName, fileBase64, caption }
//   { action: 'undo',   sender }          ← يتراجع عن آخر استيراد أجراه هذا الرقم
// الرد: { ok, reply }  — reply هو نص الرسالة التي يرسلها n8n للمرسل.

import { createClient } from 'npm:@supabase/supabase-js@2';
import JSZip from 'npm:jszip@3.10.1';
import * as XLSX from 'npm:xlsx@0.18.5';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

/* ---------- أدوات نصية ---------- */
const arDigits = (s: unknown) => String(s ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
const digitsOf = (s: unknown) => arDigits(s).replace(/\D/g, '');
const normN = (t: unknown) => String(t ?? '').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().toLowerCase();
const nameKey = (t: unknown) => normN(t).replace(/\s+/g, '');

const CURRENCIES: [RegExp, string][] = [
  [/(\$|usd|دولار|دولارا|دولارات)/i, 'USD'],
  [/(₪|nis|ils|شيكل|شيقل|ش\b)/i, 'ILS'],
  [/(€|eur|يورو)/i, 'EUR'],
  [/(jod|دينار)/i, 'JOD'],
  [/(egp|جنيه)/i, 'EGP'],
];
const CUR_SRC = '(?:\\$|usd|دولار[اتا]*|₪|nis|ils|شيكل|شيقل|ش|€|eur|يورو|jod|دينار|egp|جنيه)';
const curOf = (s: string) => CURRENCIES.find(([re]) => re.test(s))?.[1] ?? null;

function parseMoney(raw: unknown): { amount: number | null; currency: string | null } {
  const s = arDigits(raw).replace(/,/g, '');
  const m = s.match(/(\d+(?:\.\d+)?)/);
  return { amount: m ? Number(m[1]) : null, currency: curOf(s) };
}

const todayGaza = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Gaza' }).format(new Date());

/* ---------- تحليل سطر الرسالة: اسم المشروع + المبلغ (+ تاريخ اختياري) ---------- */
function parseCaption(caption: string) {
  let s = arDigits(caption).replace(/[‎‏]/g, '').trim();
  let date: string | null = null;
  const dm = s.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/);
  if (dm) { date = `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`; s = s.replace(dm[0], ' '); }
  const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!date && iso) { date = iso[0]; s = s.replace(iso[0], ' '); }

  let amount: number | null = null, currency: string | null = null;
  // 1) مبلغ مع عملة صريحة (150 دولار / $150 / 150$)
  const withCur = [...s.matchAll(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(${CUR_SRC})(?![\\p{L}])|(\\$|€|₪)\\s*(\\d+(?:[.,]\\d+)?)`, 'giu'))].pop();
  if (withCur) {
    amount = Number((withCur[1] ?? withCur[4]).replace(',', '.'));
    currency = curOf(withCur[2] ?? withCur[3] ?? '');
    s = s.replace(withCur[0], ' ');
  } else {
    // 2) مبلغ بدون عملة: رقم وحده في آخر سطر، أو بعد كلمة «المبلغ/القيمة/مبلغ»
    const lab = s.match(/(?:المبلغ|مبلغ|القيمة|قيمة المساعدة|قيمة)\s*[:：-]?\s*(\d+(?:\.\d+)?)/);
    const lines = s.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const last = lines.length > 1 ? lines[lines.length - 1].match(/^(\d+(?:\.\d+)?)$/) : null;
    if (lab) { amount = Number(lab[1]); s = s.replace(lab[0], ' '); }
    else if (last) { amount = Number(last[1]); lines.pop(); s = lines.join('\n'); }
  }
  s = s.replace(/(?:قيمة المساعدة|المبلغ|مبلغ|القيمة|قيمة)\s*[:：-]?\s*(?=\n|$)/g, ' ');
  const name = s.replace(/^\s*(?:اسم\s*)?(?:المشروع|مشروع|البرنامج|الدفعة)\s*[:：-]\s*/m, '').replace(/[\n|،,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { programName: name, amount, currency, date };
}

/* ---------- قراءة الملفات ---------- */
type Row = string[];
async function readDocxRows(buf: Uint8Array): Promise<Row[]> {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')!.async('string');
  const unesc = (t: string) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const rows: Row[] = [];
  for (const tbl of xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? []) {
    for (const tr of tbl.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? []) {
      rows.push((tr.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).map((tc) =>
        unesc((tc.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [tc]).map((p) => (p.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, '')).join('')).join(' ')).trim()));
    }
  }
  return rows;
}
function readXlsxRows(buf: Uint8Array): Row[] {
  const wb = XLSX.read(buf, { type: 'array', cellDates: false });
  const out: Row[] = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '' });
    out.push(...rows.map((r) => r.map((c) => String(c ?? '').trim())));
  }
  return out;
}

const HEAD = {
  name: /(الاسم|اسم)/, id: /(هويه|هوية)/, phone: /(جوال|هاتف|واتس|تواصل|موبايل|تلفون)/, currency: /(العمله|عمله)/, amount: /(المبلغ|مبلغ|القيمه|قيمه)/,
  notExtra: /(معيل|الاب|الام|والد)/,
};
function extractPeople(rows: Row[]) {
  let hi = -1, cols = { name: -1, id: -1, phone: -1, amount: -1, cur: -1 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const h = rows[i].map((c) => normN(c));
    const n = h.findIndex((c) => HEAD.name.test(c) && !HEAD.notExtra.test(c));
    if (n >= 0) {
      hi = i;
      cols = {
        name: n,
        id: h.findIndex((c) => HEAD.id.test(c) && !HEAD.notExtra.test(c)),
        phone: h.findIndex((c) => HEAD.phone.test(c)),
        amount: h.findIndex((c) => HEAD.amount.test(c)),
        cur: h.findIndex((c) => HEAD.currency.test(c)),
      };
      break;
    }
  }
  if (hi < 0) throw new Error('لم أجد صف العناوين (عمود «الاسم») في الملف');
  const people: { name: string; id: string | null; phone: string | null; amount: number | null; currency: string | null; row: number }[] = [];
  const skipped: string[] = [];
  rows.slice(hi + 1).forEach((r, k) => {
    const name = (r[cols.name] ?? '').replace(/\s+/g, ' ').trim();
    if (!name || /^الاسم/.test(normN(name)) || /^[\d\s.\-]+$/.test(name) || /(المجموع|الاجمالي|الإجمالي)/.test(name)) return;
    const idRaw = cols.id >= 0 ? digitsOf(r[cols.id]) : '';
    const money = cols.amount >= 0 ? parseMoney(r[cols.amount]) : { amount: null, currency: null };
    if (cols.cur >= 0 && !money.currency) money.currency = curOf(String(r[cols.cur] ?? ''));
    people.push({ name, id: idRaw.length >= 8 && idRaw.length <= 10 ? idRaw : null, phone: cols.phone >= 0 ? digitsOf(r[cols.phone]) || null : null, ...money, row: hi + k + 2 });
    if (idRaw && (idRaw.length < 8 || idRaw.length > 10)) skipped.push(`صف ${hi + k + 2}: رقم هوية غير صالح (${idRaw}) — سُجّل بدون هوية`);
  });
  return { people, warnings: skipped };
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const kindOfProgram = (n: string) => (/(يتيم|ايتام|أيتام|كسوه|كسوة)/.test(normN(n)) ? 'orphan' : /(ارمل|ارامل)/.test(normN(n)) ? 'widow' : 'individual');
const fmt = (n: number, c: string) => `${n.toLocaleString('en-US')} ${c === 'USD' ? '$' : c === 'ILS' ? '₪' : c === 'EUR' ? '€' : c}`;

Deno.serve(async (req) => {
  try {
    const secret = Deno.env.get('WA_IMPORT_SECRET');
    if (!secret || req.headers.get('x-import-secret') !== secret) return json({ ok: false, reply: 'غير مصرّح' }, 401);
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const body = await req.json();
    const sender = String(body.sender ?? '').slice(0, 40);

    /* ===== تراجع ===== */
    if (body.action === 'undo') {
      const { data: b } = await db.from('import_batches').select('id, file_name, program_id').like('notes', `wa:%|${sender}`).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!b) return json({ ok: true, reply: 'لا يوجد استيراد سابق منك للتراجع عنه.' });
      const { count: aidN } = await db.from('aid_records').delete({ count: 'exact' }).eq('import_batch_id', b.id);
      const { data: bens } = await db.from('beneficiaries').select('id').eq('import_batch_id', b.id);
      let delBens = 0;
      for (const x of bens ?? []) {
        const { count } = await db.from('aid_records').select('id', { count: 'exact', head: true }).eq('beneficiary_id', x.id);
        if (!count) { await db.from('beneficiaries').delete().eq('id', x.id); delBens++; }
      }
      await db.from('import_batches').delete().eq('id', b.id);
      return json({ ok: true, reply: `↩️ تم التراجع عن «${b.file_name}»: حُذفت ${aidN ?? 0} مساعدة و${delBens} مستفيد جديد.` });
    }

    /* ===== استيراد ===== */
    if (body.action !== 'import') return json({ ok: false, reply: 'عملية غير معروفة' }, 400);
    const messageId = String(body.messageId ?? '').slice(0, 120);
    const fileName = String(body.fileName ?? 'whatsapp-file').slice(0, 200);
    const tag = `wa:${messageId}|${sender}`;

    if (messageId) { // منع التكرار عند إعادة إرسال الـ webhook
      const { data: dup } = await db.from('import_batches').select('id').like('notes', `wa:${messageId}|%`).limit(1);
      if (dup?.length) return json({ ok: true, reply: '', duplicate: true });
    }

    const cap = parseCaption(String(body.caption ?? ''));
    if (!cap.programName) return json({ ok: true, reply: '⚠️ لم أجد اسم المشروع في الرسالة.\nأرسل الملف مع سطر مثل:\nكسوة الأيتام 20 نوفمبر 150 دولار' });

    const buf = b64(String(body.fileBase64 ?? ''));
    const lower = fileName.toLowerCase();
    let rows: Row[];
    if (lower.endsWith('.docx')) rows = await readDocxRows(buf);
    else if (/\.(xlsx|xls|csv)$/.test(lower)) rows = readXlsxRows(buf);
    else return json({ ok: true, reply: '⚠️ نوع الملف غير مدعوم. أرسل ملف Word (docx) أو Excel (xlsx).' });

    let parsed;
    try { parsed = extractPeople(rows); } catch (e) { return json({ ok: true, reply: `⚠️ ${(e as Error).message}` }); }
    const { people, warnings } = parsed;
    if (!people.length) return json({ ok: true, reply: '⚠️ لم أجد أي أسماء في الملف.' });

    const missingAmt = people.filter((p) => p.amount == null && cap.amount == null);
    if (missingAmt.length) return json({ ok: true, reply: `⚠️ لم أجد قيمة المساعدة (لا في الرسالة ولا في عمود المبلغ لـ ${missingAmt.length} شخص).\nأعد إرسال الملف مع سطر مثل:\n${cap.programName} 150 دولار` });

    // البرنامج: مطابقة بالاسم المُطبَّع، وإلا إنشاء جديد
    const { data: progs } = await db.from('aid_programs').select('id, name');
    const pk = nameKey(cap.programName);
    let prog = (progs ?? []).find((p) => nameKey(p.name) === pk);
    let progCreated = false;
    if (!prog) {
      const { data, error } = await db.from('aid_programs').insert({ name: cap.programName, start_date: cap.date ?? todayGaza() }).select('id, name').single();
      if (error) throw error;
      prog = data; progCreated = true;
    }

    const { data: aidType } = await db.from('aid_types').select('id').eq('name_ar', 'نقدية').single();
    if (!aidType) throw new Error('نوع المساعدة «نقدية» غير موجود');

    // المستفيدون الحاليون (صفحات 1000)
    const bens: { id: string; full_name: string; id_number: string | null }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('beneficiaries').select('id, full_name, id_number').range(from, from + 999);
      if (error) throw error;
      bens.push(...(data ?? []));
      if ((data?.length ?? 0) < 1000) break;
    }
    const byId = new Map(bens.filter((b) => b.id_number).map((b) => [digitsOf(b.id_number), b]));
    const byName = new Map<string, typeof bens>();
    bens.forEach((b) => { const k = nameKey(b.full_name); byName.set(k, [...(byName.get(k) ?? []), b]); });

    const { data: already } = await db.from('aid_records').select('beneficiary_id').eq('program_id', prog.id);
    const haveAid = new Set((already ?? []).map((a) => a.beneficiary_id));

    const batchId = crypto.randomUUID();
    const { error: be } = await db.from('import_batches').insert({ id: batchId, file_name: fileName, program_id: prog.id, rows_total: people.length, notes: tag });
    if (be) throw be;

    const kind = kindOfProgram(cap.programName);
    const date = cap.date ?? todayGaza();
    const newBens: Record<string, unknown>[] = [], aids: Record<string, unknown>[] = [];
    const seenIds = new Set<string>(), seenBen = new Set<string>();
    let matched = 0, byNameMatched = 0, dupInProg = 0, dupInFile = 0;
    const totals: Record<string, number> = {};

    for (const p of people) {
      if (p.id && seenIds.has(p.id)) { dupInFile++; continue; }
      if (p.id) seenIds.add(p.id);
      let ex = p.id ? byId.get(p.id) : undefined;
      if (!ex) { const hit = byName.get(nameKey(p.name)); if (hit?.length === 1 && !(p.id && hit[0].id_number && digitsOf(hit[0].id_number) !== p.id)) { ex = hit[0]; byNameMatched++; } }
      let benId: string;
      if (ex) { benId = ex.id; matched++; }
      else {
        benId = crypto.randomUUID();
        newBens.push({ id: benId, full_name: p.name, id_number: p.id, phone: p.phone, kind, import_batch_id: batchId });
        byName.set(nameKey(p.name), [{ id: benId, full_name: p.name, id_number: p.id }]);
      }
      if (haveAid.has(benId) || seenBen.has(benId)) { dupInProg++; continue; }
      seenBen.add(benId);
      const amount = p.amount ?? cap.amount!;
      const currency = p.currency ?? cap.currency ?? 'USD';
      totals[currency] = (totals[currency] ?? 0) + amount;
      aids.push({ beneficiary_id: benId, type_id: aidType.id, program_id: prog.id, amount, currency, aid_date: date, status: date > todayGaza() ? 'planned' : 'delivered', import_batch_id: batchId, notes: 'عبر واتساب' });
    }

    for (let i = 0; i < newBens.length; i += 200) { const { error } = await db.from('beneficiaries').insert(newBens.slice(i, i + 200)); if (error) throw error; }
    for (let i = 0; i < aids.length; i += 200) { const { error } = await db.from('aid_records').insert(aids.slice(i, i + 200)); if (error) throw error; }
    await db.from('import_batches').update({ rows_new: newBens.length, rows_updated: 0, rows_skipped: people.length - aids.length, aid_created: aids.length }).eq('id', batchId);

    const lines = [
      `✅ تم تسجيل المساعدات`,
      `📌 المشروع: ${prog.name}${progCreated ? ' (برنامج جديد)' : ''}`,
      `📅 التاريخ: ${date}`,
      `👥 مساعدات مسجّلة: ${aids.length} من ${people.length}`,
      `💰 الإجمالي: ${Object.entries(totals).map(([c, n]) => fmt(n, c)).join(' + ') || '—'}`,
      `🆕 مستفيدون جدد: ${newBens.length} | موجودون: ${matched}${byNameMatched ? ` (${byNameMatched} طُوبقوا بالاسم)` : ''}`,
    ];
    if (dupInProg) lines.push(`⏭️ تخطّيت ${dupInProg} لديهم مساعدة في نفس المشروع مسبقاً`);
    if (dupInFile) lines.push(`⏭️ تخطّيت ${dupInFile} مكرَّرين في الملف (نفس الهوية)`);
    if (warnings.length) lines.push(`⚠️ ${warnings.slice(0, 3).join('\n⚠️ ')}${warnings.length > 3 ? `\n… و${warnings.length - 3} تنبيه آخر` : ''}`);
    lines.push('', 'للتراجع أرسل: تراجع');
    return json({ ok: true, reply: lines.join('\n'), batchId });
  } catch (e) {
    console.error(e);
    return json({ ok: false, reply: `❌ تعذّر التسجيل: ${(e as Error).message ?? 'خطأ غير متوقع'}` }, 200);
  }
});
