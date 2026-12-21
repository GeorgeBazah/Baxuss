// Static HTML report for one or more simulator results (summarize() objects). No scripts, no external files.
// Shared by the CLI (sim/run.js -> sim/report.html) and the admin panel (/admin/sim/report).

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const pct = (x, d = 2) => (x == null || !Number.isFinite(x) ? '-' : (x * 100).toFixed(d) + '%');
const num = (x, d = 0) => (x == null || !Number.isFinite(x) ? '-' : x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));
const oneIn = (x) => (x ? '1 من ' + num(x) : '-');
const SYM = { W: '🧞 الجني (وايلد)', S: '🪔 المصباح', A: '🤴 علاء الدين', P: '👸 الأميرة', D: '💎 الجوهرة', C: '🐪 الجمل', J: '🏺 الجرة', a: 'A', k: 'K', q: 'Q' };
const VERDICT = {
  PASS: ['نجح', 'العائد المقاس يطابق العائد المضبوط ضمن حدود الدقة الإحصائية.'],
  WARN: ['تحذير', 'الفرق عن العائد المضبوط بين 3 و4 انحرافات معيارية. أعد التشغيل بعدد لفات أكبر.'],
  FAIL: ['فشل', 'العائد المقاس بعيد عن العائد المضبوط (أكثر من 4 انحرافات معيارية). راجع الجدول أو ملف الربح.'],
  LOW: ['عينة صغيرة', 'عدد اللفات لا يكفي للحكم (هامش الخطأ أكبر من ±1%). استخدم 5 ملايين لفة على الأقل.'],
  'n/a': ['بلا هدف', 'لا يوجد عائد مضبوط لهذا الجدول للمقارنة.'],
};

const CSS = `body{margin:0;font:14px/1.6 system-ui,Tahoma,sans-serif;background:#14102b;color:#e8e6f5}main{max-width:960px;margin:0 auto;padding:12px}
h1{font-size:20px;color:#f5c542;margin:4px 0}h2{font-size:16px;color:#f5c542;margin:0 0 8px}h3{font-size:14px;margin:10px 0 4px;color:#cfc8ff}
.card{background:#1d1740;border:1px solid #ffffff1f;border-radius:12px;padding:10px 12px;margin:10px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.k{background:#ffffff10;border-radius:10px;padding:6px 10px}.k span{font-size:12px;opacity:.8;display:block}.k b{font-size:18px;color:#f5c542}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #ffffff1f;padding:4px 6px;text-align:start}th{color:#cfc8ff;font-weight:600}
.n{direction:ltr;text-align:end;font-variant-numeric:tabular-nums}
.bar{display:flex;align-items:center;gap:8px;margin:3px 0}.bar span{width:150px;flex:none}.bar .t{flex:1;background:#ffffff14;height:12px;border-radius:6px;overflow:hidden}
.bar i{display:block;height:100%;background:#f5c542;border-radius:6px}.bar b{width:70px;text-align:end;direction:ltr;font-weight:600}
.v{display:inline-block;padding:2px 12px;border-radius:10px;font-weight:800}.PASS{background:#1f8a4c}.WARN{background:#a8780c}.FAIL{background:#c0262d}.LOW,.n\\/a{background:#4a4a6a}
.note{font-size:12px;opacity:.75}.ok{color:#6ee7a0}.bad{color:#ff8a8a}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:10px}`;

const kv = (l, v, cls = '') => `<div class="k"><span>${l}</span><b class="${cls}">${v}</b></div>`;
const bars = (rows, max) => rows.map(([l, v, txt]) => `<div class="bar"><span>${l}</span><div class="t"><i style="width:${Math.max(0, Math.min(100, (v / (max || 1)) * 100)).toFixed(1)}%"></i></div><b>${txt ?? pct(v)}</b></div>`).join('');

