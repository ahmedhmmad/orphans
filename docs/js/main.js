(() => {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, PHOTO_BUCKET } = window.APP_CONFIG;
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const view = $('#view');
  const fmtDate = d => (d ? new Date(d).toLocaleDateString('en-GB') : '');
  const ROLE_AR = { admin: 'مشرف', registrar: 'مسجِّل' };
  let me = null;

  /* ============================== أدوات ============================== */
  let toastTimer;
  function toast(text, kind = '') {
    const t = $('#toast');
    t.textContent = text;
    t.className = 'toast ' + kind;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3800);
  }

  function printRecord(id) {
    $$('.print-frame').forEach(f => f.remove());
    const f = document.createElement('iframe');
    f.className = 'print-frame';
    f.src = `paper.html?id=${encodeURIComponent(id)}&print=1`;
    document.body.appendChild(f);
  }
  window.addEventListener('message', e => {
    if (e.origin === location.origin && e.data?.type === 'orphan-printed') $$('.print-frame').forEach(f => f.remove());
  });

  /* ===== مسح QR بالكاميرا: يفتح سجل اليتيم ===== */
  const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  async function openScanner() {
    const dlg = $('#scanDialog'), video = $('#scanVideo'), msg = $('#scanMsg');
    msg.textContent = 'وجّه الكاميرا نحو رمز QR على الاستمارة أو البطاقة';
    dlg.showModal();
    let stream = null, stop = false;
    const release = () => { stop = true; stream?.getTracks().forEach(t => t.stop()); };
    const close = () => { release(); if (dlg.open) dlg.close(); };
    $('#scanClose').onclick = close;
    dlg.onclose = release;
    const handle = text => {
      const m = String(text).match(/id=([0-9a-f-]{36})/i);
      if (!m) return false;
      close();
      location.hash = '#/register?id=' + m[1];
      return true;
    };
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
    catch { msg.textContent = 'تعذّر تشغيل الكاميرا. اسمح للموقع باستخدامها، أو امسح الرمز بكاميرا الهاتف العادية.'; return; }
    video.srcObject = stream;
    await video.play();
    const det = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    if (!det && !window.jsQR) {
      try { await loadScript('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'); }
      catch { msg.textContent = 'تعذّر تحميل قارئ QR.'; return; }
    }
    const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
    const tick = async () => {
      if (stop) return;
      if (video.readyState >= 2 && video.videoWidth) {
        try {
          if (det) { const r = await det.detect(video); if (r[0] && handle(r[0].rawValue)) return; }
          else {
            cv.width = video.videoWidth; cv.height = video.videoHeight;
            cx.drawImage(video, 0, 0);
            const img = cx.getImageData(0, 0, cv.width, cv.height);
            const r = window.jsQR(img.data, img.width, img.height);
            if (r && handle(r.data)) return;
          }
        } catch { /* ignore frame errors */ }
      }
      setTimeout(tick, 200);
    };
    tick();
  }

  async function resizeImage(file, max = 900) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
    } finally { URL.revokeObjectURL(url); }
  }

  /* ============================== الدخول ============================== */
  async function boot() {
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return showLogin();
      await enter(session.user);
    } catch (e) {
      console.error(e);
      showLogin('تعذّر الاتصال بالخادم');
    }
  }

  function showLogin(msg = '') {
    $('#boot').hidden = true;
    $('#app').hidden = true;
    $('#loginView').hidden = false;
    $('#loginMsg').textContent = msg;
  }

  async function enter(user) {
    const { data: prof, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (error) { console.error(error); await sb.auth.signOut(); return showLogin('تعذّر قراءة بيانات الحساب. تأكد من تشغيل ملف migration_v2.sql'); }
    if (!prof || !prof.active) {
      await sb.auth.signOut();
      return showLogin('هذا الحساب غير مفعّل في النظام. تواصل مع المشرف.');
    }
    me = { ...prof, email: user.email };
    $('#boot').hidden = true;
    $('#loginView').hidden = true;
    $('#app').hidden = false;
    $('#meName').textContent = me.full_name || me.email;
    $('#meRole').textContent = ROLE_AR[me.role];
    $$('[data-admin]').forEach(a => (a.hidden = me.role !== 'admin'));
    route();
  }

  const UNAVAILABLE_MSG = 'الخدمة غير متاحة حاليًا. يرجى المحاولة لاحقًا أو التواصل مع المشرف.';
  // Network failure (e.g. paused/unreachable Supabase project) or server-side 5xx
  function isUnavailable(err) {
    const s = err && err.status;
    return !!err && (err.name === 'AuthRetryableFetchError' || s === 0 || s >= 500 ||
      /failed to fetch|networkerror|load failed/i.test(err.message || ''));
  }

  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('button');
    $('#loginMsg').textContent = '';
    btn.disabled = true;
    let id = f.email.value.trim();
    if (!id.includes('@')) {
      const { data: em, error: rpcErr } = await sb.rpc('email_for_username', { u: id });
      if (rpcErr && isUnavailable(rpcErr)) { btn.disabled = false; return ($('#loginMsg').textContent = UNAVAILABLE_MSG); }
      id = em || '';
    }
    const { data, error } = id ? await sb.auth.signInWithPassword({ email: id, password: f.password.value }) : { error: true };
    btn.disabled = false;
    if (error && isUnavailable(error)) return ($('#loginMsg').textContent = UNAVAILABLE_MSG);
    if (error) return ($('#loginMsg').textContent = 'اسم المستخدم أو كلمة المرور غير صحيحة');
    f.reset();
    await enter(data.user);
  });

  const pwDlg = $('#pwDialog');
  $('#pwBtn').addEventListener('click', () => { $('#pwForm').reset(); $('#pwMsg').textContent = ''; pwDlg.showModal(); });
  $('#pwCancel').addEventListener('click', () => pwDlg.close());
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, m = $('#pwMsg'), btn = f.querySelector('[type=submit]');
    m.className = 'msg err'; m.textContent = '';
    if (f.new1.value.length < 8) return (m.textContent = 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
    if (f.new1.value !== f.new2.value) return (m.textContent = 'تأكيد كلمة المرور غير مطابق');
    if (f.new1.value === f.cur.value) return (m.textContent = 'كلمة المرور الجديدة مطابقة للحالية');
    btn.disabled = true;
    const { error: e1 } = await sb.auth.signInWithPassword({ email: me.email, password: f.cur.value });
    if (e1) { btn.disabled = false; return (m.textContent = 'كلمة المرور الحالية غير صحيحة'); }
    const { error: e2 } = await sb.auth.updateUser({ password: f.new1.value });
    btn.disabled = false;
    if (e2) return (m.textContent = 'تعذّر التغيير: ' + e2.message);
    pwDlg.close();
    toast('تم تغيير كلمة المرور', 'ok');
  });

  $('#logoutBtn').addEventListener('click', async () => {
    await sb.auth.signOut();
    me = null;
    view.innerHTML = '';
    location.hash = '#/';
    showLogin();
  });

  /* ============================== التوجيه ============================== */
  // وحدة المساعدات (docs/js/aid.js) تستخدم نفس الأدوات المشتركة
  const AID = window.AidModule({
    sb, $, $$, esc, view, toast, getMe: () => me,
    fetchAll: (...a) => fetchAll(...a), checkId: (...a) => checkId(...a), normN: (...a) => normN(...a),
    printDate: d => (d ? window.isoToDMY(d) : ''),
  });
  const ROUTES = { home: homeView, register: registerView, records: recordsView, users: usersView, photos: photosView, whatsapp: whatsappView, issues: issuesView, ...AID.routes };
  const ADMIN_ROUTES = ['users', 'photos', 'whatsapp', ...AID.adminRoutes];

  function route() {
    if (!me) return;
    const [path, qs] = (location.hash.replace(/^#\/?/, '') || 'home').split('?');
    let name = path || 'home';
    if (!ROUTES[name] || (ADMIN_ROUTES.includes(name) && me.role !== 'admin')) name = 'home';
    const navName = name === 'aid-person' || name === 'aid-new' ? 'aid' : name;
    $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.route === navName));
    window.scrollTo(0, 0);
    ROUTES[name](new URLSearchParams(qs || ''));
  }
  window.addEventListener('hashchange', route);

  /* ============================== الرئيسية ============================== */
  async function homeView() {
    view.innerHTML = `<div class="page-head"><div><h2>مرحباً، ${esc(me.full_name || '')}</h2><p>${new Date().toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p></div></div><p class="empty">جارِ التحميل…</p>`;

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const month = new Date(today.getFullYear(), today.getMonth(), 1);
    const count = from => {
      let q = sb.from('orphans').select('id', { count: 'exact', head: true });
      return from ? q.gte('created_at', from.toISOString()) : q;
    };
    const admin = me.role === 'admin';
    const [t, m, all, recent, todayRows, profs] = await Promise.all([
      count(today), count(month), count(null),
      sb.from('orphans').select('id, orphan_code, full_name, created_at').order('created_at', { ascending: false }).limit(8),
      admin ? sb.from('orphans').select('created_by').gte('created_at', today.toISOString()) : Promise.resolve({ data: [] }),
      admin ? sb.from('profiles').select('id, full_name') : Promise.resolve({ data: [] }),
    ]);
    if (t.error) return (view.innerHTML = `<p class="msg err">تعذّر تحميل البيانات: ${esc(t.error.message)}</p>`);

    const names = Object.fromEntries((profs.data || []).map(p => [p.id, p.full_name]));
    const byUser = {};
    (todayRows.data || []).forEach(r => { const n = names[r.created_by] || 'غير محدد'; byUser[n] = (byUser[n] || 0) + 1; });

    const rows = (recent.data || []).map(r => `
      <tr><td>${esc(r.orphan_code)}</td><td><b>${esc(r.full_name)}</b></td><td>${fmtDate(r.created_at)}</td>
      <td class="act"><button class="btn link" data-print="${r.id}">طباعة</button><a class="btn link" href="#/register?id=${r.id}">تعديل</a></td></tr>`).join('');

    view.innerHTML = `
      <div class="page-head"><div><h2>مرحباً، ${esc(me.full_name || '')}</h2><p>${new Date().toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p></div></div>
      <div class="stats">
        <div class="stat hero"><div class="lbl">المسجَّلون اليوم</div><div class="num">${t.count ?? 0}</div><div class="hint">${admin ? 'إجمالي كل المسجِّلين' : 'من تسجيلاتك أنت'}</div></div>
        <div class="stat"><div class="lbl">هذا الشهر</div><div class="num">${m.count ?? 0}</div></div>
        <div class="stat"><div class="lbl">الإجمالي</div><div class="num">${all.count ?? 0}</div></div>
      </div>
      <div class="cta"><a class="btn lg" href="#/register">+ تسجيل يتيم جديد</a><a class="btn ghost lg" href="#/records">عرض السجلات</a><button class="btn ghost lg" id="homeScan" type="button">📷 مسح QR</button></div>
      <div class="cols ${admin ? 'two' : ''}">
        <div class="card"><h3>آخر التسجيلات</h3>
          ${rows ? `<div class="table-wrap"><table class="list"><thead><tr><th>رقم الهوية</th><th>الاسم</th><th>التاريخ</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="empty">لا توجد تسجيلات بعد.</p>'}
        </div>
        ${admin ? `<div class="card"><h3>تسجيلات اليوم حسب المسجِّل</h3>
          ${Object.keys(byUser).length ? `<ul class="by-user">${Object.entries(byUser).map(([n, c]) => `<li><span>${esc(n)}</span><b>${c}</b></li>`).join('')}</ul>` : '<p class="empty">لا توجد تسجيلات اليوم.</p>'}
        </div>` : ''}
      </div>
      <div id="aidHome" style="margin-top:28px"></div>`;
    AID.homeSection($('#aidHome'));
    view.onclick = e => { const b = e.target.closest('[data-print]'); if (b) printRecord(b.dataset.print); };
    $('#homeScan').onclick = openScanner;
  }

  /* ============================== نموذج التسجيل ============================== */
  const GENDER = [['male', 'ذكر', 'Male'], ['female', 'أنثى', 'Female']];
  const YN = [['true', 'نعم', 'Yes'], ['false', 'لا', 'No']];
  const MSTATUS = [['alive', 'على قيد الحياة', 'Alive'], ['deceased', 'متوفاة', 'Deceased']];
  const HOUSING = [['owned', 'ملك / Owned'], ['rented', 'إيجار / Rented'], ['temporary', 'مؤقت / Temporary'], ['shared', 'مشترك / Shared'], ['sponsored', 'مكفول / Sponsored']];
  const GUARD_REL = ['الأم', 'الأب', 'الجد', 'الجدة', 'العم', 'العمة', 'الخال', 'الخالة', 'الأخ', 'الأخت', 'زوجة العم', 'قريب آخر'].map(x => [x, x]);
  const RELATIONS = ['أخ شقيق', 'أخت شقيقة', 'أخ غير شقيق', 'أخت غير شقيقة'];
  const F = (name, ar, en, o = {}) => ({ name, ar, en, ...o });
  const H = text => ({ heading: text });

  const SECTIONS = [
    { n: 1, ar: 'البيانات الشخصية لليتيم', en: 'Orphan Personal Information', photo: true, fields: [
      F('full_name', 'الاسم الكامل', 'Full Name', { req: 1 }),
      F('orphan_code', 'رقم الهوية (لليتيم)', 'ID Number'),
      F('gender', 'الجنس', 'Gender', { type: 'radio', options: GENDER, req: 1 }),
      F('birth_date', 'تاريخ الميلاد', 'Date of Birth', { type: 'date', req: 1 }),
      F('age', 'العمر', 'Age', { type: 'number', int: 1, min: 0, max: 30, req: 1 }),
      F('nationality', 'الجنسية', 'Nationality', { req: 1 }),
      F('mobile', 'رقم الهاتف', 'Mobile Number', { type: 'tel', phone: 1, req: 1 }),
      F('arrival_date', 'تاريخ الوصول إلى مصر', 'Date of Arrival in Egypt', { type: 'date' }),
      F('sponsorship_start', 'تاريخ بدء الكفالة', 'Sponsorship Start Date', { type: 'date' }),
      F('sponsorship_end', 'تاريخ انتهاء الكفالة', 'Sponsorship End Date', { type: 'date' }),
      F('address', 'عنوان السكن الحالي', 'Current Address', { type: 'textarea', span: 1, req: 1 }),
    ] },
    { n: 2, fam: 1, ar: 'بيانات الأب', en: "Father's Information", fields: [
      F('father_name', 'اسم الأب', "Father's Name", { req: 1 }),
      F('father_birth_date', 'تاريخ الميلاد', 'Date of Birth', { type: 'date' }),
      F('father_death_date', 'تاريخ الوفاة', 'Date of Death', { type: 'date', req: 1 }),
      F('father_death_cause', 'سبب الوفاة', 'Cause of Death', { req: 1 }),
      F('father_death_place', 'مكان الوفاة', 'Place of Death'),
    ] },
    { n: 3, fam: 1, ar: 'بيانات الأم', en: "Mother's Information", fields: [
      F('mother_name', 'اسم الأم', "Mother's Name", { req: 1 }),
      F('mother_status', 'الحالة', 'Status', { type: 'radio', options: MSTATUS, req: 1 }),
      F('mother_birth_date', 'تاريخ الميلاد', 'Date of Birth', { type: 'date' }),
      F('mother_occupation', 'المهنة', 'Occupation'),
      F('mother_phone', 'رقم الهاتف', 'Mobile Number', { type: 'tel', phone: 1 }),
      F('mother_death_date', 'تاريخ الوفاة', 'Date of Death', { type: 'date', showIf: ['mother_status', 'deceased'] }),
      F('mother_death_cause', 'سبب الوفاة', 'Cause of Death', { showIf: ['mother_status', 'deceased'] }),
    ] },
    { n: 4, fam: 1, ar: 'بيانات الإخوة والأخوات', en: 'Siblings Information', siblings: true, fields: [] },
    { n: 5, ar: 'الحالة الصحية', en: 'Health Status', fields: [
      F('has_illness', 'هل يعاني اليتيم من مرض أو إعاقة؟', 'Does the orphan suffer from an illness or disability?', { type: 'radio', options: YN, bool: 1, req: 1, span: 1 }),
      F('illness_details', 'نوع المرض أو الإصابة وتفاصيلها', 'Type of Illness or Injury & Details', { type: 'textarea', span: 1, showIf: ['has_illness', 'true'] }),
      F('war_injury', 'هل الإصابة ناتجة عن الحرب؟', 'Is the injury a result of the war?', { type: 'radio', options: YN, bool: 1, showIf: ['has_illness', 'true'] }),
      F('needs_treatment', 'هل يحتاج إلى علاج مستمر؟', 'Does the orphan need continuous treatment?', { type: 'radio', options: YN, bool: 1, showIf: ['has_illness', 'true'] }),
      F('treatment_cost', 'المصروف الشهري للعلاج والأدوية (جنيه مصري)', 'Monthly Cost of Treatment & Medication (EGP)', { type: 'number', showIf: ['has_illness', 'true'] }),
    ] },
    { n: 6, fam: 1, ar: 'بيانات السكن', en: 'Housing Information', fields: [
      F('housing_type', 'نوع السكن', 'Type of Housing', { type: 'select', options: HOUSING, req: 1 }),
      F('household_members', 'عدد أفراد الأسرة المقيمين في السكن', 'Number of Family Members Living in the Residence', { type: 'number', int: 1, req: 1 }),
      F('housing_address', 'عنوان السكن بالتفصيل', 'Full Address of Residence', { type: 'textarea', span: 1, req: 1 }),
      F('monthly_rent', 'قيمة الإيجار الشهري (جنيه مصري)', 'Monthly Rent Amount (EGP)', { type: 'number' }),
    ] },
    { n: 7, fam: 1, ar: 'الوضع المالي والمعيشي للأسرة', en: 'Family Financial & Living Situation', fields: [
      F('orphans_count', 'عدد الأيتام', 'Number of Orphans', { type: 'number', int: 1, req: 1 }),
      F('family_members', 'عدد أفراد الأسرة', 'Total Number of Family Members', { type: 'number', int: 1, req: 1 }),
      F('guardian', 'اسم المعيل (رباعي)', 'Name of the Family Guardian', { req: 1 }),
      F('guardian_relation', 'صلة القرابة بالمعيل', 'Guardian Relationship', { type: 'select', options: GUARD_REL, req: 1 }),
      F('guardian_id_number', 'رقم هوية المعيل', "Guardian's ID Number"),
      F('income_source', 'مصدر دخل الأسرة', 'Family Source of Income', { req: 1 }),
      F('monthly_income', 'متوسط دخل الأسرة الشهري (جنيه مصري)', 'Average Monthly Family Income (EGP)', { type: 'number', req: 1 }),
      F('other_support', 'هل تتلقى الأسرة مساعدات من جهات أخرى؟', 'Does the family receive support from other organizations?', { type: 'radio', options: YN, bool: 1, req: 1 }),
      H('المصروفات الشهرية (جنيه مصري)'),
      F('exp_rent', 'الإيجار', 'Rent', { type: 'number', exp: 1 }),
      F('exp_food', 'الطعام والشراب', 'Food & Beverages', { type: 'number', exp: 1 }),
      F('exp_treatment', 'العلاج والأدوية', 'Treatment & Medication', { type: 'number', exp: 1 }),
      F('exp_education', 'التعليم والمواصلات', 'Education & Transportation', { type: 'number', exp: 1 }),
      F('exp_other', 'مصروفات أخرى', 'Other Expenses', { type: 'number', exp: 1 }),
      F('exp_total', 'الإجمالي', 'Total', { type: 'number', readonly: 1 }),
    ] },
  ];
  const ALL_FIELDS = SECTIONS.flatMap(s => s.fields).filter(f => f.name);
  // حقول العائلة المشتركة (تُحفظ في جدول families) + قائمة الإخوة غير المسجلين
  const FAMILY_NAMES = new Set([...SECTIONS.filter(x => x.fam).flatMap(x => x.fields).filter(x => x.name).map(x => x.name), 'siblings']);
  const split = all => {
    const orphan = {}, family = {};
    for (const [k, v] of Object.entries(all)) (FAMILY_NAMES.has(k) ? family : orphan)[k] = v;
    return { orphan, family };
  };
  const FAM_CARD = `<section class="sec" id="famSec"><div class="sec-h"><div class="sec-n">🔗</div><div><h3>ربط العائلة</h3><small>Family Link</small></div></div>
    <div class="sec-b"><div class="fld span2"><div id="famChip" class="banner"></div></div>
    <div class="fld span2"><label for="famQ">ابحث عن أخ أو أخت مسجَّل لربط العائلة (اسم اليتيم أو رقم الهوية أو اسم الأم أو المعيل)<small>Search</small></label>
      <input id="famQ" type="search" autocomplete="off" placeholder="اكتب 3 أحرف على الأقل…"><ul id="famRes" class="fam-res"></ul></div>
    <p class="note">عند الربط تُعبَّأ بيانات الأب والأم والسكن والمعيل والدخل والمصروفات من العائلة، وتكون <b>مشتركة</b>: أي تعديل عليها يظهر عند كل أيتام العائلة. الحالة الصحية تبقى خاصة بكل يتيم.</p></div></section>`;

  function fieldHTML(f) {
    if (f.heading) return `<h4 class="sub-h">${f.heading}</h4>`;
    const id = 'f_' + f.name;
    const t = f.type || 'text';
    let input;
    if (t === 'radio') {
      input = `<div class="seg" role="radiogroup">${f.options.map(([v, a, e]) =>
        `<label><input type="radio" name="${f.name}" value="${v}"><span>${a}<small>${e}</small></span></label>`).join('')}</div>`;
    } else if (t === 'select') {
      input = `<select id="${id}" name="${f.name}"><option value="">— اختر / Select —</option>${f.options.map(([v, tx]) => `<option value="${v}">${tx}</option>`).join('')}</select>`;
    } else if (t === 'textarea') {
      input = `<textarea id="${id}" name="${f.name}" rows="2"></textarea>`;
    } else {
      const extra = t === 'number' ? ` inputmode="${f.int ? 'numeric' : 'decimal'}" step="${f.int ? 1 : 'any'}" min="${f.min ?? 0}"${f.max != null ? ` max="${f.max}"` : ''}` :
        t === 'tel' ? ' dir="ltr" inputmode="tel"' : '';
      input = `<input id="${id}" name="${f.name}" type="${t}"${extra}${f.readonly ? ' readonly tabindex="-1"' : ''} autocomplete="off">`;
    }
    const span = t === 'textarea' || f.span ? ' span2' : '';
    return `<div class="fld${span}" data-name="${f.name}"${f.showIf ? ` data-showif="${f.showIf.join('=')}"` : ''}>
      <label for="${id}">${f.ar}${f.req ? '<i>*</i>' : ''}<small>${f.en}</small></label>${input}</div>`;
  }

  function siblingRowHTML(i, s = {}) {
    return `<div class="sib" data-i>
      <div class="no">${i}</div>
      <div><label>الاسم</label><input data-s="name" value="${esc(s.name)}"></div>
      <div><label>صلة القرابة</label><select data-s="relation"><option value=""></option>${RELATIONS.map(r => `<option ${s.relation === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
      <div><label>تاريخ الميلاد</label><input type="date" data-s="birth_date" value="${esc(s.birth_date)}"></div>
      <div><label>تاريخ الوفاة (إن وجد)</label><input type="date" data-s="death_date" value="${esc(s.death_date)}"></div>
      <button type="button" class="rm" title="حذف" aria-label="حذف">×</button></div>`;
  }

  async function registerView(params) {
    const editId = params.get('id');
    view.innerHTML = `<div class="page-head"><div><h2>${editId ? 'تعديل بيانات يتيم' : 'تسجيل يتيم جديد'}</h2><p>الحقول المعلَّمة بـ <b style="color:var(--danger)">*</b> إلزامية</p></div></div>
      <div id="draftBanner" class="banner" hidden></div>
      <form id="regForm" class="reg" novalidate autocomplete="off">
        ${SECTIONS.map(s => `
          <section class="sec"><div class="sec-h"><div class="sec-n">${s.n}</div><div><h3>${s.ar}</h3><small>${s.en}</small></div>${s.fam ? '<span class="tag fam">مشتركة مع العائلة</span>' : ''}</div>
          <div class="sec-b">
            ${s.photo ? `<div class="photo-up"><div class="ph" id="phBox" title="اختيار صورة"><img id="phImg" alt="" hidden><svg viewBox="0 0 24 24"><circle cx="12" cy="7.5" r="4.5"/><path d="M3 22c0-5 4-8.5 9-8.5s9 3.5 9 8.5z"/></svg></div>
              <div class="tx"><button type="button" class="btn ghost sm" id="phBtn">اختيار / التقاط صورة اليتيم</button><small>أي مقاس، وتُصغَّر تلقائياً</small><input type="file" id="phInput" accept="image/*" hidden></div></div>` : ''}
            ${s.siblings ? `<div id="famMembers" class="members" hidden></div><div class="fld span2"><b>إخوة آخرون غير مسجَّلين في النظام:</b></div><div class="sibs" id="sibs"></div><div class="fld span2"><button type="button" class="btn ghost sm" id="addSib" style="align-self:flex-start">+ إضافة أخ / أخت</button></div>` : ''}
            ${s.fields.map(fieldHTML).join('')}
          </div></section>${s.n === 1 ? FAM_CARD : ''}`).join('')}
        <div class="savebar"><p id="regMsg" class="msg"></p><small id="draftNote"></small>
          <div class="btns"><a class="btn ghost" href="#/records">إلغاء</a>${editId ? '<a class="btn ghost" href="#/aid-person?orphan=' + editId + '">🎁 المساعدات</a><button type="button" class="btn ghost" id="printEditBtn">🖨 طباعة</button><a class="btn ghost" href="cards.html?ids=' + editId + '" target="_blank" rel="noopener">🪪 بطاقة</a>' : '<button type="button" class="btn ghost" id="draftBtn">💾 حفظ مؤقت</button>'}<button type="submit" class="btn lg" id="saveBtn">${editId ? 'حفظ التعديلات' : 'حفظ'}</button></div></div>
      </form>`;

    const form = $('#regForm');
    initDates(form);
    const msg = $('#regMsg');
    const setMsg = (t, k = '') => { msg.textContent = t; msg.className = 'msg ' + k; };
    let photoBlob = null;
    let existingPhoto = null;
    let record = null;
    let familyId = null;
    let dirty = false; // تعديلات لم تُحفظ بعد
    let members = [];

    // الإخوة
    const sibs = $('#sibs');
    const renumber = () => $$('.sib', sibs).forEach((r, i) => ($('.no', r).textContent = i + 1));
    const addSib = (s = {}) => {
      if ($$('.sib', sibs).length >= 20) return toast('الحد الأقصى 20 أخاً وأختاً');
      sibs.insertAdjacentHTML('beforeend', siblingRowHTML($$('.sib', sibs).length + 1, s));
      initDates(sibs);
    };
    $('#addSib').onclick = () => addSib();
    sibs.onclick = e => { if (e.target.closest('.rm')) { e.target.closest('.sib').remove(); renumber(); } };
    addSib();

    // الاعتماديات والحسابات
    function applyDeps() {
      $$('[data-showif]', form).forEach(d => {
        const [n, v] = d.dataset.showif.split('=');
        const show = form.elements[n]?.value === v;
        d.hidden = !show;
        $$('input, select, textarea', d).forEach(i => {
          i.disabled = !show;
          if (!show) i.type === 'radio' ? (i.checked = false) : (i.value = '');
        });
      });
    }
    const calcTotal = () => {
      const v = $$('[name^="exp_"]:not([name="exp_total"])', form).map(i => parseFloat(i.value)).filter(n => !isNaN(n));
      form.exp_total.value = v.length ? +v.reduce((a, b) => a + b, 0).toFixed(2) : '';
    };
    form.addEventListener('change', e => {
      applyDeps();
      if (e.target.name === 'birth_date' && e.target.value) {
        const b = new Date(e.target.value), n = new Date();
        let a = n.getFullYear() - b.getFullYear();
        if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--;
        if (a >= 0 && a <= 30) form.age.value = a;
      }
    });
    form.addEventListener('input', e => {
      if (e.target.name?.startsWith('exp_')) calcTotal();
      e.target.closest('.fld')?.classList.remove('invalid');
    });
    applyDeps();
    if (!editId) form.nationality.value = 'فلسطيني'; // افتراضي، قابل للتعديل

    // الصورة
    const showPhoto = src => { const i = $('#phImg'); i.src = src; i.hidden = false; $('#phBox svg').style.display = 'none'; };
    $('#phBtn').onclick = $('#phBox').onclick = () => $('#phInput').click();
    $('#phInput').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try { dirty = true; photoBlob = await resizeImage(file); photoData = await blobToData(photoBlob); showPhoto(URL.createObjectURL(photoBlob)); queueDraft(); }
      catch { photoBlob = null; toast('تعذّر قراءة الصورة. استخدم JPG أو PNG', 'err'); }
    };

    // ===== ربط العائلة =====
    const famChip = $('#famChip'), famRes = $('#famRes'), famQ = $('#famQ'), famMembers = $('#famMembers');
    function renderFamily() {
      famChip.className = 'banner' + (familyId ? ' ok' : '');
      famChip.innerHTML = familyId
        ? `<span>🔗 مرتبط بعائلة${members.length ? ' — الأيتام: ' + members.map(m => esc(m.full_name)).join('، ') : ''}</span><button type="button" class="btn link red" id="unlinkFam">إلغاء الربط</button>`
        : '<span>عائلة جديدة — ابحث أدناه إن كان لليتيم أخ أو أخت مسجَّل في النظام لربطهما</span>';
      const others = members.filter(m => m.id !== editId);
      famMembers.hidden = !others.length;
      famMembers.innerHTML = others.length ? '<small>إخوة مسجَّلون في النظام (يظهرون تلقائياً في الاستمارة المطبوعة):</small>' + others.map(m => `<span class="chip">${esc(m.full_name)}</span>`).join('') : '';
      const u = $('#unlinkFam');
      if (u) u.onclick = () => { familyId = null; members = []; renderFamily(); queueDraft(); toast('أُلغي الربط: ستُحفظ البيانات الحالية كعائلة جديدة'); };
    }
    async function loadMembers() {
      if (!familyId) { members = []; return; }
      const { data } = await sb.rpc('family_members', { fid: familyId });
      members = data || [];
    }
    async function linkFamily(fid) {
      const { data, error } = await sb.rpc('get_family', { fid });
      const fam = Array.isArray(data) ? data[0] : data;
      if (error || !fam) return toast('تعذّر تحميل بيانات العائلة', 'err');
      familyId = fid;
      fill({ ...collect(), ...fam });
      await loadMembers();
      renderFamily();
      famRes.innerHTML = '';
      famQ.value = '';
      toast('تم ربط اليتيم بالعائلة وتعبئة بياناتها المشتركة', 'ok');
      queueDraft();
    }
    let searchTimer;
    famQ.oninput = () => {
      clearTimeout(searchTimer);
      const q = famQ.value.trim();
      if (q.length < 3) { famRes.innerHTML = q ? '<li class="hint">اكتب 3 أحرف على الأقل</li>' : ''; return; }
      searchTimer = setTimeout(async () => {
        const { data, error } = await sb.rpc('search_families', { q });
        if (error) { famRes.innerHTML = '<li class="hint">تعذّر البحث. تأكد من تشغيل migration_v5.sql</li>'; return; }
        const seen = new Set();
        const rows = (data || []).filter(r => (seen.has(r.family_id) ? false : seen.add(r.family_id)) && r.family_id !== familyId);
        famRes.innerHTML = rows.map(r => `<li data-fid="${r.family_id}"><b>${esc(r.orphan_name)}</b> <small>${esc(r.orphan_code || '')} — الأم: ${esc(r.mother_name || '—')} — المعيل: ${esc(r.guardian || '—')} — ${r.members} يتيم</small></li>`).join('') || '<li class="hint">لا توجد نتائج</li>';
      }, 350);
    };
    famRes.onclick = e => { const li = e.target.closest('[data-fid]'); if (li) linkFamily(li.dataset.fid); };
    renderFamily();

    form.addEventListener('input', () => { dirty = true; });
    form.addEventListener('change', () => { dirty = true; });
    form.addEventListener('click', e => { if (e.target.closest('#addSib, .rm, #unlinkFam, #famRes')) dirty = true; });
    if (editId) $('#printEditBtn').onclick = () => {
      if (dirty) { // لا طباعة قبل الحفظ حتى لا تخرج نسخة قديمة
        toast('لديك تعديلات غير محفوظة. احفظ أولاً ثم اطبع', 'err');
        const sb = $('#saveBtn'); sb.classList.add('attn'); setTimeout(() => sb.classList.remove('attn'), 2000);
        sb.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      printRecord(editId);
    };

    // تحميل سجل للتعديل
    if (editId) {
      setMsg('جارِ تحميل السجل…');
      const { data, error } = await sb.from('orphans').select('*').eq('id', editId).single();
      if (error || !data) { setMsg('تعذّر العثور على السجل', 'err'); $('#saveBtn').disabled = true; }
      else {
        record = data;
        let fam = {};
        if (data.family_id) {
          const { data: fr } = await sb.from('families').select('*').eq('id', data.family_id).maybeSingle();
          if (fr) { fam = fr; familyId = fr.id; }
        }
        fill({ ...data, ...fam });
        await loadMembers();
        renderFamily();
        setMsg('');
        if (data.photo_path) {
          existingPhoto = data.photo_path;
          const { data: s } = await sb.storage.from(PHOTO_BUCKET).createSignedUrl(data.photo_path, 3600);
          if (s?.signedUrl) showPhoto(s.signedUrl);
        }
      }
    }

    function fill(rec) {
      ALL_FIELDS.forEach(f => {
        const v = rec[f.name];
        if ((f.type || 'text') === 'radio') {
          $$(`[name="${f.name}"]`, form).forEach(r => (r.checked = v !== null && v !== undefined && String(v) === r.value));
        } else form.elements[f.name].value = v ?? '';
      });
      sibs.innerHTML = '';
      const list = (rec.siblings || []).slice(0, 20);
      (list.length ? list : [{}]).forEach(s => addSib(s));
      applyDeps();
      calcTotal();
    }

    function collect() {
      const d = {};
      ALL_FIELDS.forEach(f => {
        const t = f.type || 'text';
        const el = form.elements[f.name];
        let v;
        if (t === 'radio') v = el.value === '' ? null : el.value;
        else { v = el.disabled ? '' : el.value.trim(); v = v === '' ? null : v; }
        if (v !== null && f.bool) v = v === 'true';
        else if (v !== null && t === 'number') v = Number(v);
        d[f.name] = v;
      });
      d.siblings = $$('.sib', sibs).map(r => ({
        name: $('[data-s=name]', r).value.trim(), relation: $('[data-s=relation]', r).value,
        birth_date: $('[data-s=birth_date]', r).value || null, death_date: $('[data-s=death_date]', r).value || null,
      })).filter(s => s.name || s.relation || s.birth_date || s.death_date);
      return d;
    }

    function validate() {
      $$('.fld.invalid', form).forEach(x => x.classList.remove('invalid'));
      let first = null;
      ALL_FIELDS.forEach(f => {
        const el = form.elements[f.name];
        const wrap = $(`.fld[data-name="${f.name}"]`, form);
        if (!wrap || wrap.hidden) return;
        const t = f.type || 'text';
        const val = t === 'radio' ? el.value : el.value.trim();
        let bad = f.req && !val;
        if (!bad && val && f.phone && !/^\+?[0-9 ]{8,16}$/.test(val)) bad = true;
        if (!bad && t === 'date' && el.dataset.bad === '1') bad = true;
        if (!bad && val && t === 'number' && (isNaN(Number(val)) || Number(val) < (f.min ?? 0) || (f.max != null && Number(val) > f.max))) bad = true;
        if (bad) { wrap.classList.add('invalid'); first ??= wrap; }
      });
      // الإخوة: إن كُتب الاسم فصلة القرابة إلزامية
      $$('.sib', sibs).forEach(r => {
        const rel = $('[data-s=relation]', r);
        rel.classList.remove('bad');
        if ($('[data-s=name]', r).value.trim() && !rel.value) { rel.classList.add('bad'); first ??= r; }
        $$('input[data-date]', r).forEach(di => { if (di.dataset.bad === '1') { di.classList.add('bad-date'); first ??= r; } });
      });
      if (first) {
        first.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setMsg('برجاء استكمال الحقول المحددة باللون الأحمر', 'err');
        return false;
      }
      return true;
    }

    // ===== المسودة: حفظ مؤقت في هذا المتصفح أثناء الإدخال =====
    const DKEY = 'tp_draft_' + me.id;
    let photoData = null;
    let dt;
    const blobToData = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
    const hasContent = d => !!photoData || d.siblings.length > 0 ||
      Object.entries(d).some(([k, v]) => k === 'siblings' ? false : k === 'nationality' ? (v && v !== 'فلسطيني') : (v !== null && v !== ''));
    function clearDraft() { clearTimeout(dt); try { localStorage.removeItem(DKEY); } catch { /* ignore */ } }
    function saveDraft(manual) {
      if (editId) return;
      const d = collect();
      if (!hasContent(d)) { if (manual) toast('لا توجد بيانات لحفظها بعد'); return; }
      try {
        localStorage.setItem(DKEY, JSON.stringify({ d, photo: photoData, t: Date.now(), fam: familyId }));
        $('#draftNote').textContent = 'حُفظت مسودة ' + new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        if (manual) toast('تم حفظ المسودة مؤقتاً', 'ok');
      } catch { if (manual) toast('تعذّر حفظ المسودة', 'err'); }
    }
    const queueDraft = () => { clearTimeout(dt); dt = setTimeout(() => saveDraft(false), 800); };
    if (!editId) {
      form.addEventListener('input', queueDraft);
      form.addEventListener('change', queueDraft);
      form.addEventListener('click', e => { if (e.target.closest('#addSib, .rm')) queueDraft(); });
      $('#draftBtn').onclick = () => saveDraft(true);
      try {
        const raw = localStorage.getItem(DKEY);
        if (raw) {
          const { d, photo, t, fam } = JSON.parse(raw);
          fill(d);
          if (fam) { familyId = fam; loadMembers().then(renderFamily); }
          if (photo) fetch(photo).then(r => r.blob()).then(b => { photoData = photo; photoBlob = b; showPhoto(photo); });
          const bn = $('#draftBanner');
          bn.hidden = false;
          bn.innerHTML = `<span>تم استرجاع مسودة محفوظة (${new Date(t).toLocaleString('ar-EG')})</span><button type="button" class="btn link red" id="clrDraft">مسح المسودة وبدء نموذج جديد</button>`;
          $('#clrDraft').onclick = () => { clearDraft(); route(); };
        }
      } catch { /* ignore */ }
    }

    form.onsubmit = async e => {
      e.preventDefault();
      if (!validate()) return;
      const btn = $('#saveBtn');
      btn.disabled = true;
      setMsg('جارِ الحفظ…');
      try {
        const { orphan: data, family } = split(collect());
        const wasLinked = !!familyId;
        let fid = familyId;
        if (!wasLinked) {
          fid = crypto.randomUUID();
          const { error: fe } = await sb.from('families').insert({ ...family, id: fid });
          if (fe) throw fe;
        }
        data.family_id = fid;
        const id = editId || crypto.randomUUID();
        if (photoBlob) {
          const path = `${id}.jpg`;
          const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, photoBlob, { contentType: 'image/jpeg', upsert: !!editId && !!existingPhoto });
          if (error) throw error;
          data.photo_path = path;
        }
        if (editId) {
          const { error } = await sb.from('orphans').update(data).eq('id', editId);
          if (error) throw error;
        } else {
          data.id = id;
          const { error } = await sb.from('orphans').insert(data);
          if (error) throw error;
        }
        if (wasLinked) {
          const { error: fe2 } = await sb.from('families').update(family).eq('id', fid);
          if (fe2) throw fe2;
        }
        clearDraft();
        showSuccess(id, data.full_name, !!editId);
      } catch (err) {
        console.error(err);
        setMsg(err?.code === '23505' ? 'رقم الهوية مسجّل من قبل' : 'تعذّر الحفظ: ' + (err?.message || err), 'err');
        btn.disabled = false;
      }
    };
  }

  function showSuccess(id, name, edited) {
    view.innerHTML = `<div class="card success"><div class="ic">✔</div>
      <h2>${edited ? 'تم حفظ التعديلات' : 'تم تسجيل البيانات بنجاح'}</h2>
      <p>${esc(name)}</p>
      <div class="cta"><button class="btn" id="rePrint">🖨 طباعة الاستمارة</button><a class="btn ghost" href="#/register" id="again">تسجيل يتيم آخر</a><a class="btn ghost" href="#/records">عرض السجلات</a></div></div>`;
    $('#rePrint').onclick = () => printRecord(id);
    $('#again').onclick = () => { if (location.hash === '#/register') route(); };
  }

  /* ============================== السجلات ============================== */
  async function recordsView() {
    const admin = me.role === 'admin';
    view.innerHTML = `<div class="page-head"><div><h2>السجلات</h2><p>${admin ? 'كل الأيتام المسجَّلين' : 'السجلات التي أدخلتها أنت'}</p></div>
      <div class="cta" style="margin:0"><a class="btn" href="#/register">+ تسجيل جديد</a><button class="btn ghost" id="scanBtn" type="button">📷 مسح QR</button><button class="btn ghost" id="cardsBtn" type="button" disabled>🪪 بطاقات المحدد</button>${admin ? '<button class="btn ghost" id="exportBtn">تصدير Excel (CSV)</button>' : ''}</div></div>
      <div class="toolbar"><input id="search" type="search" placeholder="بحث بالاسم أو رقم الهوية أو اسم الأم أو الهاتف…"><span class="count" id="count"></span></div>
      <div class="card" style="padding:0"><div class="table-wrap"><table class="list"><thead><tr>
        <th><input type="checkbox" id="selAll" title="تحديد الكل"></th><th>رقم الهوية</th><th>الاسم الكامل</th><th>الجنس</th><th>العمر</th><th>اسم الأم</th><th>الهاتف</th><th>التسجيل</th>${admin ? '<th>المسجِّل</th>' : ''}<th></th></tr></thead>
        <tbody id="rows"><tr><td colspan="10" class="empty">جارِ التحميل…</td></tr></tbody></table></div></div>`;

    const [recs, profs] = await Promise.all([
      sb.from('orphans').select('id, orphan_code, full_name, gender, age, mobile, created_at, created_by, family_id, family:families(mother_name, guardian)').order('created_at', { ascending: false }).limit(2000),
      admin ? sb.from('profiles').select('id, full_name') : Promise.resolve({ data: [] }),
    ]);
    if (recs.error) return ($('#rows').innerHTML = `<tr><td colspan="10" class="msg err">${esc(recs.error.message)}</td></tr>`);
    const names = Object.fromEntries((profs.data || []).map(p => [p.id, p.full_name]));
    const records = recs.data;
    const sel = new Set();

    const render = () => {
      const q = $('#search').value.trim().toLowerCase();
      const scanned = q.match(/id=([0-9a-f-]{36})/); // لصق رابط QR في البحث
      if (scanned) { location.hash = '#/register?id=' + scanned[1]; return; }
      const list = records.filter(r => !q || [r.full_name, r.orphan_code, r.family?.mother_name, r.family?.guardian, r.mobile].some(v => String(v ?? '').toLowerCase().includes(q)));
      $('#count').textContent = `${list.length} سجل`;
      $('#rows').innerHTML = list.length ? list.map(r => `<tr class="clk" data-open="${r.id}"><td><input type="checkbox" data-sel="${r.id}" ${sel.has(r.id) ? 'checked' : ''}></td>
        <td>${esc(r.orphan_code)}</td><td><b>${esc(r.full_name)}</b></td>
        <td>${r.gender === 'male' ? 'ذكر' : r.gender === 'female' ? 'أنثى' : ''}</td><td>${esc(r.age)}</td>
        <td>${esc(r.family?.mother_name)}</td><td dir="ltr" style="text-align:end">${esc(r.mobile)}</td><td>${fmtDate(r.created_at)}</td>
        ${admin ? `<td>${esc(names[r.created_by] || '')}</td>` : ''}
        <td class="act"><button class="btn link" data-print="${r.id}">طباعة</button><a class="btn link" href="#/register?id=${r.id}">تعديل</a><a class="btn link" href="cards.html?ids=${r.id}" target="_blank" rel="noopener">بطاقة</a><a class="btn link" href="#/aid-person?orphan=${r.id}">المساعدات</a>${admin ? `<button class="btn link red" data-del="${r.id}">حذف</button>` : ''}</td></tr>`).join('')
        : `<tr><td colspan="10" class="empty">لا توجد سجلات.</td></tr>`;
    };
    render();
    $('#search').oninput = render;
    const syncSel = () => { const b = $('#cardsBtn'); b.disabled = !sel.size; b.textContent = sel.size ? `🪪 بطاقات (${sel.size})` : '🪪 بطاقات المحدد'; };
    view.onchange = e => {
      const c = e.target.closest('[data-sel]');
      if (c) { c.checked ? sel.add(c.dataset.sel) : sel.delete(c.dataset.sel); syncSel(); }
      if (e.target.id === 'selAll') { $$('[data-sel]').forEach(x => { x.checked = e.target.checked; e.target.checked ? sel.add(x.dataset.sel) : sel.delete(x.dataset.sel); }); syncSel(); }
    };
    $('#scanBtn').onclick = openScanner;
    $('#cardsBtn').onclick = () => window.open('cards.html?ids=' + [...sel].join(','), '_blank');

    view.onclick = async e => {
      const p = e.target.closest('[data-print]');
      if (p) return printRecord(p.dataset.print);
      const openRow = e.target.closest('tr[data-open]');
      if (openRow && !e.target.closest('button, a, input')) { location.hash = '#/register?id=' + openRow.dataset.open; return; }
      const d = e.target.closest('[data-del]');
      if (d) {
        const r = records.find(x => x.id === d.dataset.del);
        if (!confirm(`حذف سجل "${r.full_name}" نهائياً؟ لا يمكن التراجع عن هذا.`)) return;
        const { data: row } = await sb.from('orphans').select('photo_path').eq('id', r.id).single();
        if (row?.photo_path) await sb.storage.from(PHOTO_BUCKET).remove([row.photo_path]);
        const { error } = await sb.from('orphans').delete().eq('id', r.id);
        if (error) return toast('تعذّر الحذف: ' + error.message, 'err');
        if (r.family_id) { // لا تبقى عائلة بلا أيتام
          const { count } = await sb.from('orphans').select('id', { count: 'exact', head: true }).eq('family_id', r.family_id);
          if (!count) await sb.from('families').delete().eq('id', r.family_id);
        }
        records.splice(records.indexOf(r), 1);
        render();
        toast('تم الحذف', 'ok');
      }
    };
    $('#exportBtn')?.addEventListener('click', exportCSV);
  }

  const HEADERS = {
    orphan_code: 'رقم الهوية', full_name: 'الاسم الكامل', gender: 'الجنس', age: 'العمر', nationality: 'الجنسية', birth_date: 'تاريخ الميلاد',
    mobile: 'الهاتف', arrival_date: 'تاريخ الوصول لمصر', address: 'العنوان الحالي', sponsorship_start: 'بدء الكفالة', sponsorship_end: 'انتهاء الكفالة',
    father_name: 'اسم الأب', father_birth_date: 'ميلاد الأب', father_death_date: 'وفاة الأب', father_death_cause: 'سبب وفاة الأب', father_death_place: 'مكان وفاة الأب',
    mother_name: 'اسم الأم', mother_birth_date: 'ميلاد الأم', mother_occupation: 'مهنة الأم', mother_phone: 'هاتف الأم', mother_status: 'حالة الأم',
    mother_death_date: 'وفاة الأم', mother_death_cause: 'سبب وفاة الأم', siblings: 'الإخوة', has_illness: 'مرض/إعاقة', illness_details: 'تفاصيل المرض',
    war_injury: 'إصابة حرب', needs_treatment: 'علاج مستمر', treatment_cost: 'تكلفة العلاج', housing_type: 'نوع السكن', housing_address: 'عنوان السكن',
    household_members: 'المقيمون في السكن', monthly_rent: 'الإيجار الشهري', orphans_count: 'عدد الأيتام', family_members: 'عدد أفراد الأسرة',
    guardian: 'المعيل', guardian_relation: 'صلة المعيل', guardian_id_number: 'هوية المعيل', income_source: 'مصدر الدخل', monthly_income: 'متوسط الدخل', other_support: 'مساعدات أخرى', exp_rent: 'م. الإيجار',
    exp_food: 'م. الطعام', exp_treatment: 'م. العلاج', exp_education: 'م. التعليم والمواصلات', exp_other: 'م. أخرى', exp_total: 'إجمالي المصروفات', created_at: 'تاريخ التسجيل',
  };
  const LABELS = { male: 'ذكر', female: 'أنثى', alive: 'على قيد الحياة', deceased: 'متوفاة', owned: 'ملك', rented: 'إيجار', temporary: 'مؤقت', shared: 'مشترك', sponsored: 'مكفول' };
  const cell = v => {
    if (v === null || v === undefined) return '';
    if (v === true) v = 'نعم';
    else if (v === false) v = 'لا';
    else if (Array.isArray(v)) v = v.map(s => [s.name, s.relation, s.birth_date, s.death_date].filter(Boolean).join(' - ')).join(' | ');
    else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) { const dt = new Date(v); v = dt.toLocaleDateString('en-GB') + ' ' + dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
    else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) v = window.isoToDMY(v);
    else v = LABELS[v] ?? v;
    return '"' + String(v).replace(/"/g, '""') + '"';
  };
  async function exportCSV() {
    const { data, error } = await sb.from('orphans').select('*, family:families(*)').order('created_at');
    if (error) return toast('تعذّر التصدير: ' + error.message, 'err');
    const keys = Object.keys(HEADERS);
    const csv = [keys.map(k => cell(HEADERS[k])).join(',')].concat(data.map(r => keys.map(k => cell({ ...r, ...(r.family || {}), created_at: r.created_at }[k])).join(','))).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `orphans-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /* ============================== رفع صور دفعة واحدة (للمشرف) ============================== */
  const normN = t => String(t || '').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[_\-.()]+/g, ' ').replace(/\s+/g, ' ').trim();

  async function fetchAll(table, cols) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select(cols).order('created_at').range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  }

  async function photosView() {
    view.innerHTML = `<div class="page-head"><div><h2>رفع صور الأيتام</h2>
      <p>اختر عدة صور دفعة واحدة. تُطابَق مع السجلات باسم الملف: <b>رقم الهوية</b> (مثل 445813496.jpg) أو <b>اسم اليتيم</b>. راجع المطابقة قبل الرفع.</p></div></div>
      <div class="card"><div class="cta" style="margin:0 0 12px"><button class="btn" id="pickPh">اختيار الصور…</button>
        <label class="chk"><input type="checkbox" id="repl"> استبدال الصور الموجودة</label>
        <button class="btn ok" id="goUp" disabled>رفع المطابق</button></div>
        <p id="phMsg" class="msg"></p>
        <div class="table-wrap"><table class="list"><thead><tr><th></th><th>الصورة</th><th>اسم الملف</th><th>اليتيم المطابق</th><th>الحالة</th></tr></thead>
        <tbody id="phRows"><tr><td colspan="5" class="empty">لم تُختر صور بعد.</td></tr></tbody></table></div></div>
      <input type="file" id="phFiles" accept="image/*" multiple hidden>`;

    let orphans = [];
    try { orphans = await fetchAll('orphans', 'id, orphan_code, full_name, photo_path, created_at'); }
    catch (e) { return ($('#phMsg').textContent = 'تعذّر تحميل السجلات: ' + e.message); }
    const byCode = new Map(orphans.map(o => [normN(o.orphan_code).replace(/\s/g, ''), o]));
    const nameWords = orphans.map(o => ({ o, w: normN(o.full_name).split(' ') }));
    let items = [];

    const match = file => {
      const stem = file.name.replace(/\.[^.]+$/, '');
      const n = normN(stem);
      const digits = n.replace(/\s/g, '');
      if (/^\d{4,}$/.test(digits)) return { o: byCode.get(digits) || null, why: 'لا يوجد يتيم بهذا الرقم' };
      const exact = orphans.filter(o => normN(o.full_name) === n);
      if (exact.length === 1) return { o: exact[0] };
      const words = n.split(' ').filter(Boolean);
      if (words.length < 2) return { o: null, why: 'الاسم قصير، استخدم رقم الهوية' };
      const c = nameWords.filter(x => words.every(w => x.w.includes(w)));
      if (c.length === 1) return { o: c[0].o };
      return { o: null, why: c.length ? `يطابق ${c.length} أيتام` : 'لا يوجد يتيم بهذا الاسم' };
    };

    const render = () => {
      const repl = $('#repl').checked;
      const seen = new Set();
      items.forEach(it => {
        it.state = 'none';
        if (!it.o) { it.msg = it.why; return; }
        if (seen.has(it.o.id)) { it.msg = 'صورة أخرى لنفس اليتيم'; return; }
        seen.add(it.o.id);
        if (it.o.photo_path && !repl) { it.msg = 'لها صورة (تخطي)'; it.state = 'skip'; return; }
        it.state = 'ready'; it.msg = it.o.photo_path ? 'ستستبدل الصورة الحالية' : 'جاهزة';
      });
      $('#phRows').innerHTML = items.map((it, i) => `<tr>
        <td><input type="checkbox" data-i="${i}" ${it.state === 'ready' && it.on !== false ? 'checked' : ''} ${it.state !== 'ready' ? 'disabled' : ''}></td>
        <td><img class="th" src="${it.url}" alt=""></td><td dir="ltr" style="text-align:end">${esc(it.file.name)}</td>
        <td>${it.o ? `<b>${esc(it.o.full_name)}</b> <small>${esc(it.o.orphan_code || '')}</small>` : '—'}</td>
        <td><span class="tag ${it.state === 'ready' ? 'ok' : it.state === 'done' ? 'ok' : 'off'}">${esc(it.msg)}</span></td></tr>`).join('');
      const n = items.filter(i => i.state === 'ready' && i.on !== false).length;
      $('#goUp').disabled = !n;
      $('#goUp').textContent = n ? `رفع ${n} صورة` : 'رفع المطابق';
      $('#phMsg').textContent = items.length ? `${items.length} ملف: ${items.filter(i => i.state === 'ready').length} جاهز، ${items.filter(i => i.state === 'none').length} غير مطابق، ${items.filter(i => i.state === 'skip').length} متخطى` : '';
    };

    $('#pickPh').onclick = () => $('#phFiles').click();
    $('#phFiles').onchange = e => {
      items.forEach(i => URL.revokeObjectURL(i.url));
      items = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name)).map(file => ({ file, url: URL.createObjectURL(file), ...match(file) }));
      render();
    };
    $('#repl').onchange = render;
    $('#phRows').onchange = e => { const i = e.target.dataset?.i; if (i !== undefined) { items[i].on = e.target.checked; render(); } };

    $('#goUp').onclick = async () => {
      const todo = items.filter(i => i.state === 'ready' && i.on !== false);
      $('#goUp').disabled = $('#pickPh').disabled = true;
      let done = 0, failed = 0;
      const worker = async () => {
        while (todo.length) {
          const it = todo.shift();
          try {
            const blob = await resizeImage(it.file);
            const path = `${it.o.id}.jpg`;
            const up = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
            if (up.error) throw up.error;
            const u = await sb.from('orphans').update({ photo_path: path }).eq('id', it.o.id);
            if (u.error) throw u.error;
            it.o.photo_path = path; it.state = 'done'; it.msg = 'تم الرفع'; done++;
          } catch (err) { it.state = 'none'; it.msg = 'فشل: ' + (err.message || err); failed++; }
          $('#phMsg').textContent = `جارِ الرفع… ${done + failed}`;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      $('#pickPh').disabled = false;
      render();
      $('#phMsg').textContent = `تم رفع ${done} صورة` + (failed ? ` — فشل ${failed}` : '');
      toast(`تم رفع ${done} صورة` + (failed ? `، وفشل ${failed}` : ''), failed ? 'err' : 'ok');
    };
  }

  /* ============================== رسائل واتساب للمعيلين (للمشرف) ============================== */
  async function callFn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let m = `تعذّر الاتصال بالدالة ${name}. تأكد من نشرها (انظر README).`;
      try { const j = await error.context.json(); if (j?.error) m = j.error; } catch { /* ignore */ }
      throw new Error(m);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  const WA_DEFAULT = 'السلام عليكم ورحمة الله وبركاته\nالسيد/ة {المعيل}،\n\n';
  const validPhone = p => /^\+?[0-9 \-]{8,18}$/.test(String(p || '').trim()) && String(p).replace(/\D/g, '').length >= 8;

  async function whatsappView() {
    view.innerHTML = `<div class="page-head"><div><h2>رسائل واتساب للمعيلين</h2>
      <p>تُرسل عبر منصة SendWhats بوتيرة آمنة (فواصل عشوائية وحدود يومية) حتى لا يُحظر الرقم. الرسائل لا تُرسل قبل تأكيدك.</p></div></div>
      <div class="wa-grid">
        <div class="card"><h3>نص الرسالة</h3>
          <textarea id="waText" rows="9" placeholder="اكتب الرسالة…"></textarea>
          <div class="chips-row"><small>إدراج:</small>
            <button type="button" class="chip btn-chip" data-ins="{المعيل}">{المعيل}</button>
            <button type="button" class="chip btn-chip" data-ins="{الأيتام}">{الأيتام}</button>
            <button type="button" class="chip btn-chip" data-ins="{صلة_القرابة}">{صلة_القرابة}</button></div>
          <small class="note-s">{الأيتام} = الأسماء الأولى لأيتام العائلة. الرسالة تُرسل مرة واحدة لكل عائلة (رقم واحد).</small></div>
        <div class="card"><h3>معاينة</h3><div id="waPrev" class="wa-prev">—</div><small id="waPrevWho" class="note-s"></small></div>
      </div>
      <div class="card" style="margin-top:16px"><h3>المستلمون</h3>
        <div class="toolbar"><input id="waSearch" type="search" placeholder="بحث باسم المعيل أو اليتيم أو الرقم…"><span class="count" id="waCount"></span>
          <label class="chk"><input type="checkbox" id="waAll"> تحديد كل الظاهر</label></div>
        <div class="table-wrap"><table class="list"><thead><tr><th></th><th>المعيل</th><th>الصلة</th><th>الهاتف</th><th>الأيتام</th></tr></thead>
        <tbody id="waRows"><tr><td colspan="5" class="empty">جارِ التحميل…</td></tr></tbody></table></div></div>
      <div class="savebar" style="margin-top:16px"><p id="waMsg" class="msg"></p><div class="btns"><button class="btn lg ok" id="waSend" type="button" disabled>إرسال عبر واتساب</button></div></div>
      <div class="card" style="margin-top:16px"><h3>الدفعات السابقة</h3><div id="waBatches" class="table-wrap"></div></div>`;

    let rows;
    try { rows = await fetchAll('orphans', 'id, full_name, mobile, family_id, family:families(id, guardian, guardian_relation, mother_phone)'); }
    catch (e) { return ($('#waRows').innerHTML = `<tr><td colspan="5" class="msg err">${esc(e.message)}</td></tr>`); }

    // عائلة واحدة = مستلم واحد؛ الرقم الأكثر تكراراً بين أيتامها ثم هاتف الأم
    const fam = new Map();
    rows.forEach(o => {
      if (!o.family_id || !o.family) return;
      let f = fam.get(o.family_id);
      if (!f) fam.set(o.family_id, (f = { fid: o.family_id, guardian: o.family.guardian || '', relation: o.family.guardian_relation || '', phones: [], mother: o.family.mother_phone || '', orphans: [] }));
      f.orphans.push(o.full_name);
      if (validPhone(o.mobile)) f.phones.push(String(o.mobile).trim());
    });
    const list = [...fam.values()].map(f => {
      const c = {};
      f.phones.forEach(p => { const k = p.replace(/\D/g, ''); (c[k] ||= { p, n: 0 }).n++; });
      const best = Object.values(c).sort((a, b) => b.n - a.n)[0];
      f.phone = best ? best.p : (validPhone(f.mother) ? f.mother : '');
      f.valid = !!f.phone;
      return f;
    }).sort((a, b) => a.guardian.localeCompare(b.guardian, 'ar'));

    const sel = new Set();
    const firstName = n => String(n).trim().split(/\s+/)[0];
    const renderMsg = (f, text) => text.replace(/\{المعيل\}/g, f.guardian || 'ولي الأمر').replace(/\{الأيتام\}/g, f.orphans.map(firstName).join('، ')).replace(/\{صلة_القرابة\}/g, f.relation || '');
    const shown = () => {
      const q = $('#waSearch').value.trim().toLowerCase();
      return list.filter(f => !q || [f.guardian, f.phone, ...f.orphans].some(v => String(v).toLowerCase().includes(q)));
    };
    const refresh = () => {
      const chosen = list.filter(f => sel.has(f.fid));
      $('#waCount').textContent = `${shown().length} عائلة — المحدد ${chosen.length}`;
      $('#waSend').disabled = !chosen.length || !$('#waText').value.trim();
      $('#waSend').textContent = chosen.length ? `إرسال إلى ${chosen.length} معيل` : 'إرسال عبر واتساب';
      const f = chosen[0] || list[0];
      $('#waPrev').textContent = f && $('#waText').value.trim() ? renderMsg(f, $('#waText').value) : '—';
      $('#waPrevWho').textContent = f ? `مثال: ${f.guardian || 'ولي الأمر'}` : '';
    };
    const draw = () => {
      const l = shown();
      $('#waRows').innerHTML = l.length ? l.map(f => `<tr>
        <td><input type="checkbox" data-f="${f.fid}" ${sel.has(f.fid) ? 'checked' : ''} ${f.valid ? '' : 'disabled'}></td>
        <td><b>${esc(f.guardian || '—')}</b></td><td>${esc(f.relation)}</td>
        <td dir="ltr" style="text-align:end">${f.valid ? esc(f.phone) : '<span class="tag off">لا يوجد رقم صالح</span>'}</td>
        <td>${esc(f.orphans.map(firstName).join('، '))}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">لا نتائج.</td></tr>';
      refresh();
    };
    $('#waText').value = WA_DEFAULT;
    $('#waText').oninput = refresh;
    $('#waSearch').oninput = draw;
    $('#waAll').onchange = e => { shown().filter(f => f.valid).forEach(f => (e.target.checked ? sel.add(f.fid) : sel.delete(f.fid))); draw(); };
    $('#waRows').onchange = e => { const id = e.target.dataset?.f; if (id) { e.target.checked ? sel.add(id) : sel.delete(id); refresh(); } };
    view.onclick = e => {
      const ins = e.target.closest('[data-ins]');
      if (ins) { const t = $('#waText'); const s = t.selectionStart ?? t.value.length; t.value = t.value.slice(0, s) + ins.dataset.ins + t.value.slice(t.selectionEnd ?? s); t.focus(); t.selectionStart = t.selectionEnd = s + ins.dataset.ins.length; refresh(); }
      const st = e.target.closest('[data-status]');
      if (st) showBatchStatus(st.dataset.status, st);
    };

    const loadBatches = async () => {
      const { data, error } = await sb.from('wa_batches').select('id, created_at, message, total, recipients').order('created_at', { ascending: false }).limit(20);
      $('#waBatches').innerHTML = error ? `<p class="msg err">${esc(error.message)} — تأكد من تشغيل migration_v7.sql</p>` : (data.length ? `<table class="list"><thead><tr><th>التاريخ</th><th>العدد</th><th>الرسالة</th><th></th></tr></thead><tbody>${data.map(b => `<tr>
        <td>${new Date(b.created_at).toLocaleString('en-GB')}</td><td>${b.total}</td><td>${esc(String(b.message).slice(0, 80))}…</td>
        <td class="act"><button class="btn link" data-status="${esc(b.id)}">الحالة</button></td></tr>
        <tr class="status-row" id="st_${esc(b.id)}" hidden><td colspan="4"></td></tr>`).join('')}</tbody></table>` : '<p class="empty">لم تُرسل أي دفعة بعد.</p>');
      window.__waBatches = Object.fromEntries((data || []).map(b => [b.id, b]));
    };
    await loadBatches();
    draw();

    $('#waSend').onclick = async () => {
      const chosen = list.filter(f => sel.has(f.fid) && f.valid);
      const text = $('#waText').value.trim();
      if (!chosen.length || !text) return;
      if (!confirm(`سيتم إرسال هذه الرسالة إلى ${chosen.length} معيل عبر واتساب.\n\nالمعاينة:\n${renderMsg(chosen[0], text).slice(0, 300)}\n\nهل أنت متأكد؟`)) return;
      const btn = $('#waSend'), m = $('#waMsg');
      btn.disabled = true; m.className = 'msg'; m.textContent = 'جارِ التسليم لمنصة SendWhats…';
      const batchId = 'orphans-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
      try {
        let queued = 0; const rejected = [];
        for (let i = 0; i < chosen.length; i += 500) {
          const part = chosen.slice(i, i + 500);
          const res = await callFn('send-whatsapp', { action: 'send', batchId, messages: part.map(f => ({ externalId: f.fid, phone: f.phone, text: renderMsg(f, text) })) });
          queued += res.queued || 0; rejected.push(...(res.rejected || []));
        }
        await sb.from('wa_batches').insert({ id: batchId, message: text, total: queued, recipients: chosen.map(f => ({ fid: f.fid, name: f.guardian, phone: f.phone })) });
        m.className = 'msg ok';
        m.textContent = `أُضيفت ${queued} رسالة إلى طابور الإرسال` + (rejected.length ? ` — رُفض ${rejected.length} (رقم غير صالح)` : '') + '. تُرسل تدريجياً.';
        sel.clear(); draw(); await loadBatches();
      } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
      btn.disabled = false; refresh();
    };
  }

  async function showBatchStatus(batchId, btn) {
    const row = $(`#st_${CSS.escape(batchId)}`);
    const cell = row.firstElementChild;
    row.hidden = false; cell.textContent = 'جارِ التحميل…';
    btn.disabled = true;
    try {
      const s = await callFn('send-whatsapp', { action: 'status', batchId });
      const names = Object.fromEntries(((window.__waBatches[batchId] || {}).recipients || []).map(r => [r.fid, r]));
      const bad = (s.messages || []).filter(x => x.status === 'failed');
      cell.innerHTML = `<b>الحالة:</b> ${esc(s.status)} — الإجمالي ${s.total} • أُرسلت ${s.sent} • وصلت ${s.delivered} • فشلت ${s.failed}` +
        (s.lastError ? `<br><span class="msg err">${esc(s.lastError)}</span>` : '') +
        (bad.length ? `<ul class="by-user" style="margin-top:8px">${bad.map(x => `<li><span>${esc((names[x.externalId] || {}).name || x.externalId)} — ${esc((names[x.externalId] || {}).phone || '')}</span><b>${esc(x.error || 'فشل')}</b></li>`).join('')}</ul>` : '');
    } catch (e) { cell.innerHTML = `<span class="msg err">${esc(e.message)}</span>`; }
    btn.disabled = false;
  }

  /* ============================== فحص البيانات: شاشة الأخطاء ============================== */
  const normAr = t => String(t || '').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^ء-يa-zA-Z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const wordsOf = t => normAr(t).split(' ').filter(Boolean);
  const subsetOf = (a, b) => { const x = wordsOf(a), y = wordsOf(b); if (!x.length || !y.length) return false; const [s, l] = x.length <= y.length ? [x, y] : [y, x]; return s.every(w => l.includes(w)); };

  // رقم التحقق: أول 8 أرقام × (1,2,1,2,…) وناتج ≥10 يُطرح منه 9، ثم 10 − (المجموع % 10) (والعشرة تصير 0)
  const idCheckDigit = first8 => {
    const d = String(first8).padStart(8, '0').slice(-8).split('').map(Number);
    let sum = 0;
    d.forEach((x, i) => { let p = x * (i % 2 ? 2 : 1); if (p > 9) p -= 9; sum += p; });
    return (10 - (sum % 10)) % 10;
  };
  const validId9 = t => /^\d{9}$/.test(t) && idCheckDigit(t.slice(0, 8)) === Number(t[8]);
  const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  // يرجع null إن كان الرقم صحيحاً، وإلا {msg, suggest} مع الرقم الصحيح المقترح إن أمكن
  function checkId(raw) {
    const code = String(raw || '').trim();
    if (!code) return { msg: 'رقم الهوية فارغ', suggest: null };
    const digits = code.replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/\D/g, '');
    const dirty = /[^0-9]/.test(code);
    if (!digits) return { msg: `ليس رقماً: «${code}»`, suggest: null };
    if (digits.length === 9) {
      if (validId9(digits)) return dirty ? { msg: `يحوي رموزاً غير رقمية: «${code}»`, suggest: digits } : null;
      const sug = digits.slice(0, 8) + idCheckDigit(digits.slice(0, 8));
      return { msg: `رقم التحقق (الرقم التاسع) غير صحيح في «${code}»`, suggest: sug };
    }
    if (digits.length === 8) return { msg: `ثمانية أرقام فقط: «${code}» — ينقصه رقم التحقق`, suggest: digits + idCheckDigit(digits) };
    if (digits.length === 10) {
      const c = [...new Set([...digits].map((_, i) => digits.slice(0, i) + digits.slice(i + 1)).filter(validId9))];
      return { msg: `عشرة أرقام: «${code}»` + (c.length > 1 ? ` — بدائل ممكنة: ${c.join('، ')}` : ''), suggest: c.length === 1 ? c[0] : null };
    }
    return { msg: `عدد خاناته ${digits.length} والمطلوب 9 أرقام: «${code}»`, suggest: null };
  }

  function checkRecords(list) {
    const out = [];
    const nameBirth = {};
    list.forEach(o => { if (o.full_name && o.birth_date) (nameBirth[normAr(o.full_name) + '|' + o.birth_date] ||= []).push(o); });
    const today = new Date();
    for (const o of list) {
      const f = o.family || {};
      const add = (sev, type, detail, suggest) => out.push({ sev, type, detail, suggest, o });
      const code = String(o.orphan_code || '').trim();

      // رقم الهوية
      const idc = checkId(code);
      if (idc) add('err', 'رقم الهوية', idc.msg, idc.suggest && idc.suggest !== code ? idc.suggest : null);

      // الاسم
      const nw = wordsOf(o.full_name);
      if (!o.full_name) add('err', 'الاسم', 'الاسم فارغ');
      else {
        if (nw.length < 3) add('warn', 'الاسم', `الاسم أقل من ثلاثي: «${o.full_name}»`);
        if (!/[ء-ي]/.test(o.full_name)) add('warn', 'الاسم', `الاسم بلا حروف عربية: «${o.full_name}»`);
        if (f.mother_name && nw.length >= 3 && subsetOf(o.full_name, f.mother_name) && !subsetOf(o.full_name, f.father_name || 'x y z')) add('err', 'الاسم', 'اسم اليتيم يطابق اسم الأم (غالباً خطأ تعبئة)');
        const dup = nameBirth[normAr(o.full_name) + '|' + o.birth_date];
        if (dup && dup.length > 1) add('err', 'تكرار', `نفس الاسم وتاريخ الميلاد مسجّلان ${dup.length} مرات`);
      }

      // تاريخ الميلاد والعمر
      if (!o.birth_date) add('warn', 'تاريخ الميلاد', 'تاريخ الميلاد ناقص');
      else {
        const b = new Date(o.birth_date);
        if (b > today) add('err', 'تاريخ الميلاد', 'تاريخ الميلاد في المستقبل');
        else if (o.age !== null && o.age !== undefined) {
          let a = today.getFullYear() - b.getFullYear();
          if (today < new Date(today.getFullYear(), b.getMonth(), b.getDate())) a--;
          if (Math.abs(a - o.age) > 1) add('warn', 'العمر', `العمر المسجّل ${o.age} لا يطابق تاريخ الميلاد (يعطي ${a})`);
        }
      }

      // الهاتف
      const digits = String(o.mobile || '').replace(/\D/g, '');
      if (!digits) add('warn', 'الهاتف', 'رقم الهاتف فارغ');
      else if (digits.length < 10 || digits.length > 13) add('warn', 'الهاتف', `رقم هاتف غير مكتمل: «${o.mobile}»`);

      if (!o.photo_path) add('warn', 'الصورة', 'لا توجد صورة');

      // العائلة
      if (!o.family_id) add('err', 'العائلة', 'اليتيم غير مرتبط بعائلة');
      else {
        if (!f.father_name) add('warn', 'الأب', 'اسم الأب فارغ');
        else if (wordsOf(f.father_name).length < 3) add('warn', 'الأب', `اسم الأب أقل من ثلاثي: «${f.father_name}»`);
        if (!f.mother_name) add('warn', 'الأم', 'اسم الأم فارغ');
        else if (wordsOf(f.mother_name).length < 3) add('warn', 'الأم', `اسم الأم أقل من ثلاثي: «${f.mother_name}»`);
        if (!f.guardian) add('warn', 'المعيل', 'اسم المعيل فارغ');
        else if (wordsOf(f.guardian).length < 3) add('warn', 'المعيل', `اسم المعيل أقل من ثلاثي: «${f.guardian}»`);
        if (f.guardian && !f.guardian_relation) add('warn', 'المعيل', 'صلة قرابة المعيل غير محددة');
        if (!f.housing_type) add('warn', 'السكن', 'نوع السكن غير محدد');
        (f.siblings || []).forEach(s => { if (s.name && !s.relation) add('warn', 'الإخوة', `أخ بلا صلة قرابة: «${s.name}»`); });
      }
    }
    return out;
  }

  async function issuesView() {
    view.innerHTML = `<div class="page-head"><div><h2>فحص البيانات</h2><p>أخطاء وملاحظات في السجلات: أرقام هوية خاطئة، أسماء ناقصة، تكرار، عائلات غير مكتملة… اضغط على أي سطر لفتح السجل وتصحيحه.</p></div>
      <div class="cta" style="margin:0"><button class="btn ghost" id="isCsv" type="button">تصدير CSV</button></div></div>
      <div id="isChips" class="chips-row" style="margin-bottom:12px"></div>
      <div class="toolbar"><select id="isSev"><option value="">كل المستويات</option><option value="err">أخطاء فقط</option><option value="warn">ملاحظات فقط</option></select>
        <input id="isSearch" type="search" placeholder="بحث بالاسم أو رقم الهوية أو نص المشكلة…"><span class="count" id="isCount"></span></div>
      <div class="card" style="padding:0"><div class="table-wrap"><table class="list"><thead><tr><th>المستوى</th><th>النوع</th><th>اليتيم</th><th>رقم الهوية</th><th>المشكلة</th></tr></thead>
      <tbody id="isRows"><tr><td colspan="5" class="empty">جارِ الفحص…</td></tr></tbody></table></div></div>`;

    let list;
    try { list = await fetchAll('orphans', 'id, orphan_code, full_name, gender, age, birth_date, mobile, photo_path, family_id, family:families(father_name, mother_name, guardian, guardian_relation, housing_type, siblings)'); }
    catch (e) { return ($('#isRows').innerHTML = `<tr><td colspan="5" class="msg err">${esc(e.message)}</td></tr>`); }
    const all = checkRecords(list).sort((a, b) => (a.sev === b.sev ? 0 : a.sev === 'err' ? -1 : 1) || String(a.o.full_name).localeCompare(String(b.o.full_name), 'ar'));
    let type = '';
    const types = [...new Set(all.map(x => x.type))];
    const shown = () => {
      const sev = $('#isSev').value, q = $('#isSearch').value.trim().toLowerCase();
      return all.filter(x => (!type || x.type === type) && (!sev || x.sev === sev) && (!q || [x.o.full_name, x.o.orphan_code, x.detail, x.type].some(v => String(v ?? '').toLowerCase().includes(q))));
    };
    const draw = () => {
      const l = shown();
      const errN = all.filter(x => x.sev === 'err').length;
      $('#isChips').innerHTML = `<span class="chip ${type ? '' : 'on'}" data-t="">الكل ${all.length}</span>` + types.map(t => `<span class="chip ${type === t ? 'on' : ''}" data-t="${esc(t)}">${esc(t)} ${all.filter(x => x.type === t).length}</span>`).join('') + `<small style="margin-inline-start:auto">${errN} خطأ • ${all.length - errN} ملاحظة • ${list.length} سجل مفحوص</small>`;
      $('#isCount').textContent = `${l.length} مشكلة`;
      $('#isRows').innerHTML = l.length ? l.slice(0, 1500).map(x => `<tr class="clk" data-open="${x.o.id}">
        <td><span class="tag ${x.sev === 'err' ? 'off' : 'warn'}">${x.sev === 'err' ? 'خطأ' : 'ملاحظة'}</span></td><td>${esc(x.type)}</td>
        <td><b>${esc(x.o.full_name || '—')}</b></td><td dir="ltr" style="text-align:end">${esc(x.o.orphan_code || '—')}</td><td>${esc(x.detail)}${x.suggest ? `<div class="sugg">المقترح: <b dir="ltr">${esc(x.suggest)}</b> <button type="button" class="btn link" data-apply="${x.o.id}" data-sug="${esc(x.suggest)}" data-old="${esc(x.o.orphan_code || '')}">اعتماد</button></div>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="5" class="empty">🎉 لا توجد مشاكل بهذه المرشحات.</td></tr>';
    };
    draw();
    $('#isSev').onchange = draw;
    $('#isSearch').oninput = draw;
    const applyId = async btn => {
      const id = btn.dataset.apply, sug = btn.dataset.sug, old = btn.dataset.old;
      if (!confirm(`تغيير رقم الهوية من «${old || 'فارغ'}» إلى «${sug}»؟`)) return;
      btn.disabled = true;
      const { data: dup } = await sb.from('orphans').select('id, full_name').eq('orphan_code', sug).neq('id', id).limit(1);
      if (dup && dup.length) { btn.disabled = false; return toast(`الرقم ${sug} مسجّل لدى «${dup[0].full_name}». افتح السجلين وتأكد أنهما ليسا تكراراً`, 'err'); }
      const { error } = await sb.from('orphans').update({ orphan_code: sug }).eq('id', id);
      if (error) { btn.disabled = false; return toast('تعذّر الاعتماد: ' + error.message, 'err'); }
      toast('تم اعتماد الرقم الجديد', 'ok');
      issuesView();
    };
    view.onclick = e => {
      const ap = e.target.closest('[data-apply]');
      if (ap) { applyId(ap); return; }
      const c = e.target.closest('[data-t]');
      if (c) { type = c.dataset.t; draw(); return; }
      const r = e.target.closest('tr[data-open]');
      if (r) location.hash = '#/register?id=' + r.dataset.open;
    };
    $('#isCsv').onclick = () => {
      const csv = ['"المستوى","النوع","اليتيم","رقم الهوية","المشكلة","المقترح"'].concat(shown().map(x => [x.sev === 'err' ? 'خطأ' : 'ملاحظة', x.type, x.o.full_name, x.o.orphan_code, x.detail, x.suggest || ''].map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(','))).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `data-issues-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click(); URL.revokeObjectURL(a.href);
    };
  }

  /* ============================== المستخدمون ============================== */
  async function callUsers(body) {
    const { data, error } = await sb.functions.invoke('manage-users', { body });
    if (error) {
      let m = 'تعذّر الاتصال بدالة إدارة المستخدمين. تأكد من نشر الدالة manage-users (انظر README).';
      try { const j = await error.context.json(); if (j?.error) m = j.error; } catch { /* ignore */ }
      throw new Error(m);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  async function usersView() {
    view.innerHTML = `<div class="page-head"><div><h2>المستخدمون</h2><p>إنشاء حسابات المسجِّلين وإدارتها</p></div></div>
      <div class="card" style="margin-bottom:18px"><h3>إضافة حساب جديد</h3>
        <form id="addUser" class="add-user" novalidate>
          <label>الاسم<input name="full_name" required></label>
          <label>اسم المستخدم<input name="username" dir="ltr" required autocomplete="off" placeholder="مثال: ahmed.ali"></label>
          <label>البريد الإلكتروني<input name="email" type="email" dir="ltr" required autocomplete="off"></label>
          <label>كلمة المرور (8 أحرف فأكثر)<input name="password" type="text" dir="ltr" required minlength="8" autocomplete="off"></label>
          <label>الصلاحية<select name="role"><option value="registrar">مسجِّل</option><option value="admin">مشرف</option></select></label>
          <button class="btn" type="submit">إنشاء الحساب</button>
        </form><p id="addMsg" class="msg" style="margin-top:8px"></p></div>
      <div class="card" style="padding:0"><div class="table-wrap"><table class="list"><thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>البريد</th><th>الصلاحية</th><th>الحالة</th><th>آخر دخول</th><th></th></tr></thead>
        <tbody id="urows"><tr><td colspan="7" class="empty">جارِ التحميل…</td></tr></tbody></table></div></div>`;

    let users = [];
    const load = async () => {
      try {
        users = (await callUsers({ action: 'list' })).users;
        $('#urows').innerHTML = users.map(u => `<tr>
          <td><b>${esc(u.full_name)}</b></td><td dir="ltr" style="text-align:end">${esc(u.username)}</td><td dir="ltr" style="text-align:end">${esc(u.email)}</td>
          <td><span class="tag">${ROLE_AR[u.role]}</span></td>
          <td><span class="tag ${u.active ? 'ok' : 'off'}">${u.active ? 'مفعّل' : 'معطّل'}</span></td>
          <td>${u.last_sign_in_at ? fmtDate(u.last_sign_in_at) : '—'}</td>
          <td class="act">${u.id === me.id ? '<small>حسابك</small>' : `
            <button class="btn link" data-act="toggle" data-id="${u.id}">${u.active ? 'تعطيل' : 'تفعيل'}</button>
            <button class="btn link" data-act="uname" data-id="${u.id}">اسم المستخدم</button>
            <button class="btn link" data-act="pass" data-id="${u.id}">كلمة المرور</button>
            <button class="btn link red" data-act="del" data-id="${u.id}">حذف</button>`}</td></tr>`).join('');
      } catch (e) { $('#urows').innerHTML = `<tr><td colspan="7" class="msg err" style="padding:16px">${esc(e.message)}</td></tr>`; }
    };
    await load();

    $('#addUser').onsubmit = async e => {
      e.preventDefault();
      const f = e.target, m = $('#addMsg'), btn = f.querySelector('button');
      m.className = 'msg'; m.textContent = '';
      btn.disabled = true;
      try {
        await callUsers({ action: 'create', full_name: f.full_name.value, username: f.username.value, email: f.email.value, password: f.password.value, role: f.role.value });
        m.className = 'msg ok'; m.textContent = 'تم إنشاء الحساب. سلّم المسجِّل البريد وكلمة المرور.';
        f.reset();
        await load();
      } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
      btn.disabled = false;
    };

    $('#urows').onclick = async e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const u = users.find(x => x.id === b.dataset.id);
      try {
        if (b.dataset.act === 'toggle') await callUsers({ action: 'update', id: u.id, active: !u.active });
        if (b.dataset.act === 'uname') {
          const n = prompt('اسم المستخدم الجديد (حروف إنجليزية وأرقام و . _ -):', u.username || '');
          if (!n) return;
          await callUsers({ action: 'update', id: u.id, username: n });
          toast('تم تغيير اسم المستخدم', 'ok');
        }
        if (b.dataset.act === 'pass') {
          const p = prompt(`كلمة مرور جديدة لـ ${u.full_name} (8 أحرف على الأقل):`);
          if (!p) return;
          await callUsers({ action: 'update', id: u.id, password: p });
          toast('تم تغيير كلمة المرور', 'ok');
        }
        if (b.dataset.act === 'del') {
          if (!confirm(`حذف حساب "${u.full_name}"؟ السجلات التي أدخلها تبقى محفوظة.`)) return;
          await callUsers({ action: 'delete', id: u.id });
          toast('تم حذف الحساب', 'ok');
        }
        await load();
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  /* ============================== معاينة محلية للتصميم فقط ============================== */
  if (['localhost', '127.0.0.1'].includes(location.hostname) && location.hash === '#/_preview') {
    me = { id: 'preview', full_name: 'معاينة', role: 'admin', email: 'preview@local' };
    $('#boot').hidden = true; $('#app').hidden = false;
    $('#meName').textContent = 'معاينة'; $('#meRole').textContent = 'مشرف';
    location.hash = '#/register';
    route();
    return;
  }

  boot();
})();
