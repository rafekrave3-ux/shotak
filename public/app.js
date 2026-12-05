// Shotak — single-page app (Arabic RTL, v1 Arabic only).
// Hash routes: #/ (landing or dashboard), #/dashboard, #/gallery/:id,
// #/settings, #/g/:code (public client page).
(function () {
  'use strict';

  const view = document.getElementById('view');
  const nav = document.getElementById('topnav');
  const toastEl = document.getElementById('toast');
  const TOKEN_KEY = 'shotak_token';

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
      (data.galleries.length ? '<div class="grid">' + cards + '</div>' : '<div class="empty">لسه مفيش معارض — اعمل أول معرض لجلسة تصوير من فوق 👆</div>');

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
    view.innerHTML =
      '<p><a class="back-link" href="#/dashboard">← رجوع للمعارض</a></p>' +
      '<div class="page-head"><div><h1>' + esc(g.title) + '</h1><p>' + g.files.length + ' صورة · ينتهي ' + fmtDate(g.expires_at) + (expired ? ' · <span class="badge expired">منتهي</span>' : '') + '</p></div>' +
      '<button class="btn sm" id="copy-link">نسخ لينك العميل</button></div>' +
      '<div class="card" style="margin-bottom:20px"><h2>رفع صور</h2><p class="sub">الصور بتتحفظ بجودتها الكاملة من غير ضغط. اختار لحد ٢٠ صورة في المرة (كل صورة لحد ٢٥ م.ب).</p>' +
        '<label class="upload-drop' + (expired ? ' disabled' : '') + '" id="up-drop" for="up-files">' +
          '<span class="up-ic">📤</span>' +
          '<span class="up-title">اختار صور من جهازك</span>' +
          '<span class="up-hint">أو اسحب الصور هنا — لحد ٢٠ صورة في المرة</span>' +
          '<span class="up-picked" id="up-picked"></span>' +
        '</label>' +
        '<input type="file" id="up-files" class="up-input" accept="image/*" multiple' + (expired ? ' disabled' : '') + '>' +
        '<div class="upload-status" id="up-status"></div></div>' +
      '<div id="files-wrap">' + filesHtml(g) + '</div>';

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
      const files = Array.from(input.files || []);
      if (!files.length) return;
      if (picked) picked.textContent = files.length + ' صورة مختارة — جارٍ الرفع…';
      const status = document.getElementById('up-status');
      status.innerHTML = '';
      let next = 0, done = 0, failed = 0;
      async function worker() {
        while (next < files.length) {
          const f = files[next++];
          const row = document.createElement('div');
          row.textContent = '⏳ ' + f.name + ' — جارٍ الرفع…';
          status.appendChild(row);
          const fd = new FormData();
          fd.append('photos', f, f.name);
          try {
            await apiForm('/api/galleries/' + id + '/photos', fd);
            row.innerHTML = '<span class="ok">✓ ' + esc(f.name) + ' — اترفعت</span>';
            done++;
          } catch (err) {
            row.innerHTML = '<span class="bad">✕ ' + esc(f.name) + ' — ' + esc(err.message) + '</span>';
            failed++;
          }
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      toast('اترفع ' + done + ' من ' + files.length + (failed ? ' — وفشل ' + failed : ''));
      input.value = '';
      if (picked) picked.textContent = '';
      try {
        const fresh = await api('/api/galleries/' + id);
        document.getElementById('files-wrap').innerHTML = filesHtml(fresh);
        bindFileDeletes(fresh);
      } catch { /* keep current list */ }
    };
    bindFileDeletes(g);
  }

  function filesHtml(g) {
    if (!g.files.length) return '<div class="empty">لسه مفيش صور في المعرض ده — ارفع أول صور من فوق 👆</div>';
    return '<div class="files">' + g.files.map((f) =>
      '<div class="file"><img loading="lazy" src="/api/galleries/' + g.id + '/file/' + f.id + '" alt="' + esc(f.filename) + '">' +
      '<div class="fname"><span class="n">' + esc(f.filename) + '</span><span class="s">' + fmtSize(f.size_bytes) + '</span></div>' +
      '<div class="fbtns"><a class="btn ghost sm" href="/api/galleries/' + g.id + '/file/' + f.id + '" download="' + esc(f.filename) + '">تحميل</a>' +
      '<button class="btn danger sm" data-delfile="' + f.id + '" type="button">حذف</button></div></div>'
    ).join('') + '</div>';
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
      '</div>';

    document.getElementById('f-unlock').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-unlock');
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + code + '/unlock', { method: 'POST', body: JSON.stringify({ password: fd.get('password') }) });
        const wrap = document.getElementById('pub-files');
        wrap.innerHTML =
          '<div class="zipbar"><a class="btn accent" href="/api/g/' + esc(code) + '/zip?token=' + encodeURIComponent(d.token) + '">تحميل الكل ZIP (' + d.files.length + ' صورة)</a></div>' +
          '<div class="pubgrid">' + d.files.map((f) =>
            '<div class="file"><img loading="lazy" src="' + esc(f.url) + '" alt="' + esc(f.filename) + '">' +
            '<div class="fname"><span class="n">' + esc(f.filename) + '</span><span class="s">' + fmtSize(f.size_bytes) + '</span></div>' +
            '<div class="fbtns"><a class="btn ghost sm" href="' + esc(f.url) + '" download="' + esc(f.filename) + '">تحميل</a></div></div>'
          ).join('') + '</div>';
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