function one(r) {
  const [vt, vd] = VERDICT[r.verdict] || VERDICT['n/a'];
  const p = r.parts, partsMax = Math.max(p.line, p.scatter, p.bonus, p.jackpot);
  const symMax = Math.max(...r.symbols.map((s) => s.rtp), 0.0001);
  let html = `<div class="card"><h2>ملف الربح ${esc(r.profile)} <span class="v ${esc(r.verdict)}">${vt}</span></h2>
<div class="note">${vd}</div>
<div class="grid" style="margin-top:8px">
${kv('العائد المقاس للاعب', pct(r.rtp))}${kv('هامش الخطأ (95%)', '±' + pct(r.ci95))}${kv('العائد المضبوط', r.target == null ? '-' : pct(r.target))}
${kv('الانحراف عن المضبوط', r.z == null ? '-' : num(r.z, 1) + 'σ', r.z != null && r.z > 3 ? 'bad' : 'ok')}${kv('ربح الكازينو المقاس', pct(r.houseEdge))}
${kv('التقلب (الانحراف المعياري)', num(r.sd, 2) + ' — ' + r.volatility)}${kv('نسبة الجولات الرابحة', pct(r.hitRate, 1))}${kv('أكبر ربح', num(r.maxWin, 0) + '× الرهان')}
${kv('أطول سلسلة خسائر متتالية', num(r.longestLosingStreak))}${kv('جولات بلغت السقف', num(r.capped))}
</div></div>
<div class="cols">
<div class="card"><h2>مصادر العائد</h2>${bars([['خطوط اللعب الأساسي', p.line], ['المصابيح (سكاتر)', p.scatter], ['اللفات المجانية', p.bonus], ['الجاكبوت', p.jackpot]], partsMax)}
<div class="note">المجموع = العائد المقاس (${pct(r.rtp)}).</div></div>
<div class="card"><h2>اللفات المجانية والجاكبوت</h2><div class="grid">
${kv('تفعيل اللفات المجانية', oneIn(r.bonus.oneIn))}${kv('متوسط عدد اللفات', num(r.bonus.avgSpins, 1))}${kv('متوسط ربح الجولة المجانية', num(r.bonus.avgWin, 1) + '×')}
${kv('أكبر ربح جولة مجانية', num(r.bonus.maxWin, 0) + '×')}${kv('مرات الجاكبوت', num(r.jackpot.hits))}${kv('تكرار الجاكبوت', oneIn(r.jackpot.oneIn))}
</div></div></div>
<div class="cols">
<div class="card"><h2>توزيع حجم الربح</h2><table><tr><th>الربح (× الرهان)</th><th class="n">نسبة الجولات</th><th class="n">من العائد</th></tr>
${r.distribution.map((d) => `<tr><td>${d.label}</td><td class="n">${pct(d.share, 3)}</td><td class="n">${pct(d.rtp)}</td></tr>`).join('')}</table>
<div class="note">«من العائد» يبين أي الأرباح تصنع العائد: الصغيرة المتكررة أم الكبيرة النادرة.</div></div>
<div class="card"><h2>مساهمة كل رمز في الخطوط</h2>${bars(r.symbols.map((s) => [SYM[s.id] || esc(s.id), s.rtp]), symMax)}
<div class="note">تشمل خطوط اللفات المجانية (مع المضاعف)، قبل تطبيق سقف الجولة.</div></div></div>`;
  if (r.sessions) {
    const S = r.sessions;
    html += `<div class="card"><h2>تجربة اللاعب: ${num(S.count)} جلسة</h2>
<div class="note">كل جلسة تبدأ برصيد ${num(S.bankroll)} رهانًا وتلعب حتى ${num(S.length)} لفة أو حتى ينفد الرصيد.</div><div class="grid" style="margin-top:6px">
${kv('جلسات نفد رصيدها', pct(S.bustRate, 1))}${kv('جلسات انتهت بربح', pct(S.profitRate, 1))}${kv('متوسط اللفات في الجلسة', num(S.avgSpins, 0))}
${kv('الرصيد النهائي: الوسيط', num(S.end.median, 1) + ' رهان')}${kv('أسوأ 10%', num(S.end.p10, 1) + ' رهان')}${kv('أفضل 10%', num(S.end.p90, 1) + ' رهان')}
</div></div>`;
  }
  html += `<div class="card"><h2>الدقة وبيانات التشغيل</h2><div class="grid">
${kv('عدد اللفات', num(r.spins))}${kv('الرهان', num(r.bet))}${kv('مولد الأرقام', r.rng === 'secure' ? 'آمن (إنتاج)' : 'ثابت البذرة (قابل للتكرار)')}
${kv('الأنوية المستخدمة', num(r.workers))}${kv('المدة', num(r.seconds, 1) + ' ث')}${kv('السرعة', num(r.spins / Math.max(r.seconds, 0.001)) + ' لفة/ث')}
${kv('لفات تلزم لدقة ±0.5%', num(r.precision.for05))}${kv('لفات تلزم لدقة ±0.1%', num(r.precision.for01))}
${r.legalOk == null ? '' : kv('ضمن النطاق القانوني', r.legalOk ? '✓ نعم' : '✗ لا', r.legalOk ? 'ok' : 'bad')}
</div></div>`;
  return html;
}

export function renderReport(list, { title = 'تقرير المحاكاة', when = new Date() } = {}) {
  const game = esc(list[0]?.game || '');
  let body = `<h1>${game ? game + ' — ' : ''}${esc(title)}</h1><div class="note">${esc(when.toISOString().replace('T', ' ').slice(0, 19))} UTC</div>`;
  if (list.length > 1) {
    body += `<div class="card"><h2>مقارنة ملفات الربح</h2><table><tr><th>الملف</th><th class="n">المضبوط</th><th class="n">المقاس</th><th class="n">±</th><th class="n">ربح الكازينو</th><th class="n">الجولات الرابحة</th><th class="n">التقلب</th><th>النتيجة</th></tr>
${list.map((r) => `<tr><td>${esc(r.profile)}</td><td class="n">${pct(r.target)}</td><td class="n">${pct(r.rtp)}</td><td class="n">${pct(r.ci95)}</td><td class="n">${pct(r.houseEdge)}</td><td class="n">${pct(r.hitRate, 1)}</td><td class="n">${num(r.sd, 2)}</td><td><span class="v ${esc(r.verdict)}">${(VERDICT[r.verdict] || VERDICT['n/a'])[0]}</span></td></tr>`).join('')}</table></div>`;
  }
  body += list.map(one).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}
