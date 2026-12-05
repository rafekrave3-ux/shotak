// Shotak — single-page app (Arabic RTL, v1 Arabic only).
// Hash routes: #/ (landing or dashboard), #/dashboard, #/gallery/:id,
// #/settings, #/g/:code (public client page).
(function () {
  'use strict';

  const view = document.getElementById('view');
  const nav = document.getElementById('topnav');
  const toastEl = document.getElementById('toast');
  const TOKEN_KEY = 'shotak_token';

  // Upload batch: the picker accepts up to 200 photos per selection;
  // they go up in sequential chunks of 20 (the server cap per request),
  // one automatic retry per failed chunk.
  const MAX_SELECT_FILES = 200;
  const UPLOAD_CHUNK_SIZE = 20;

  let me = null; // {id, name, email, logo_url}

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function setToken(t) { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }

  async function api(path, opts) {
    const headers = { 'Content-Type': 'application/json' };
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(path, { ...(opts || {}), headers: { ...headers, ...((opts || {}).headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('خطأ ' + res.status));
    return data;
  }

  async function apiForm(path, formData, method) {
    const headers = {};
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(path, { method: method || 'POST', headers, body: formData });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('خطأ ' + res.status));
    return data;
  }

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2500);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtDate(iso) {
    try {
      return new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
    } catch { return String(iso || ''); }
  }

  function relTime(iso) {
    const diff = Date.now() - new Date(iso).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'الآن';
    if (m < 60) return 'منذ ' + m + ' دقيقة';
    const h = Math.floor(m / 60);
    if (h < 24) return 'منذ ' + h + ' ساعة';
    const days = Math.floor(h / 24);
    if (days === 1) return 'أمس';
    if (days < 7) return 'منذ ' + days + ' أيام';
    return fmtDate(iso);
  }

  // Anonymous client identity: one random ref per browser, kept in
  // localStorage — it links a client's favorites + opinion across visits.
  function getClientRef() {
    let ref = '';
    try { ref = localStorage.getItem('shotak_client_ref') || ''; } catch {}
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(ref)) {
      const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
      let out = 'c';
      try {
        const bytes = new Uint8Array(15);
        crypto.getRandomValues(bytes);
        for (const b of bytes) out += ALPH[b % ALPH.length];
      } catch {
        for (let i = 0; i < 15; i++) out += ALPH[Math.floor(Math.random() * ALPH.length)];
      }
      ref = out;
      try { localStorage.setItem('shotak_client_ref', ref); } catch {}
    }
    return ref;
  }

  function fmtSize(bytes) {
    const n = Number(bytes || 0);
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' م.ب';
    if (n >= 1024) return Math.round(n / 1024) + ' ك.ب';
    return n + ' بايت';
  }

  function copyText(text, msg) {
    const done = () => toast(msg || 'تم النسخ');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch { /* ignore */ }
    document.body.removeChild(ta);
  }

  function renderNav() {
    if (me) {
      nav.innerHTML =
        '<a href="#/dashboard">معارضي</a>' +
        '<a href="#/settings">الإعدادات</a>' +
        '<button id="nav-logout" type="button">تسجيل الخروج</button>';
      document.getElementById('nav-logout').onclick = () => {
        setToken(''); me = null; location.hash = '#/'; route();
      };
    } else {
      nav.innerHTML = '<a href="#/" class="nav-cta">دخول / تسجيل</a>';
    }
  }

  async function loadMe() {
    if (!getToken()) { me = null; return; }
    try {
      const d = await api('/api/me');
      me = d.photographer;
    } catch { setToken(''); me = null; }
  }

  // ---- social sign-in buttons (Google / Facebook) ----
  // Rendered only for providers the server reports as configured
  // (GET /api/auth/providers). The email forms always work, even if
  // that fetch fails — the buttons simply stay hidden.
  const GOOGLE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.2-2.1 3.7-5.1 3.7-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5.1L1.3 17.2C3.3 21.2 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3L1.3 6.8C.5 8.4 0 10.1 0 12s.5 3.6 1.3 5.2l3.9-2.9z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.8 1.3 6.8l3.9 2.9c.9-2.9 3.6-5 6.8-5z"/></svg>';
  const FACEBOOK_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#fff" d="M13.5 21v-7h2.4l.4-2.9h-2.8V9.2c0-.8.3-1.4 1.5-1.4h1.4V5.2c-.3 0-1.1-.1-2.1-.1-2.1 0-3.6 1.3-3.6 3.7v2.3H8.3V14h2.4v7h2.8z"/></svg>';

  function socialButtonsHtml(p) {
    const btns = [];
    if (p.google) btns.push('<a class="btn-social google" href="/api/auth/google">' + GOOGLE_SVG + '<span>دخول بجوجل</span></a>');
    if (p.facebook) btns.push('<a class="btn-social facebook" href="/api/auth/facebook">' + FACEBOOK_SVG + '<span>دخول بفيسبوك</span></a>');
    if (!btns.length) return '';
    return '<div class="social-divider"><span>أو</span></div><div class="social-btns">' + btns.join('') + '</div>';
  }

  async function loadSocialButtons() {
    let providers = null;
    try { providers = await api('/api/auth/providers'); } catch { return; }
    const html = socialButtonsHtml(providers || {});
    if (!html) return;
    for (const id of ['social-signup', 'social-signin']) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = html;
    }
  }

  // ---- landing ----
  function renderLanding() {
    view.innerHTML =
      '<section class="hero">' +
        '<h1>ابعت صورك <em>بطيّارة</em></h1>' +
        '<p>جلسة التصوير توصل لعميلك بلينك وباسورد، بسرعة وبدون وجع دماغ.</p>' +
        '<div class="hero-plane"><svg width="56" height="42" viewBox="0 0 54 40" aria-hidden="true"><polygon points="2,16 52,2 34,38 26,24" fill="#fff"/><polygon points="2,16 52,2 26,24" fill="#fde047"/></svg></div>' +
        '<div class="hero-cards">' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7dd3fc"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk1)"/><circle cx="118" cy="26" r="12" fill="#fde68a"/><polygon points="0,120 45,55 90,120" fill="#3f5a46"/><polygon points="60,120 105,70 150,120" fill="#2c4634"/></svg><span>جلسة فرح</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#99f6e4"/><stop offset="1" stop-color="#0d9488"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk2)"/><circle cx="118" cy="26" r="12" fill="#fde68a"/><polygon points="0,120 45,55 90,120" fill="#3f5a46"/><polygon points="60,120 105,70 150,120" fill="#2c4634"/></svg><span>خطوبة</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdba74"/><stop offset="1" stop-color="#f97316"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk3)"/><circle cx="118" cy="26" r="12" fill="#fde68a"/><polygon points="0,120 45,55 90,120" fill="#3f5a46"/><polygon points="60,120 105,70 150,120" fill="#2c4634"/></svg><span>بورتريه</span></div>' +
        '</div>' +
        '<button class="btn hero-cta" type="button" onclick="document.getElementById(\'auth\').scrollIntoView({behavior:\'smooth\'})">يلا نبدأ</button>' +
      '</section>' +
      '<section class="features">' +
        '<div class="feature"><div class="ic">📸</div><h3>جودة كاملة</h3><p>الصور الأصلية بتتحفظ زي ما هي، من غير أي ضغط يقلل جودتها.</p></div>' +
        '<div class="feature"><div class="ic">🔐</div><h3>لينك وباسوورد</h3><p>كل معرض ليه لينك خاص وباسوورد — العميل بس اللي يقدر يشوف صوره.</p></div>' +
        '<div class="feature"><div class="ic">🎨</div><h3>شعارك على الصفحة</h3><p>صفحة التحميل بتظهر بشعارك واسمك — العميل يحس إن ده شغلك.</p></div>' +
        '<div class="feature"><div class="ic">⏳</div><h3>مدة تناسبك</h3><p>اختار المعرض يفضل ٧ أيام أو ٣٠ أو ٩٠ يوم — على حسب اتفاقك مع العميل.</p></div>' +
      '</section>' +
      '<section class="auth-grid" id="auth">' +
        '<div class="card"><h2>حساب جديد</h2><p class="sub">اعمل حسابك كمصور في أقل من دقيقة.</p>' +
          '<form id="f-signup">' +
            '<label>الاسم<input type="text" name="name" required maxlength="100" placeholder="اسمك أو اسم الاستوديو"></label>' +
            '<label>الإيميل<input type="email" name="email" required placeholder="you@example.com"></label>' +
            '<label>كلمة السر<input type="password" name="password" required minlength="8" placeholder="٨ أحرف على الأقل"></label>' +
            '<p class="err" id="e-signup"></p>' +
            '<button class="btn accent" type="submit">إنشاء الحساب</button>' +
          '</form><div class="social-slot" id="social-signup"></div></div>' +
        '<div class="card"><h2>تسجيل الدخول</h2><p class="sub">عندك حساب؟ ادخل على معارضك.</p>' +
          '<form id="f-signin">' +
            '<label>الإيميل<input type="email" name="email" required placeholder="you@example.com"></label>' +
            '<label>كلمة السر<input type="password" name="password" required placeholder="كلمة السر"></label>' +
            '<p class="err" id="e-signin"></p>' +
            '<button class="btn" type="submit">دخول</button>' +
          '</form><div class="social-slot" id="social-signin"></div></div>' +
      '</section>';

    document.getElementById('f-signup').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-signup');
      errEl.textContent = '';
      try {
        const d = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }) });
        setToken(d.token); me = d.photographer;
        location.hash = '#/dashboard'; route();
      } catch (err) { errEl.textContent = err.message; }
    };
    document.getElementById('f-signin').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-signin');
      errEl.textContent = '';
      try {
        const d = await api('/api/auth/signin', { method: 'POST', body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) });
        setToken(d.token); me = d.photographer;
        location.hash = '#/dashboard'; route();
      } catch (err) { errEl.textContent = err.message; }
    };
    loadSocialButtons();
  }

  // ---- dashboard ----
  async function renderDashboard() {
    view.innerHTML = '<div class="page-head"><div><h1>معارضي</h1><p>كل جلسة تصوير ليها معرض خاص بلينك وباسوورد.</p></div></div><div id="dash-body"><p class="hint">جارٍ التحميل…</p></div>';
    const body = document.getElementById('dash-body');
    let data;
    try {
      data = await api('/api/galleries');
    } catch (err) {
      body.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      return;
    }
    const cards = data.galleries.map((g) => {
      const expired = Date.now() > new Date(g.expires_at).getTime();
      return '<article class="gcard">' +
        '<h3>' + esc(g.title) + '</h3>' +
        '<p class="meta">' + g.file_count + ' صورة · ينتهي ' + fmtDate(g.expires_at) + ' ' +
          (expired ? '<span class="badge expired">منتهي</span>' : '<span class="badge">نشط</span>') + '</p>' +
        '<div class="actions">' +
          '<button class="btn sm" data-copy-link="' + esc(g.link) + '">نسخ اللينك</button>' +
          '<a class="btn sm ghost" href="#/gallery/' + g.id + '">فتح المعرض</a>' +
          '<button class="btn sm danger" data-del="' + g.id + '">حذف</button>' +
        '</div></article>';
    }).join('');
    body.innerHTML =
      '<div class="card" style="margin-bottom:20px"><h2>معرض جديد</h2><p class="sub">اعمل معرض لجلسة تصوير جديدة وشارك لينكه مع العميل.</p>' +
        '<form id="f-new"><div class="form-row">' +
          '<div><label>عنوان المعرض<input type="text" name="title" required maxlength="100" placeholder="مثال: فرح أحمد وسارة"></label></div>' +
          '<div><label>باسوورد العميل<input type="text" name="password" required minlength="4" maxlength="32" placeholder="٤ أحرف على الأقل"></label></div>' +
          '<div><label>المدة<select name="expiresInDays"><option value="7">٧ أيام</option><option value="30" selected>٣٠ يوم</option><option value="90">٩٠ يوم</option></select></label></div>' +
          '<div style="flex:0 0 auto"><button class="btn accent" type="submit">إنشاء المعرض</button></div>' +
        '</div><p class="err" id="e-new"></p></form></div>' +
      (data.galleries.length ? '<div class="grid">' + cards + '</div>' : '<div class="empty">لسه مفيش معارض — اعمل أول معرض لجلسة تصوير من فوق 👆</div>') +
      '<div id="activity-wrap" style="margin-top:28px"><p class="hint">جارٍ التحميل…</p></div>';

    document.getElementById('f-new').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-new');
      errEl.textContent = '';
      try {
        const d = await api('/api/galleries', { method: 'POST', body: JSON.stringify({ title: fd.get('title'), password: fd.get('password'), expiresInDays: Number(fd.get('expiresInDays')) }) });
        toast('تم إنشاء المعرض — انسخ لينكه وابعته للعميل');
        copyText(d.link, 'تم إنشاء المعرض — اللينك اتنسخ');
        renderDashboard();
      } catch (err) { errEl.textContent = err.message; }
    };
    body.querySelectorAll('[data-copy-link]').forEach((b) => {
      b.onclick = () => copyText(b.getAttribute('data-copy-link'), 'اللينك اتنسخ — ابعته للعميل');
    });
    body.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('تحذف المعرض ده نهائياً بكل صوره؟')) return;
        try {
          await api('/api/galleries/' + b.getAttribute('data-del'), { method: 'DELETE' });
          toast('تم حذف المعرض');
          renderDashboard();
        } catch (err) { toast(err.message); }
      };
    });
    loadActivity();
  }

  // ---- activity (in-app notifications: opens / downloads / zips) ----
  async function loadActivity() {
    const wrap = document.getElementById('activity-wrap');
    if (!wrap) return;
    let data = { events: [] };
    try { data = await api('/api/me/activity'); } catch { wrap.innerHTML = ''; return; }
    const events = data.events || [];
    if (!events.length) {
      wrap.innerHTML = '<div class="card activity"><h2>آخر النشاطات</h2><p class="sub">لا يوجد نشاط بعد — أول ما عميل يفتح معرض أو يحمّل صورة هتشوفه هنا.</p></div>';
      return;
    }
    const today = new Date().toDateString();
    const todayCount = events.filter((e) => new Date(e.created_at).toDateString() === today).length;
    const icons = { open: '👁️', download: '⬇️', zip: '📦' };
    const verbs = {
      open: (e) => 'فتح معرض «' + e.gallery_title + '»',
      download: (e) => 'حمّل صورة' + (e.filename ? ' «' + e.filename + '»' : '') + ' من معرض «' + e.gallery_title + '»',
      zip: (e) => 'حمّل كل صور معرض «' + e.gallery_title + '» (ZIP)',
    };
    wrap.innerHTML = '<div class="card activity"><h2>آخر النشاطات <span class="badge act-chip">اليوم (' + todayCount + ')</span></h2>' +
      events.map((e) =>
        '<div class="act-row"><span class="ic">' + (icons[e.type] || '•') + '</span>' +
        '<span class="tx">' + esc((verbs[e.type] || (() => ''))(e)) + '</span>' +
        '<span class="tm">' + esc(relTime(e.created_at)) + '</span></div>'
      ).join('') + '</div>';
  }

  // ---- gallery detail ----
  async function renderGalleryDetail(id) {
    view.innerHTML = '<p class="hint">جارٍ التحميل…</p>';
    let g;
    try {
      g = await api('/api/galleries/' + id);
    } catch (err) {
      view.innerHTML = '<p class="err">' + esc(err.message) + '</p><p><a class="back-link" href="#/dashboard">← رجوع للمعارض</a></p>';
      return;
    }
    const expired = Date.now() > new Date(g.expires_at).getTime();
    // Favorites + testimonials (best-effort — the page works without them).
    let favSum = { byFile: [], byClient: [] };
    let testis = { testimonials: [] };
    try { favSum = await api('/api/galleries/' + id + '/favorites'); } catch {}
    try { testis = await api('/api/galleries/' + id + '/testimonials'); } catch {}
    const favCounts = {};
    (favSum.byFile || []).forEach((x) => { favCounts[x.file_id] = x.count; });
    view.innerHTML =
      '<p><a class="back-link" href="#/dashboard">← رجوع للمعارض</a></p>' +
      '<div class="page-head"><div><h1>' + esc(g.title) + '</h1><p>' + g.files.length + ' صورة · ينتهي ' + fmtDate(g.expires_at) + (expired ? ' · <span class="badge expired">منتهي</span>' : '') + '</p></div>' +
      '<button class="btn sm" id="copy-link">نسخ لينك العميل</button></div>' +
      '<div class="card" style="margin-bottom:20px"><h2>رفع صور</h2><p class="sub">الصور بتتحفظ بجودتها الكاملة من غير ضغط. اختار لحد ٢٠٠ صورة في المرة (كل صورة لحد ٢٥ م.ب — بنرفعهم ٢٠ صورة في كل دفعة عشان مايعلقش).</p>' +
        '<label class="upload-drop' + (expired ? ' disabled' : '') + '" id="up-drop" for="up-files">' +
          '<span class="up-ic">📤</span>' +
          '<span class="up-title">اختار صور من جهازك</span>' +
          '<span class="up-hint">أو اسحب الصور هنا — لحد ٢٠٠ صورة في المرة</span>' +
          '<span class="up-picked" id="up-picked"></span>' +
        '</label>' +
        '<input type="file" id="up-files" class="up-input" accept="image/*" multiple' + (expired ? ' disabled' : '') + '>' +
        '<div class="upload-status" id="up-status"></div></div>' +
      '<div id="files-wrap">' + filesHtml(g, favCounts) + '</div>' +
      '<div id="fav-section">' + favoritesSectionHtml(favSum, g) + '</div>' +
      '<div id="testi-section">' + testimonialsSectionHtml(testis) + '</div>';

    document.getElementById('copy-link').onclick = () => copyText(g.link, 'اللينك اتنسخ — ابعته للعميل');
    const input = document.getElementById('up-files');
    const drop = document.getElementById('up-drop');
    const picked = document.getElementById('up-picked');
    if (drop && !input.disabled) {
      ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
      drop.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length) { input.files = dt.files; input.dispatchEvent(new Event('change')); }
      });
    }
    input.onchange = async () => {
      const selected = Array.from(input.files || []);
      if (!selected.length) return;
      // One selection holds at most 200 photos — anything beyond that is
      // trimmed with a clear message, never silently sent as one request.
      let files = selected;
      if (files.length > MAX_SELECT_FILES) {
        toast('اختارت ' + files.length + ' صورة — الحد الأقصى ' + MAX_SELECT_FILES + ' في المرة، هنرفع أول ' + MAX_SELECT_FILES + ' بس');
        files = files.slice(0, MAX_SELECT_FILES);
      }
      const status = document.getElementById('up-status');
      if (picked) picked.textContent = 'اخترت ' + files.length + ' من ' + MAX_SELECT_FILES;
      status.innerHTML =
        '<div class="up-progress"><div class="up-progress-bar" id="up-bar" style="width:0%"></div></div>' +
        '<div class="up-progress-text" id="up-progress-text">جارٍ رفع 0 / ' + files.length + '</div>';
      const bar = document.getElementById('up-bar');
      const progText = document.getElementById('up-progress-text');
      let done = 0, failed = 0;
      const failedNames = [];
      // Sequential chunks of 20 (the server cap per request): a giant
      // single request is what hangs, so each chunk is its own request
      // with one automatic retry before its photos count as failed.
      for (let i = 0; i < files.length; i += UPLOAD_CHUNK_SIZE) {
        const chunk = files.slice(i, i + UPLOAD_CHUNK_SIZE);
        const fd = new FormData();
        chunk.forEach((f) => fd.append('photos', f, f.name));
        let ok = false;
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
          try { await apiForm('/api/galleries/' + id + '/photos', fd); ok = true; }
          catch { /* one retry, then the chunk counts as failed */ }
        }
        if (ok) done += chunk.length;
        else { failed += chunk.length; chunk.forEach((f) => failedNames.push(f.name)); }
        const total = done + failed;
        if (bar) bar.style.width = Math.round((total / files.length) * 100) + '%';
        if (progText) progText.textContent = 'جارٍ رفع ' + total + ' / ' + files.length;
      }
      if (progText) progText.textContent = 'اترفع ' + done + ' من ' + files.length + (failed ? ' — وفشل ' + failed : '');
      if (failedNames.length) {
        status.innerHTML += '<div class="up-failed">' + failedNames.slice(0, 10).map((n) => '<div class="bad">✕ ' + esc(n) + '</div>').join('') +
          (failedNames.length > 10 ? '<div class="bad">…و ' + (failedNames.length - 10) + ' صورة تانية</div>' : '') + '</div>';
      }
      toast('اترفع ' + done + ' من ' + files.length + (failed ? ' — وفشل ' + failed : ''));
      input.value = '';
      if (picked) picked.textContent = '';
      try {
        const fresh = await api('/api/galleries/' + id);
        document.getElementById('files-wrap').innerHTML = filesHtml(fresh, favCounts);
        bindFileDeletes(fresh);
      } catch { /* keep current list */ }
    };
    bindFileDeletes(g);
    bindStoryActions(id, testis);
  }

  // ---- favorites + testimonials (owner view) ----
  function favoritesSectionHtml(favSum, g) {
    const byClient = favSum.byClient || [];
    if (!byClient.length) return '<div class="card section-card"><h2>اختيارات العملاء</h2><p class="sub">لسه مفيش عميل اختار صور من المعرض ده — أول ما عميل يعلّم على صورة بالقلب هتشوفها هنا.</p></div>';
    const rows = byClient.map((c, i) => {
      const thumbs = c.file_ids.map((fid) => {
        const f = g.files.find((x) => x.id === fid);
        return f ? '<img class="fav-thumb" loading="lazy" src="/api/galleries/' + g.id + '/file/' + f.id + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '">' : '';
      }).join('');
      return '<div class="fav-client"><div class="fav-client-name">عميل ' + (i + 1) + ' — اختار ' + c.file_ids.length + ' صورة</div><div class="fav-thumbs">' + thumbs + '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>اختيارات العملاء ❤</h2><p class="sub">الصور اللي العملاء علّموا عليها كمفضلة في المعرض ده.</p>' + rows + '</div>';
  }

  function testimonialsSectionHtml(testis) {
    const list = testis.testimonials || [];
    if (!list.length) return '<div class="card section-card"><h2>آراء العملاء</h2><p class="sub">لسه مفيش آراء — أول ما عميل يكتب رأيه هيظهر هنا ككارت جاهز للستوري.</p></div>';
    const cards = list.map((t) => {
      const stars = '★'.repeat(t.rating || 0) + '☆'.repeat(5 - (t.rating || 0));
      return '<div class="story-wrap">' +
        '<div class="story-card">' +
          '<div class="story-top">' + (me?.logo_url ? '<img src="' + esc(me.logo_url) + '" alt="">' : '') + '<span>' + esc(me?.name || 'شوتك') + '</span></div>' +
          '<div class="story-text">“' + esc(t.text) + '”</div>' +
          (t.rating ? '<div class="story-stars">' + stars + '</div>' : '') +
          '<div class="story-name">— ' + esc(t.client_name || 'عميل') + '</div>' +
          '<div class="story-foot">شوتك ✈</div>' +
        '</div>' +
        '<div class="story-actions">' +
          '<button class="btn ghost sm" data-copy-t="' + t.id + '" type="button">نسخ النص</button>' +
          '<button class="btn sm" data-dl-t="' + t.id + '" type="button">تحميل كصورة</button>' +
          '<button class="btn danger sm" data-del-t="' + t.id + '" type="button">حذف</button>' +
        '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>آراء العملاء</h2><p class="sub">كروت جاهزة للستوري — حمّلها كصورة وانشرها عندك.</p><div class="story-grid">' + cards + '</div></div>';
  }

  function bindStoryActions(id, testis) {
    document.querySelectorAll('[data-copy-t]').forEach((b) => {
      b.onclick = () => {
        const t = (testis.testimonials || []).find((x) => x.id === Number(b.getAttribute('data-copy-t')));
        if (t) copyText(t.text, 'تم نسخ الرأي');
      };
    });
    document.querySelectorAll('[data-dl-t]').forEach((b) => {
      b.onclick = () => {
        const t = (testis.testimonials || []).find((x) => x.id === Number(b.getAttribute('data-dl-t')));
        if (t) downloadStoryCard(t);
      };
    });
    document.querySelectorAll('[data-del-t]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('تحذف الرأي ده؟')) return;
        try {
          await api('/api/galleries/' + id + '/testimonials/' + b.getAttribute('data-del-t'), { method: 'DELETE' });
          toast('تم حذف الرأي');
          renderGalleryDetail(id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  // Story card → 1080×1920 PNG, drawn on a plain canvas (no deps):
  // same violet→pink gradient, photographer logo + name, gold stars,
  // the client's words big in Cairo, and a "شوتك" footer.
  function loadImageAnon(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('logo load failed'));
      img.src = src;
    });
  }
  function wrapLines(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }
  async function downloadStoryCard(t) {
    const W = 1080, H = 1920;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#7c3aed'); grad.addColorStop(0.5, '#a855f7'); grad.addColorStop(1, '#ec4899');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath(); ctx.arc(920, 280, 240, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(140, 1680, 280, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Photographer logo in a white circle — skipped if it cannot load
    // cross-origin, because a tainted canvas cannot be downloaded.
    let nameY = 300;
    if (me?.logo_url) {
      try {
        const img = await loadImageAnon(me.logo_url);
        ctx.save();
        ctx.beginPath(); ctx.arc(W / 2, 260, 110, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = '#fff'; ctx.fillRect(W / 2 - 110, 150, 220, 220);
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, W / 2 - 110, 150, 220, 220);
        ctx.restore();
        nameY = 430;
      } catch { nameY = 300; }
    }
    ctx.fillStyle = '#fff';
    ctx.font = '900 54px Cairo, "Segoe UI", sans-serif';
    ctx.fillText(me?.name || 'شوتك', W / 2, nameY);
    if (t.rating) {
      ctx.fillStyle = '#fde047';
      ctx.font = '64px Cairo, "Segoe UI", sans-serif';
      ctx.fillText('★'.repeat(t.rating) + '☆'.repeat(5 - t.rating), W / 2, nameY + 100);
    }
    // The client's words — shrink the font until the text fits the band.
    let fontSize = 76;
    let lines = [];
    while (fontSize >= 40) {
      ctx.font = '700 ' + fontSize + 'px Cairo, "Segoe UI", sans-serif';
      lines = wrapLines(ctx, '“' + t.text + '”', W - 160);
      if (lines.length * fontSize * 1.5 <= 780) break;
      fontSize -= 6;
    }
    ctx.fillStyle = '#fff';
    const lineH = fontSize * 1.5;
    let y = 1080 - ((lines.length - 1) * lineH) / 2;
    for (const ln of lines) { ctx.fillText(ln, W / 2, y); y += lineH; }
    ctx.font = '700 48px Cairo, "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillText('— ' + (t.client_name || 'عميل'), W / 2, H - 300);
    ctx.font = '900 60px Cairo, "Segoe UI", sans-serif';
    ctx.fillStyle = '#fff';
    ctx.fillText('شوتك ✈', W / 2, H - 160);
    cv.toBlob((blob) => {
      if (!blob) { toast('تعذر إنشاء الصورة'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'shotak-story-' + t.id + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('تم تحميل كارت الستوري');
    }, 'image/png');
  }

  function filesHtml(g, favCounts) {
    if (!g.files.length) return '<div class="empty">لسه مفيش صور في المعرض ده — ارفع أول صور من فوق 👆</div>';
    return '<div class="files">' + g.files.map((f) => {
      const count = (favCounts || {})[f.id] || 0;
      return '<div class="file"><img loading="lazy" src="/api/galleries/' + g.id + '/file/' + f.id + '" alt="' + esc(f.filename) + '">' +
      '<div class="fname"><span class="n">' + esc(f.filename) + (count ? ' <span class="fav-count-badge">❤ ' + count + '</span>' : '') + '</span><span class="s">' + fmtSize(f.size_bytes) + '</span></div>' +
      '<div class="fbtns"><a class="btn ghost sm" href="/api/galleries/' + g.id + '/file/' + f.id + '" download="' + esc(f.filename) + '">تحميل</a>' +
      '<button class="btn danger sm" data-delfile="' + f.id + '" type="button">حذف</button></div></div>';
    }).join('') + '</div>';
  }

  function bindFileDeletes(g) {
    document.querySelectorAll('[data-delfile]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('تحذف الصورة دي من المعرض؟')) return;
        try {
          await api('/api/galleries/' + g.id + '/photos/' + b.getAttribute('data-delfile'), { method: 'DELETE' });
          toast('تم حذف الصورة');
          renderGalleryDetail(g.id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  // ---- settings ----
  function renderSettings() {
    view.innerHTML =
      '<div class="page-head"><div><h1>الإعدادات</h1><p>اسمك وشعارك — الشعار بيظهر على صفحة تحميل العميل.</p></div></div>' +
      '<div class="card" style="max-width:640px;margin-bottom:16px"><h2>الاسم</h2>' +
        '<form id="f-name"><label>الاسم<input type="text" name="name" required maxlength="100" value="' + esc(me?.name || '') + '"></label>' +
        '<p class="err" id="e-name"></p><button class="btn" type="submit">حفظ الاسم</button></form></div>' +
      '<div class="card" style="max-width:640px"><h2>الشعار</h2><p class="sub">شعارك بيظهر كبير فوق صفحة تحميل العميل. صورة JPG أو PNG أو WebP لحد ٢ م.ب.</p>' +
        (me?.logo_url ? '<div class="logo-preview"><img id="logo-now" src="' + esc(me.logo_url) + '" alt="الشعار الحالي"></div>' : '<p class="hint">لسه مفيش شعار — ارفع شعارك وهيظهر لعملائك.</p>') +
        '<label>اختار صورة الشعار<input type="file" id="logo-file" accept="image/jpeg,image/png,image/webp,image/gif"></label>' +
        '<div class="logo-preview" id="logo-preview" hidden><img id="logo-img" alt="معاينة الشعار"></div>' +
        '<p class="err" id="e-logo"></p>' +
        '<button class="btn accent" id="logo-save" type="button" disabled>حفظ الشعار</button></div>';

    document.getElementById('f-name').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-name');
      errEl.textContent = '';
      try {
        const d = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ name: fd.get('name') }) });
        me = d.photographer;
        toast('تم حفظ الاسم');
      } catch (err) { errEl.textContent = err.message; }
    };
    const fileInput = document.getElementById('logo-file');
    const saveBtn = document.getElementById('logo-save');
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (!f) { saveBtn.disabled = true; return; }
      const reader = new FileReader();
      reader.onload = () => {
        document.getElementById('logo-img').src = reader.result;
        document.getElementById('logo-preview').hidden = false;
        saveBtn.disabled = false;
      };
      reader.readAsDataURL(f);
    };
    saveBtn.onclick = async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      const errEl = document.getElementById('e-logo');
      errEl.textContent = '';
      saveBtn.disabled = true;
      try {
        const fd = new FormData();
        fd.append('logo', f, f.name);
        const d = await apiForm('/api/me/logo', fd);
        me = { ...me, logo_url: d.logo_url };
        toast('تم حفظ الشعار — هيظهر على صفحة العميل');
        renderSettings();
      } catch (err) {
        errEl.textContent = err.message;
        saveBtn.disabled = false;
      }
    };
  }

  // ---- public client page ----
  async function renderPublicGallery(code) {
    view.innerHTML = '<p class="hint" style="text-align:center">جارٍ التحميل…</p>';
    let meta;
    try {
      meta = await api('/api/g/' + code);
    } catch (err) {
      view.innerHTML = '<div class="pub"><h1>المعرض غير موجود</h1><p class="by">' + esc(err.message) + '</p><p><a href="#/">شوتك — الرئيسية</a></p></div>';
      return;
    }
    view.innerHTML =
      '<div class="pub">' +
        (meta.logo_url ? '<img class="logo" src="' + esc(meta.logo_url) + '" alt="شعار ' + esc(meta.photographer_name) + '">' : '') +
        '<h1>' + esc(meta.title) + '</h1>' +
        '<p class="by">تصوير: ' + esc(meta.photographer_name) + ' · ' + meta.fileCount + ' صورة · متاح لحد ' + fmtDate(meta.expires_at) + '</p>' +
        '<div class="card lock"><h2>ادخل باسوورد المعرض</h2><p class="sub">الباسوورد اللي المصور بعتهولك مع اللينك.</p>' +
          '<form id="f-unlock"><label>الباسوورد<input type="password" name="password" required></label>' +
          '<p class="err" id="e-unlock"></p><button class="btn accent" type="submit">فتح الصور</button></form></div>' +
        '<div id="pub-files"></div>' +
        '<div id="testi-wrap"></div>' +
      '</div>';

    // Client-side state for this gallery visit.
    let gToken = '', gFiles = [], gFavs = new Set(), favOnly = false;
    let myTesti = null, testiEdit = false, testiRating = 0;

    function pubFilesHtml() {
      const shown = favOnly ? gFiles.filter((f) => gFavs.has(f.id)) : gFiles;
      const grid = shown.length
        ? '<div class="pubgrid">' + shown.map((f) => {
            const on = gFavs.has(f.id);
            return '<div class="file"><button class="fav-btn' + (on ? ' on' : '') + '" data-fav="' + f.id + '" type="button" aria-label="مفضلة">' + (on ? '❤️' : '🤍') + '</button>' +
              '<img loading="lazy" src="' + esc(f.url) + '" alt="' + esc(f.filename) + '">' +
              '<div class="fname"><span class="n">' + esc(f.filename) + '</span><span class="s">' + fmtSize(f.size_bytes) + '</span></div>' +
              '<div class="fbtns"><a class="btn ghost sm" href="' + esc(f.url) + '" download="' + esc(f.filename) + '">تحميل</a></div></div>';
          }).join('') + '</div>'
        : '<div class="empty">مفيش صور مفضلة لسه — دوس على القلب 🤍 على أي صورة تعجبك.</div>';
      return '<div class="zipbar"><a class="btn accent" href="/api/g/' + esc(code) + '/zip?token=' + encodeURIComponent(gToken) + '">تحميل الكل ZIP (' + gFiles.length + ' صورة)</a></div>' +
        '<div class="favbar"><button class="btn ghost sm fav-chip' + (favOnly ? ' active' : '') + '" id="fav-filter" type="button">المفضلة ❤ (<span id="fav-count">' + gFavs.size + '</span>)</button></div>' +
        grid;
    }

    function renderPubFiles() {
      const wrap = document.getElementById('pub-files');
      if (!wrap) return;
      wrap.innerHTML = pubFilesHtml();
      document.getElementById('fav-filter').onclick = () => { favOnly = !favOnly; renderPubFiles(); };
      wrap.querySelectorAll('[data-fav]').forEach((b) => {
        b.onclick = async () => {
          const fid = Number(b.getAttribute('data-fav'));
          const wasOn = gFavs.has(fid);
          // Optimistic: flip now, confirm with the server, revert on failure.
          if (wasOn) gFavs.delete(fid); else gFavs.add(fid);
          b.classList.toggle('on', !wasOn);
          b.textContent = !wasOn ? '❤️' : '🤍';
          const cnt = document.getElementById('fav-count');
          if (cnt) cnt.textContent = String(gFavs.size);
          try {
            await api('/api/g/' + code + '/favorites?token=' + encodeURIComponent(gToken), { method: 'POST', body: JSON.stringify({ file_id: fid, client_ref: getClientRef() }) });
          } catch (err) {
            if (wasOn) gFavs.add(fid); else gFavs.delete(fid);
            b.classList.toggle('on', wasOn);
            b.textContent = wasOn ? '❤️' : '🤍';
            if (cnt) cnt.textContent = String(gFavs.size);
            toast(err.message);
            return;
          }
          if (favOnly) renderPubFiles();
        };
      });
    }

    async function loadTestimonialBox() {
      const wrap = document.getElementById('testi-wrap');
      if (!wrap) return;
      try {
        const d = await api('/api/g/' + code + '/testimonials?token=' + encodeURIComponent(gToken) + '&client_ref=' + encodeURIComponent(getClientRef()));
        myTesti = d.testimonial || null;
      } catch { myTesti = null; }
      renderTestiBox();
    }

    function renderTestiBox() {
      const wrap = document.getElementById('testi-wrap');
      if (!wrap) return;
      if (myTesti && !testiEdit) {
        wrap.innerHTML = '<div class="card testi-box"><h2>رأيك وصلنا ❤</h2>' +
          (myTesti.rating ? '<div class="stars-shown">' + '★'.repeat(myTesti.rating) + '☆'.repeat(5 - myTesti.rating) + '</div>' : '') +
          '<p>“' + esc(myTesti.text) + '”</p>' +
          '<button class="btn ghost sm" id="testi-edit" type="button">تعديل رأيي</button></div>';
        document.getElementById('testi-edit').onclick = () => { testiEdit = true; testiRating = myTesti.rating || 0; renderTestiBox(); };
        return;
      }
      wrap.innerHTML = '<div class="card testi-box"><h2>رأيك يهمنا</h2><p class="sub">قولنا رأيك في الصور — رأيك ممكن يظهر عند المصور ككارت ستوري.</p>' +
        '<label>اسمك (اختياري)<input type="text" id="testi-name" maxlength="100" placeholder="اسمك" value="' + esc(myTesti?.client_name || '') + '"></label>' +
        '<label>تقييمك (اختياري)</label><div class="stars-pick" id="testi-stars">' +
          [1, 2, 3, 4, 5].map((n) => '<button type="button" data-star="' + n + '" class="' + (n <= testiRating ? 'on' : '') + '">★</button>').join('') + '</div>' +
        '<label>رأيك<textarea id="testi-text" rows="3" maxlength="500" placeholder="اكتب رأيك هنا…">' + esc(myTesti?.text || '') + '</textarea></label>' +
        '<p class="err" id="testi-err"></p>' +
        '<button class="btn accent" id="testi-send" type="button">إرسال رأيي</button></div>';
      document.querySelectorAll('#testi-stars [data-star]').forEach((b) => {
        b.onclick = () => {
          testiRating = Number(b.getAttribute('data-star'));
          document.querySelectorAll('#testi-stars [data-star]').forEach((x) => x.classList.toggle('on', Number(x.getAttribute('data-star')) <= testiRating));
        };
      });
      document.getElementById('testi-send').onclick = async () => {
        const errEl = document.getElementById('testi-err');
        const text = document.getElementById('testi-text').value.trim();
        if (!text) { errEl.textContent = 'اكتب رأيك الأول'; return; }
        errEl.textContent = '';
        try {
          const d = await api('/api/g/' + code + '/testimonials?token=' + encodeURIComponent(gToken), { method: 'POST', body: JSON.stringify({ name: document.getElementById('testi-name').value.trim(), rating: testiRating || null, text, client_ref: getClientRef() }) });
          myTesti = d.testimonial; testiEdit = false;
          renderTestiBox();
          toast('شكراً لرأيك! ❤');
        } catch (err) { errEl.textContent = err.message; }
      };
    }

    document.getElementById('f-unlock').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-unlock');
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + code + '/unlock', { method: 'POST', body: JSON.stringify({ password: fd.get('password'), client_ref: getClientRef() }) });
        gToken = d.token; gFiles = d.files || []; gFavs = new Set(); favOnly = false;
        try {
          const mine = await api('/api/g/' + code + '/favorites?token=' + encodeURIComponent(gToken) + '&client_ref=' + encodeURIComponent(getClientRef()));
          gFavs = new Set((mine.favorites || []).map(Number));
        } catch {}
        renderPubFiles();
        loadTestimonialBox();
        document.querySelector('.lock').style.display = 'none';
      } catch (err) { errEl.textContent = err.message; }
    };
  }

  // ---- router ----
  async function route() {
    const hash = location.hash || '#/';
    const parts = hash.replace(/^#\/?/, '').split('/');
    renderNav();
    if (parts[0] === 'g' && parts[1]) {
      await renderPublicGallery(parts[1]);
      return;
    }
    if (!me) {
      renderLanding();
      return;
    }
    if (parts[0] === 'dashboard' || parts[0] === '') {
      await renderDashboard();
    } else if (parts[0] === 'gallery' && parts[1]) {
      await renderGalleryDetail(parts[1]);
    } else if (parts[0] === 'settings') {
      renderSettings();
    } else {
      await renderDashboard();
    }
  }

  // OAuth return: the callback redirects to /#/auth=<token> — the token
  // rides in the fragment, so it never hits the server or its logs.
  // Pick it up, store it like a normal sign-in, strip it from the URL,
  // then continue with the usual /api/me check. Errors come back as
  // /#auth-error=<slug> — show a friendly message instead.
  (function handleOAuthReturn() {
    const h = location.hash || '';
    const m = h.match(/auth=([^&]+)/);
    if (m) {
      try { setToken(decodeURIComponent(m[1])); } catch (e) {}
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    }
    const em = h.match(/auth-error=([^&]+)/);
    if (em) {
      const msgs = {
        'not-configured': 'الدخول بالسوشيال مش متفعل لسه — استخدم الإيميل وكلمة السر',
        'no-email': 'حساب فيسبوك ده مفيهوش إيميل — ضيف إيميل لحسابك وحاول تاني',
        'bad-state': 'انتهت صلاحية محاولة الدخول — حاول تاني',
        'bad-origin': 'الدخول بالسوشيال مش مسموح من العنوان ده',
        'failed': 'الدخول بالسوشيال فشل — حاول تاني أو استخدم الإيميل',
      };
      const slug = decodeURIComponent(em[1]);
      setTimeout(() => toast(msgs[slug] || msgs.failed), 0);
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    }
  })();

  window.addEventListener('hashchange', route);
  loadMe().then(route);
})();
