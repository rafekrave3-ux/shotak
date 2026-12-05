// Shotak — single-page app (Arabic RTL by default, English toggle).
// Hash routes: #/ (landing or dashboard), #/dashboard, #/gallery/:id,
// #/settings, #/examples, #/contact, #/signup, #/g/:code (public client page).
(function () {
  'use strict';

  const view = document.getElementById('view');
  const nav = document.getElementById('topnav');
  const navToggle = document.getElementById('nav-toggle');
  const toastEl = document.getElementById('toast');
  const TOKEN_KEY = 'shotak_token';
  const LANG_KEY = 'shotak_lang';

  // Upload batch: the picker accepts up to 200 photos per selection.
  // Uploads go DIRECTLY to storage via presigned PUT URLs — 4 files at
  // a time, one automatic retry per failed file — then the server
  // confirms the keys. The server never sees the bytes, so big batches
  // stay fast (no more proxying through the serverless function).
  const MAX_SELECT_FILES = 200;
  const UPLOAD_CONCURRENCY = 4;
  const MAX_COVER_BYTES = 25 * 1024 * 1024; // cover photo: same 25 MB cap as any photo

  // Real session photos for the examples + join banner (Unsplash, direct
  // images.unsplash.com URLs — all verified to return 200). Every <img>
  // is lazy-loaded and removes itself on error, revealing the bronze
  // gradient tile behind it, so a dead link never shows a broken image.
  const UNSPLASH_IDS = [
    'photo-1519741497674-611481863552', 'photo-1511285560929-80b456fea0bc',
    'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a',
    'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf',
    'photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74',
    'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e',
    'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866',
    'photo-1595407753234-0882f1e77954', 'photo-1522098543979-ffc7f79a56c4',
    'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac',
    'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2',
  ];
  function uPhoto(id, w) {
    return 'https://images.unsplash.com/' + id + '?auto=format&fit=crop&w=' + (w || 800) + '&q=80';
  }
  // A session photo over a gradient tile: on error the <img> removes
  // itself and the gradient shows instead of a broken image icon.
  function sessionImg(id, w, alt) {
    return '<img loading="lazy" src="' + uPhoto(id, w) + '" alt="' + esc(alt || '') + '" onerror="this.remove()">';
  }

  // Cover title fonts: curated elegant English fonts for the couple names
  // on the gallery cover (same allowlist as the server). The picker shows
  // each name rendered in its own font.
  const COVER_FONTS = ['Playfair Display', 'Cormorant Garamond', 'Great Vibes', 'Marcellus', 'Cinzel', 'EB Garamond', 'Libre Baskerville', 'Montserrat'];
  const DEFAULT_COVER_FONT = 'Playfair Display';
  function coverFontFamily(font) {
    const f = COVER_FONTS.includes(font) ? font : DEFAULT_COVER_FONT;
    return "'" + f + "', 'Playfair Display', 'Amiri', serif";
  }
  // The big cover title: "BRIDE & GROOM" when both names are set, the one
  // name when only one is set, otherwise the gallery title.
  function coupleNames(meta) {
    const b = (meta.bride_name || '').trim(), g = (meta.groom_name || '').trim();
    if (b && g) return b + ' & ' + g;
    return b || g || meta.title;
  }
  // Wide letter-spacing suits Latin serif names (like the Pixells cover);
  // Arabic script must never be letter-spaced (it breaks the joining).
  function isLatinTitle(s) { return /^[\x00-\x7F\s&'’.,-]+$/.test(String(s || '')); }

  let me = null; // {id, name, email, logo_url, social_links}

  // Image fallback (global because inline onerror handlers cannot see
  // the IIFE scope): on error, retry once with a cache-buster; on a
  // second error, swap to the alternate URL form in data-alt-src
  // (presigned redirect <-> direct server stream).
  window.__shotakImgErr = function (img) {
    const stage = Number(img.getAttribute('data-err') || '0');
    if (stage === 0) {
      img.setAttribute('data-err', '1');
      const base = img.src.split('&cb=')[0].split('?cb=')[0];
      img.src = base + (base.includes('?') ? '&' : '?') + 'cb=' + Date.now();
    } else if (stage === 1 && img.getAttribute('data-alt-src')) {
      img.setAttribute('data-err', '2');
      img.src = img.getAttribute('data-alt-src');
    }
  };
  // Owner photo URL for <img> tags: browsers cannot send an Authorization
  // header, so the session token rides in ?token= (accepted by the owner
  // file endpoint only). direct=1 streams straight through the server.
  function ownerFileUrl(gid, fid, direct) {
    return '/api/galleries/' + gid + '/file/' + fid + '?direct=' + (direct ? '1' : '0') + '&token=' + encodeURIComponent(getToken() || '');
  }

  // Icon-only overlay buttons: inline SVG glyphs, no text labels —
  // download is a small circle with a down-arrow, delete a circle
  // with a trash icon; the heart stays a glyph.
  const ICO_DOWN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v14"/><path d="M6 12l6 6 6-6"/></svg>';
  const ICO_TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

  // ---- bilingual UI (landing + public gallery page) ----
  // Small dictionary for the UI strings on those two pages. User content
  // (gallery titles, reviews, names) is never translated — it stays
  // exactly as written. Default Arabic; the choice persists in
  // localStorage and flips the page direction (RTL/LTR).
  const I18N = {
    ar: {
      nav_home: 'الرئيسية', nav_examples: 'أمثلة', nav_contact: 'تواصل معانا',
      nav_login: 'دخول / تسجيل', nav_galleries: 'معارضي', nav_settings: 'الإعدادات',
      nav_logout: 'تسجيل الخروج',
      hero_title: 'ابعت صورك <em>بطيّارة</em>',
      hero_sub: 'جلسة التصوير توصل لعميلك بلينك وباسورد، بسرعة وبدون وجع دماغ.',
      hero_cta: 'يلا نبدأ',
      feat_quality: 'جودة كاملة', feat_quality_d: 'الصور الأصلية بتتحفظ زي ما هي، من غير أي ضغط يقلل جودتها.',
      feat_lock: 'لينك وباسوورد', feat_lock_d: 'كل معرض ليه لينك خاص وباسوورد — العميل بس اللي يقدر يشوف صوره.',
      feat_logo: 'شعارك على الصفحة', feat_logo_d: 'صفحة التحميل بتظهر بشعارك واسمك — العميل يحس إن ده شغلك.',
      feat_expiry: 'مدة تناسبك', feat_expiry_d: 'اختار المعرض يفضل ٧ أيام أو ٣٠ أو ٩٠ يوم — على حسب اتفاقك مع العميل.',
      signup_title: 'حساب جديد', signup_sub: 'اعمل حسابك كمصور في أقل من دقيقة.',
      signin_title: 'تسجيل الدخول', signin_sub: 'عندك حساب؟ ادخل على معارضك.',
      signup_btn: 'إنشاء الحساب', signin_btn: 'دخول',
      label_name: 'الاسم', label_email: 'الإيميل', label_password: 'كلمة السر',
      pub_photos: 'صورة', pub_by: 'تصوير: {name} · {n} صورة · متاح لحد {date}',
      pub_unlock_title: 'ادخل باسوورد المعرض', pub_unlock_sub: 'الباسوورد اللي المصور بعتهولك مع اللينك.',
      pub_unlock_btn: 'فتح الصور', pub_unlock_label: 'الباسوورد',
      pub_zip: 'تحميل الكل ZIP ({n} صورة)',
      pub_favs: 'المفضلة ❤ ({n})', pub_no_favs: 'مفيش صور مفضلة لسه — دوس على القلب 🤍 على أي صورة تعجبك.',
      pub_album_counter: 'صور الألبوم: {n} / {limit}',
      pub_album_filter: 'صور الألبوم ✓ ({n})',
      pub_no_picks: 'مفيش صور مختارة للألبوم لسه — دوس على علامة ✓ على أي صورة عايزها في الألبوم.',
      pub_album_limit: 'وصلت للحد الأقصى ({n} صورة)',
      pub_album_limit_bad: 'حد صور الألبوم لازم يكون من ١ لـ ٥٠٠ (أو فاضي من غير حد)',
      pub_album_title: 'اختيارات الألبوم',
      pub_album_empty: 'لسه مفيش عميل اختار صور للألبوم — أول ما عميل يعلّم على صورة بعلامة ✓ هتشوفها هنا.',
      pub_album_client: 'عميل {i} — اختار {n} صورة للألبوم',
      pub_album_limit_label: 'حد صور الألبوم',
      pub_album_limit_hint: 'العدد الأقصى من الصور اللي كل عميل يقدر يختارها للألبوم — سيبه فاضي من غير حد. لو قللت الحد بعد ما عملاء اختاروا، اختياراتهم القديمة بتفضل زي ما هي.',
      pub_album_limit_each: '{n} صورة لكل عميل',
      pub_album_no_limit: 'من غير حد',
      pub_opinion_title: 'رأيك يهمنا',
      pub_opinion_sub: 'قولنا رأيك في الصور — رأيك هيظهر للكل في صفحة المعرض، وممكن يظهر عند المصور ككارت ستوري.',
      pub_opinion_name: 'اسمك (اختياري)', pub_opinion_text: 'رأيك', pub_opinion_send: 'إرسال رأيي',
      pub_opinion_thanks: 'رأيك وصلنا ❤', pub_opinion_edit: 'تعديل رأيي',
      pub_reviews_title: 'آراء العملاء', pub_reviews_empty: 'لسه مفيش آراء — كون أول واحد يكتب رأيه.',
      pub_reviews_count: '{n} رأي', pub_reviews_none: 'لسه مفيش تقييم',
      pub_social_title: 'تابع المصور', pub_follow: 'تابع {name}',
      pub_join_title: 'انضم إلى أفضل المصورين الذين يبنون معارض مذهلة',
      pub_join_sub: 'ابدأ مجانًا وإلى الأبد — رقّ فقط عندما تحتاج المزيد',
      pub_join_btn: 'ابدأ الآن',
      pub_hero_sub: '{n} صورة · متاح لحد {date}',
      ex_title: 'أمثلة', ex_sub: 'شوف شكل معرض شوتك عند العميل — غلاف، شبكة صور، مفضلة، وآراء.',
      ex_wedding: 'فرح', ex_wedding_d: 'معرض فرح كامل: غلاف بصورة العرسان، شبكة صور متعرجة، والضيوف يعلّموا على صورهم المفضلة بالقلب.',
      ex_portrait: 'بورتريه', ex_portrait_d: 'جلسة بورتريه: صور بجودتها الكاملة، تحميل فردي أو ZIP، ورأي العميل بيظهر تحت المعرض.',
      ex_event: 'مناسبة', ex_event_d: 'حفلة أو مناسبة: مئات الصور في معرض واحد، والعميل يلاقي صوره بسرعة من غير ما يدوّر.',
      ct_title: 'تواصل معانا', ct_sub: 'عندك سؤال أو اقتراح؟ ابعتلنا رسالة وهنرد عليك.',
      ct_name: 'الاسم', ct_email: 'الإيميل', ct_msg: 'رسالتك', ct_send: 'إرسال الرسالة',
      ct_sent: 'وصلت رسالتك! شكراً — هنرد عليك قريب.',
      ft_tag: 'شوتك — تسليم الصور للمصورين',
      ft_about: 'عن شوتك', ft_privacy: 'الخصوصية', ft_terms: 'الشروط',
    },
    en: {
      nav_home: 'Home', nav_examples: 'Examples', nav_contact: 'Contact',
      nav_login: 'Sign in / Sign up', nav_galleries: 'My galleries', nav_settings: 'Settings',
      nav_logout: 'Log out',
      hero_title: 'Send your photos <em>by paper plane</em>',
      hero_sub: 'Your photo session reaches your client with a link and a password — fast and hassle-free.',
      hero_cta: "Let's start",
      feat_quality: 'Full quality', feat_quality_d: 'Originals are kept exactly as they are, with no compression.',
      feat_lock: 'Link + password', feat_lock_d: 'Every gallery has its own link and password — only your client can see their photos.',
      feat_logo: 'Your logo on the page', feat_logo_d: 'The download page shows your logo and name — clients feel it is your work.',
      feat_expiry: 'A duration that fits', feat_expiry_d: 'Keep the gallery for 7, 30 or 90 days — whatever you agreed with your client.',
      signup_title: 'New account', signup_sub: 'Create your photographer account in under a minute.',
      signin_title: 'Sign in', signin_sub: 'Already have an account? Go to your galleries.',
      signup_btn: 'Create account', signin_btn: 'Sign in',
      label_name: 'Name', label_email: 'Email', label_password: 'Password',
      pub_photos: 'photos', pub_by: 'Shot by {name} · {n} photos · available until {date}',
      pub_unlock_title: 'Enter the gallery password', pub_unlock_sub: 'The password the photographer sent you with the link.',
      pub_unlock_btn: 'Open photos', pub_unlock_label: 'Password',
      pub_zip: 'Download all as ZIP ({n} photos)',
      pub_favs: 'Favorites ❤ ({n})', pub_no_favs: 'No favorites yet — tap the 🤍 on any photo you like.',
      pub_album_counter: 'Album photos: {n} / {limit}',
      pub_album_filter: 'Album photos ✓ ({n})',
      pub_no_picks: 'No album photos picked yet — tap the ✓ on any photo you want in the album.',
      pub_album_limit: 'You reached the album limit ({n} photos)',
      pub_album_limit_bad: 'Album limit must be 1-500 (or empty for unlimited)',
      pub_album_title: 'Album picks',
      pub_album_empty: 'No client has picked album photos yet — when a client marks a photo with ✓ you will see it here.',
      pub_album_client: 'Client {i} — picked {n} album photos',
      pub_album_limit_label: 'Album photo limit',
      pub_album_limit_hint: 'Max photos each client can pick for the album — leave empty for no limit. Lowering the limit never removes existing picks.',
      pub_album_limit_each: '{n} photos per client',
      pub_album_no_limit: 'No limit',
      pub_opinion_title: 'Your opinion matters',
      pub_opinion_sub: 'Tell us what you think of the photos — your review will appear publicly on the gallery page, and the photographer may share it as a story card.',
      pub_opinion_name: 'Your name (optional)', pub_opinion_text: 'Your review', pub_opinion_send: 'Send my review',
      pub_opinion_thanks: 'Thank you! ❤', pub_opinion_edit: 'Edit my review',
      pub_reviews_title: 'Client reviews', pub_reviews_empty: 'No reviews yet — be the first to write one.',
      pub_reviews_count: '{n} reviews', pub_reviews_none: 'No rating yet',
      pub_social_title: 'Follow the photographer', pub_follow: 'Follow {name}',
      pub_join_title: 'Join the best photographers building stunning galleries',
      pub_join_sub: 'Start free, forever — upgrade only when you need more.',
      pub_join_btn: 'Start now',
      pub_hero_sub: '{n} photos · available until {date}',
      ex_title: 'Examples', ex_sub: 'See what a Shotak gallery looks like for the client — cover, photo grid, favorites and reviews.',
      ex_wedding: 'Wedding', ex_wedding_d: 'A full wedding gallery: a cover with the couple, a masonry photo grid, and guests hearting their favorite photos.',
      ex_portrait: 'Portrait', ex_portrait_d: 'A portrait session: full-quality photos, single or ZIP download, and the client review right under the gallery.',
      ex_event: 'Event', ex_event_d: 'A party or event: hundreds of photos in one gallery, and clients find their photos fast.',
      ct_title: 'Contact us', ct_sub: 'Have a question or a suggestion? Send us a message and we will get back to you.',
      ct_name: 'Name', ct_email: 'Email', ct_msg: 'Your message', ct_send: 'Send message',
      ct_sent: 'Message received! Thank you — we will reply soon.',
      ft_tag: 'Shotak — photo delivery for photographers',
      ft_about: 'About Shotak', ft_privacy: 'Privacy', ft_terms: 'Terms',
    },
  };
  let lang = 'ar';
  try { const saved = localStorage.getItem(LANG_KEY); if (saved === 'en' || saved === 'ar') lang = saved; } catch {}
  function t(key, vars) {
    let s = (I18N[lang] && I18N[lang][key]) || I18N.ar[key] || key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(String(v));
    return s;
  }
  function applyLangAttrs() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    applyFooterLang();
  }
  function applyFooterLang() {
    const set = (id, key) => { const el = document.getElementById(id); if (el) el.textContent = t(key); };
    set('ft-tag', 'ft_tag'); set('ft-about', 'ft_about'); set('ft-privacy', 'ft_privacy'); set('ft-terms', 'ft_terms');
  }
  function setLang(next) {
    lang = next === 'en' ? 'en' : 'ar';
    try { localStorage.setItem(LANG_KEY, lang); } catch {}
    applyLangAttrs();
    route();
  }
  applyLangAttrs();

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
      return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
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

  // Public gallery session: kept at module level so a language switch
  // (which re-renders the route) does not kick an unlocked client back
  // to the password form.
  let pub = null; // {code, token, files, favs:Set, favOnly, myTesti, testiEdit, testiRating, coverId, meta}

  function langToggleHtml() {
    return '<button id="lang-toggle" class="lang-toggle" type="button">' + (lang === 'ar' ? 'EN' : 'عربي') + '</button>';
  }
  function bindLangToggle() {
    const b = document.getElementById('lang-toggle');
    if (b) b.onclick = () => setLang(lang === 'ar' ? 'en' : 'ar');
  }

  // ---- mobile hamburger menu (below 720px) ----
  // The nav links collapse behind a ☰ button; the dropdown panel closes
  // when a link is tapped, when tapping outside the header, on Escape,
  // or on any route change. Works in RTL and LTR (the panel spans the
  // full header width, so direction does not matter).
  function closeNav() {
    nav.classList.remove('open');
    if (navToggle) navToggle.setAttribute('aria-expanded', 'false');
  }
  function bindNavToggle() {
    if (!navToggle || navToggle._bound) return;
    navToggle._bound = true;
    navToggle.onclick = (e) => {
      e.stopPropagation();
      const open = nav.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    nav.addEventListener('click', (e) => { if (e.target.closest('a, button')) closeNav(); });
    document.addEventListener('click', (e) => {
      if (nav.classList.contains('open') && !e.target.closest('.topbar')) closeNav();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });
    window.addEventListener('hashchange', closeNav);
  }

  function renderNav() {
    closeNav();
    if (me) {
      nav.innerHTML =
        '<a href="#/dashboard">' + esc(t('nav_galleries')) + '</a>' +
        '<a href="#/examples">' + esc(t('nav_examples')) + '</a>' +
        '<a href="#/contact">' + esc(t('nav_contact')) + '</a>' +
        '<a href="#/settings">' + esc(t('nav_settings')) + '</a>' +
        '<button id="nav-logout" type="button">' + esc(t('nav_logout')) + '</button>' +
        langToggleHtml();
      document.getElementById('nav-logout').onclick = () => {
        setToken(''); me = null; location.hash = '#/'; route();
      };
    } else {
      nav.innerHTML =
        '<a href="#/">' + esc(t('nav_home')) + '</a>' +
        '<a href="#/examples">' + esc(t('nav_examples')) + '</a>' +
        '<a href="#/contact">' + esc(t('nav_contact')) + '</a>' +
        '<a href="#/" class="nav-cta">' + esc(t('nav_login')) + '</a>' +
        langToggleHtml();
    }
    bindLangToggle();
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
  function renderLanding(scrollToAuth) {
    view.innerHTML =
      '<section class="hero">' +
        '<h1>' + t('hero_title') + '</h1>' +
        '<p>' + esc(t('hero_sub')) + '</p>' +
        '<div class="hero-plane"><svg width="56" height="42" viewBox="0 0 54 40" aria-hidden="true"><polygon points="2,16 52,2 34,38 26,24" fill="#fff"/><polygon points="2,16 52,2 26,24" fill="#c9a86f"/></svg></div>' +
        '<div class="hero-cards">' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2e2418"/><stop offset="1" stop-color="#8a6a3e"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk1)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_wedding')) + '</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2e2823"/><stop offset="1" stop-color="#b08d57"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk2)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_portrait')) + '</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#262019"/><stop offset="1" stop-color="#c9a86f"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk3)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_event')) + '</span></div>' +
        '</div>' +
        '<button class="btn hero-cta" type="button" onclick="document.getElementById(\'auth\').scrollIntoView({behavior:\'smooth\'})">' + esc(t('hero_cta')) + '</button>' +
      '</section>' +
      '<section class="features">' +
        '<div class="feature"><div class="ic">📸</div><h3>' + esc(t('feat_quality')) + '</h3><p>' + esc(t('feat_quality_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">🔐</div><h3>' + esc(t('feat_lock')) + '</h3><p>' + esc(t('feat_lock_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">🎨</div><h3>' + esc(t('feat_logo')) + '</h3><p>' + esc(t('feat_logo_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">⏳</div><h3>' + esc(t('feat_expiry')) + '</h3><p>' + esc(t('feat_expiry_d')) + '</p></div>' +
      '</section>' +
      '<section class="auth-grid" id="auth">' +
        '<div class="card"><h2>' + esc(t('signup_title')) + '</h2><p class="sub">' + esc(t('signup_sub')) + '</p>' +
          '<form id="f-signup">' +
            '<label>' + esc(t('label_name')) + '<input type="text" name="name" required maxlength="100" placeholder="' + esc(t('label_name')) + '"></label>' +
            '<label>' + esc(t('label_email')) + '<input type="email" name="email" required placeholder="you@example.com"></label>' +
            '<label>' + esc(t('label_password')) + '<input type="password" name="password" required minlength="8" placeholder="٨ أحرف على الأقل"></label>' +
            '<p class="err" id="e-signup"></p>' +
            '<button class="btn accent" type="submit">' + esc(t('signup_btn')) + '</button>' +
          '</form><div class="social-slot" id="social-signup"></div></div>' +
        '<div class="card"><h2>' + esc(t('signin_title')) + '</h2><p class="sub">' + esc(t('signin_sub')) + '</p>' +
          '<form id="f-signin">' +
            '<label>' + esc(t('label_email')) + '<input type="email" name="email" required placeholder="you@example.com"></label>' +
            '<label>' + esc(t('label_password')) + '<input type="password" name="password" required placeholder="' + esc(t('label_password')) + '"></label>' +
            '<p class="err" id="e-signin"></p>' +
            '<button class="btn" type="submit">' + esc(t('signin_btn')) + '</button>' +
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
    if (scrollToAuth) {
      const auth = document.getElementById('auth');
      if (auth) auth.scrollIntoView({ behavior: 'smooth' });
    }
  }

  // ---- examples: Pixells-style sample galleries ----
  // Cards look like the Pixells gallery index: a photo strip on top and
  // the couple names in serif below. Clicking a card opens a demo gallery
  // built from built-in sample data — REAL session photos (Unsplash),
  // clearly marked as a demo.
  const EX_DEMOS = [
    { slug: 'elle-matt', bride: 'Elle', groom: 'Matt', kind: 'Wedding', font: 'Cormorant Garamond', sections: ['Ceremony', 'Photoshoot'],
      cover: 'photo-1519741497674-611481863552',
      photos: ['photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf', 'photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954'],
      reviews: [{ name: 'Emma', rating: 5, text: 'The photos are beyond beautiful — we relive our day every time we open the gallery.' }, { name: 'James', rating: 5, text: 'So easy to download and share with the whole family.' }] },
    { slug: 'sara-omar', bride: 'Sara', groom: 'Omar', kind: 'Wedding', font: 'Great Vibes', sections: ['Ceremony', 'Photoshoot'],
      cover: 'photo-1520854221256-17451cc331bf',
      photos: ['photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954', 'photo-1522098543979-ffc7f79a56c4', 'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac', 'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2'],
      reviews: [{ name: 'Laila', rating: 5, text: 'أحلى صور فرح شفتها — كل صورة أحلى من اللي قبلها.' }, { name: 'Karim', rating: 4, text: 'التحميل كان سريع والجودة ممتازة.' }] },
    { slug: 'layla-karim', bride: 'Layla', groom: 'Karim', kind: 'Engagement', font: 'Marcellus', sections: ['Engagement', 'Photoshoot'],
      cover: 'photo-1595407753234-0882f1e77954',
      photos: ['photo-1522098543979-ffc7f79a56c4', 'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac', 'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2', 'photo-1519741497674-611481863552', 'photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf', 'photo-1522673607200-164d1b6ce486'],
      reviews: [{ name: 'Nour', rating: 5, text: 'The gallery feels so elegant — like a magazine.' }] },
  ];
  function exStrip(d, seed) {
    // A photo strip: 4 real session photos over gradient tiles (a failed
    // image removes itself, revealing the gradient behind it).
    let out = '';
    for (let i = 0; i < 4; i++) {
      const id = d.photos[(seed + i) % d.photos.length];
      out += '<div class="ex-strip-tile t' + (((seed + i) % 4) + 1) + '">' + sessionImg(id, 400, d.bride + ' & ' + d.groom) + '</div>';
    }
    return '<div class="ex-strip">' + out + '</div>';
  }
  function renderExamples() {
    view.innerHTML =
      '<div class="page-head"><div><h1>' + esc(t('ex_title')) + '</h1><p>' + esc(t('ex_sub')) + '</p></div></div>' +
      '<div class="ex-grid">' + EX_DEMOS.map((d, i) =>
        '<a class="ex-demo" href="#/examples/' + d.slug + '">' +
          exStrip(d, i) +
          '<div class="ex-demo-body"><div class="ex-demo-kind">' + esc(d.kind) + '</div>' +
          '<div class="ex-demo-title" style="font-family:\'' + esc(d.font) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(d.bride + ' & ' + d.groom) + '</div>' +
          '<div class="ex-demo-sections">' + d.sections.map(esc).join(' · ') + '</div></div></a>'
      ).join('') + '</div>' +
      '<div style="text-align:center;margin-top:28px"><a class="btn accent" href="#/signup">' + esc(t('pub_join_btn')) + '</a></div>';
  }
  function renderExampleDemo(slug) {
    const d = EX_DEMOS.find((x) => x.slug === slug);
    if (!d) { renderExamples(); return; }
    // Demo gallery: the same layout as a real public gallery — cover hero
    // with the couple names, masonry grid of real session photos, sample
    // reviews, join banner — clearly marked as a demo.
    const heights = [190, 260, 220, 300, 240, 200, 280, 230];
    let tiles = '';
    for (let i = 0; i < 12; i++) {
      const pid = d.photos[i % d.photos.length];
      tiles += '<div class="file ex-tile t' + ((i % 4) + 1) + '" style="height:' + heights[i % heights.length] + 'px">' + sessionImg(pid, 800, d.bride + ' & ' + d.groom) + '<div class="ex-tile-label">' + esc(d.sections[i % d.sections.length]) + ' ' + (Math.floor(i / 2) + 1) + '</div></div>';
    }
    const avg = (d.reviews.reduce((a, r) => a + r.rating, 0) / d.reviews.length).toFixed(1);
    const avgStars = '★'.repeat(Math.round(avg)) + '☆'.repeat(5 - Math.round(avg));
    view.innerHTML =
      '<div class="pub">' +
        '<p><span class="badge">معرض تجريبي — مثال توضيحي</span></p>' +
        '<section class="pub-hero">' +
          '<div class="pub-hero-photo"><div class="ex-cover-ph">' + sessionImg(d.cover, 1200, d.bride + ' & ' + d.groom) + '</div></div>' +
          '<div class="pub-hero-panel"><div class="pub-hero-frame">' +
            '<div class="pub-hero-eyebrow latin">SHOTAK</div>' +
            '<h1 class="pub-hero-title pub-hero-title-latin" style="font-family:\'' + esc(d.font) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(d.bride + ' & ' + d.groom) + '</h1>' +
            '<p class="pub-hero-sub">' + esc(d.kind) + ' · 12 ' + esc(t('pub_photos')) + '</p>' +
          '</div></div>' +
          '<button class="pub-hero-scroll" type="button" aria-label="انزل للصور">⌄</button>' +
        '</section>' +
        '<div class="pubgrid">' + tiles + '</div>' +
        '<div class="reviews section-card"><h2>' + esc(t('pub_reviews_title')) + '</h2>' +
          '<div class="reviews-avg"><span class="review-stars big">' + avgStars + '</span><span>' + avg + ' · ' + esc(t('pub_reviews_count', { n: d.reviews.length })) + '</span></div>' +
          '<div class="reviews-list">' + d.reviews.map((r) => '<div class="review-card"><div class="review-head"><span class="review-name">' + esc(r.name) + '</span><span class="review-stars">' + '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) + '</span></div><p class="review-text">' + esc(r.text) + '</p></div>').join('') + '</div></div>' +
        '<div id="pub-banner">' + pubBannerHtml() + '</div>' +
      '</div>';
    const scrollBtn = document.querySelector('.pub-hero-scroll');
    if (scrollBtn) scrollBtn.onclick = () => { const el = document.querySelector('.pubgrid'); if (el) el.scrollIntoView({ behavior: 'smooth' }); };
  }

  // ---- contact ----
  function renderContact() {
    view.innerHTML =
      '<div class="page-head"><div><h1>' + esc(t('ct_title')) + '</h1><p>' + esc(t('ct_sub')) + '</p></div></div>' +
      '<div class="card" style="max-width:560px;margin:0 auto"><form id="f-contact">' +
        '<label>' + esc(t('ct_name')) + '<input type="text" name="name" required maxlength="100"></label>' +
        '<label>' + esc(t('ct_email')) + '<input type="email" name="email" required></label>' +
        '<label>' + esc(t('ct_msg')) + '<textarea name="message" rows="5" required maxlength="1000"></textarea></label>' +
        '<p class="err" id="e-contact"></p>' +
        '<button class="btn accent" type="submit">' + esc(t('ct_send')) + '</button></form>' +
        '<div id="contact-done" hidden><p class="ok" style="color:var(--ok);font-weight:700">' + esc(t('ct_sent')) + '</p></div></div>';
    document.getElementById('f-contact').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-contact');
      errEl.textContent = '';
      try {
        await api('/api/contact', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), message: fd.get('message') }) });
        e.target.style.display = 'none';
        document.getElementById('contact-done').hidden = false;
        toast(t('ct_sent'));
      } catch (err) { errEl.textContent = err.message; }
    };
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
          '<div><label>اسم العريس<input type="text" name="groom_name" maxlength="100" placeholder="اختياري — مثال: أحمد"></label></div>' +
          '<div><label>اسم العروسة<input type="text" name="bride_name" maxlength="100" placeholder="اختياري — مثال: سارة"></label></div>' +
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
        const d = await api('/api/galleries', { method: 'POST', body: JSON.stringify({ title: fd.get('title'), bride_name: fd.get('bride_name'), groom_name: fd.get('groom_name'), password: fd.get('password'), expiresInDays: Number(fd.get('expiresInDays')) }) });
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
          const del = await api('/api/galleries/' + b.getAttribute('data-del'), { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast('تعذّر حذف بعض الصور من السحابة — ستُعاد المحاولة تلقائيًا');
          else toast('تم حذف المعرض');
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
    // Favorites + album picks + testimonials (best-effort — the page works without them).
    let favSum = { byFile: [], byClient: [] };
    let albumSum = { limit: null, byClient: [] };
    let testis = { testimonials: [] };
    try { favSum = await api('/api/galleries/' + id + '/favorites'); } catch {}
    try { albumSum = await api('/api/galleries/' + id + '/album-picks'); } catch {}
    try { testis = await api('/api/galleries/' + id + '/testimonials'); } catch {}
    const favCounts = {};
    (favSum.byFile || []).forEach((x) => { favCounts[x.file_id] = x.count; });
    view.innerHTML =
      '<p><a class="back-link" href="#/dashboard">← رجوع للمعارض</a></p>' +
      '<div class="page-head"><div><h1>' + esc(g.title) + '</h1><p>' + g.files.length + ' صورة · ينتهي ' + fmtDate(g.expires_at) + (expired ? ' · <span class="badge expired">منتهي</span>' : '') + '</p></div>' +
      '<button class="btn sm" id="copy-link">نسخ لينك العميل</button></div>' +
      '<div class="card" style="margin-bottom:20px"><h2>رفع صور</h2><p class="sub">الصور بتتحفظ بجودتها الكاملة من غير ضغط، وبتترفع مباشرة للتخزين — ٤ صور في نفس الوقت، فالرفع أسرع بكتير. اختار لحد ٢٠٠ صورة في المرة (كل صورة لحد ٢٥ م.ب).</p>' +
        '<label class="upload-drop' + (expired ? ' disabled' : '') + '" id="up-drop" for="up-files">' +
          '<span class="up-ic">📤</span>' +
          '<span class="up-title">اختار صور من جهازك</span>' +
          '<span class="up-hint">أو اسحب الصور هنا — لحد ٢٠٠ صورة في المرة</span>' +
          '<span class="up-picked" id="up-picked"></span>' +
        '</label>' +
        '<input type="file" id="up-files" class="up-input" accept="image/*" multiple' + (expired ? ' disabled' : '') + '>' +
        '<div class="upload-status" id="up-status"></div></div>' +
      '<div class="card" style="margin-bottom:20px"><h2>بيانات المعرض</h2><p class="sub">اسم العريس والعروسة بيظهروا كعنوان كبير على غلاف المعرض.</p>' +
        '<form id="f-edit-gallery"><div class="form-row">' +
          '<div><label>عنوان المعرض<input type="text" name="title" required maxlength="100" value="' + esc(g.title) + '"></label></div>' +
          '<div><label>اسم العريس<input type="text" name="groom_name" maxlength="100" value="' + esc(g.groom_name || '') + '" placeholder="اختياري"></label></div>' +
          '<div><label>اسم العروسة<input type="text" name="bride_name" maxlength="100" value="' + esc(g.bride_name || '') + '" placeholder="اختياري"></label></div>' +
          '<div><label>' + esc(t('pub_album_limit_label')) + '<input type="number" name="album_pick_limit" min="1" max="500" value="' + (g.album_pick_limit == null ? '' : esc(g.album_pick_limit)) + '" placeholder="من غير حد"></label></div>' +
          '<div style="flex:0 0 auto"><button class="btn" type="submit">حفظ البيانات</button></div>' +
        '</div><p class="hint">' + esc(t('pub_album_limit_hint')) + '</p><p class="err" id="e-edit-gallery"></p></form></div>' +
      '<div class="card" style="margin-bottom:20px"><h2>صورة الغلاف</h2><p class="sub">ارفع صورة خاصة للغلاف — هتظهر على غلاف المعرض بدل أول صورة في الألبوم. صورة واحدة بس، لحد ٢٥ م.ب.</p>' + coverSectionHtml(g) + '</div>' +
      '<div class="card" style="margin-bottom:20px"><h2>خط اسم العرسان</h2><p class="sub">اختار خط عنوان الغلاف — كل خط معروض باسمه.</p>' +
        '<div class="font-pick">' + COVER_FONTS.map((f) => '<button class="font-opt' + (f === (g.cover_font || DEFAULT_COVER_FONT) ? ' on' : '') + '" data-font="' + esc(f) + '" type="button" style="font-family:\'' + esc(f) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(f) + '</button>').join('') + '</div></div>' +
      '<div id="files-wrap">' + filesHtml(g, favCounts, g.cover_file_id) + '</div>' +
      '<div id="fav-section">' + favoritesSectionHtml(favSum, g) + '</div>' +
      '<div id="album-section">' + albumPicksSectionHtml(albumSum, g) + '</div>' +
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
        '<div class="up-progress-text" id="up-progress-text">جارٍ تجهيز الرفع…</div>' +
        '<div class="up-active" id="up-active"></div>';
      const bar = document.getElementById('up-bar');
      const progText = document.getElementById('up-progress-text');
      const activeEl = document.getElementById('up-active');
      // 1) Ask the server for a presigned PUT URL per photo — the upload
      // goes DIRECTLY to storage, the server never sees the bytes.
      let urls;
      try {
        const data = await api('/api/galleries/' + id + '/upload-urls', {
          method: 'POST',
          body: JSON.stringify({ files: files.map((f) => ({ name: f.name, size: f.size, type: f.type || '' })) }),
        });
        urls = data.urls;
      } catch (err) {
        if (progText) progText.textContent = 'تعذّر بدء الرفع: ' + err.message;
        toast(err.message);
        input.value = '';
        return;
      }
      // The Content-Type is EXACTLY the one the server returned per file:
      // the R2 presigned PUT is signed with it and R2 rejects mismatches.
      // The server always returns one (file type, else mimeFromName).
      const jobs = files.map((file, i) => ({ file, key: urls[i].key, url: urls[i].url, fallbackUrl: urls[i].fallbackUrl, contentType: urls[i].contentType, progress: 0, state: 'queued' }));
      let done = 0, failed = 0;
      const failedNames = [];
      const succeededKeys = [];
      function renderProgress() {
        const inFlight = jobs.reduce((s, j) => s + (j.state === 'uploading' ? j.progress : 0), 0);
        if (bar) bar.style.width = Math.round(((done + failed + inFlight) / files.length) * 100) + '%';
        if (progText) progText.textContent = 'جارٍ رفع ' + (done + failed) + ' / ' + files.length;
        if (activeEl) {
          activeEl.innerHTML = jobs.filter((j) => j.state === 'uploading').slice(0, UPLOAD_CONCURRENCY).map((j) =>
            '<div class="up-file"><span class="up-file-name">' + esc(j.file.name) + '</span><span class="up-file-pct">' + Math.round(j.progress * 100) + '%</span></div>'
          ).join('');
        }
      }
      // One PUT with XHR so we get real per-file upload progress.
      // `url` is the direct presigned PUT; `fallbackUrl` is the
      // same-origin /api/upload-put receiver (no CORS involved).
      function putFile(job, url) {
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('PUT', url);
          xhr.setRequestHeader('Content-Type', job.contentType);
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) { job.progress = e.loaded / e.total; renderProgress(); }
          };
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve() : reject(new Error('HTTP ' + xhr.status));
          xhr.onerror = () => reject(new Error('network error'));
          xhr.send(job.file);
        });
      }
      // 2) Upload directly to storage, UPLOAD_CONCURRENCY at a time.
      // Each file tries the direct URL first; ANY failure (CORS
      // preflight blocked, network error, non-2xx) retries that file
      // once through the same-origin fallback. A file counts as failed
      // only if BOTH attempts fail.
      let next = 0;
      async function worker() {
        while (next < jobs.length) {
          const job = jobs[next++];
          job.state = 'uploading';
          let ok = false;
          try { await putFile(job, job.url); ok = true; }
          catch { job.progress = 0; /* direct PUT failed — try the same-origin fallback */ }
          if (!ok && job.fallbackUrl) {
            try { await putFile(job, job.fallbackUrl); ok = true; }
            catch { job.progress = 0; /* fallback failed too — the file counts as failed */ }
          }
          job.state = ok ? 'done' : 'failed';
          job.progress = ok ? 1 : 0;
          if (ok) { done++; succeededKeys.push(job.key); }
          else { failed++; failedNames.push(job.file.name); }
          renderProgress();
        }
      }
      await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, jobs.length) }, () => worker()));
      // 3) Confirm the uploaded keys so the server registers them.
      let confirmed = 0, skipped = [];
      if (succeededKeys.length) {
        try {
          const res = await api('/api/galleries/' + id + '/upload-confirm', { method: 'POST', body: JSON.stringify({ keys: succeededKeys }) });
          confirmed = (res.added || []).length;
          skipped = res.skipped || [];
        } catch (err) {
          toast('اترفعت الصور بس التأكيد فشل: ' + err.message);
        }
      }
      if (progText) progText.textContent = 'اترفع ' + confirmed + ' من ' + files.length + (failed ? ' — وفشل ' + failed : '') + (skipped.length ? ' — وتخطينا ' + skipped.length : '');
      if (activeEl) activeEl.innerHTML = '';
      if (failedNames.length) {
        status.innerHTML += '<div class="up-failed">' + failedNames.slice(0, 10).map((n) => '<div class="bad">✕ ' + esc(n) + '</div>').join('') +
          (failedNames.length > 10 ? '<div class="bad">…و ' + (failedNames.length - 10) + ' صورة تانية</div>' : '') + '</div>';
      }
      toast('اترفع ' + confirmed + ' من ' + files.length + (failed ? ' — وفشل ' + failed : ''));
      input.value = '';
      if (picked) picked.textContent = '';
      try {
        const fresh = await api('/api/galleries/' + id);
        document.getElementById('files-wrap').innerHTML = filesHtml(fresh, favCounts, fresh.cover_file_id);
        bindFileDeletes(fresh);
      } catch { /* keep current list */ }
    };
    bindFileDeletes(g);
    bindCoverUpload(id);
    bindStoryActions(id, testis);
    const editForm = document.getElementById('f-edit-gallery');
    if (editForm) editForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-edit-gallery');
      errEl.textContent = '';
      // Album limit: empty = unlimited (null); otherwise an integer 1-500.
      const limitRaw = String(fd.get('album_pick_limit') ?? '').trim();
      const limitVal = limitRaw === '' ? null : Number(limitRaw);
      if (limitRaw !== '' && (!Number.isInteger(limitVal) || limitVal < 1 || limitVal > 500)) {
        errEl.textContent = t('pub_album_limit_bad');
        return;
      }
      try {
        await api('/api/galleries/' + id, { method: 'PATCH', body: JSON.stringify({ title: fd.get('title'), bride_name: fd.get('bride_name'), groom_name: fd.get('groom_name'), album_pick_limit: limitVal }) });
        toast('تم حفظ بيانات المعرض');
        renderGalleryDetail(id);
      } catch (err) { errEl.textContent = err.message; }
    };
    document.querySelectorAll('[data-font]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/galleries/' + id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_font: b.getAttribute('data-font') }) });
          toast('تم تغيير خط الغلاف');
          renderGalleryDetail(id);
        } catch (err) { toast(err.message); }
      };
    });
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

  // ---- album picks (owner view) ----
  // Same per-client groups as favorites, but for the album selection
  // (✓) — the photos each client wants in their wedding album.
  function albumPicksSectionHtml(albumSum, g) {
    const byClient = albumSum.byClient || [];
    const limitText = albumSum.limit == null
      ? t('pub_album_no_limit')
      : t('pub_album_limit_each', { n: albumSum.limit });
    if (!byClient.length) return '<div class="card section-card"><h2>' + esc(t('pub_album_title')) + ' ✓</h2><p class="sub">' + esc(t('pub_album_empty')) + ' (' + esc(t('pub_album_limit_label')) + ': ' + esc(limitText) + ')</p></div>';
    const rows = byClient.map((c, i) => {
      const thumbs = c.file_ids.map((fid) => {
        const f = g.files.find((x) => x.id === fid);
        return f ? '<img class="fav-thumb" loading="lazy" src="/api/galleries/' + g.id + '/file/' + f.id + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '">' : '';
      }).join('');
      return '<div class="fav-client"><div class="fav-client-name">' + esc(t('pub_album_client', { i: i + 1, n: c.file_ids.length })) + '</div><div class="fav-thumbs">' + thumbs + '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>' + esc(t('pub_album_title')) + ' ✓</h2><p class="sub">' + esc(t('pub_album_limit_label')) + ': ' + esc(limitText) + '</p>' + rows + '</div>';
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
  // brown background + thin double bronze frame, photographer logo + name
  // in bronze serif, bronze stars, the client's words big in bronze serif,
  // and a "شوتك" footer.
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
    // Brown background + thin double bronze frame.
    ctx.fillStyle = '#171310'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#b08d57'; ctx.lineWidth = 6;
    ctx.strokeRect(28, 28, W - 56, H - 56);
    ctx.strokeStyle = 'rgba(176,141,87,0.55)'; ctx.lineWidth = 2;
    ctx.strokeRect(52, 52, W - 104, H - 104);
    // Soft bronze glow corners.
    ctx.fillStyle = 'rgba(176,141,87,0.08)';
    ctx.beginPath(); ctx.arc(920, 280, 240, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(140, 1680, 280, 0, Math.PI * 2); ctx.fill();
    const bronzeGrad = ctx.createLinearGradient(0, 0, W, 0);
    bronzeGrad.addColorStop(0, '#8a6a3e'); bronzeGrad.addColorStop(0.45, '#b08d57'); bronzeGrad.addColorStop(0.55, '#c9a86f'); bronzeGrad.addColorStop(1, '#8a6a3e');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Photographer logo in a dark circle with a bronze ring — skipped if it
    // cannot load cross-origin, because a tainted canvas cannot be downloaded.
    let nameY = 300;
    if (me?.logo_url) {
      try {
        const img = await loadImageAnon(me.logo_url);
        ctx.save();
        ctx.beginPath(); ctx.arc(W / 2, 260, 110, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = '#262019'; ctx.fillRect(W / 2 - 110, 150, 220, 220);
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, W / 2 - 110, 150, 220, 220);
        ctx.restore();
        ctx.strokeStyle = '#b08d57'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(W / 2, 260, 110, 0, Math.PI * 2); ctx.stroke();
        nameY = 430;
      } catch { nameY = 300; }
    }
    ctx.fillStyle = bronzeGrad;
    ctx.font = '900 54px "Playfair Display", "Amiri", serif';
    ctx.fillText(me?.name || 'شوتك', W / 2, nameY);
    if (t.rating) {
      ctx.fillStyle = '#c9a86f';
      ctx.font = '64px Cairo, "Segoe UI", sans-serif';
      ctx.fillText('★'.repeat(t.rating) + '☆'.repeat(5 - t.rating), W / 2, nameY + 100);
    }
    // The client's words — shrink the font until the text fits the band.
    let fontSize = 76;
    let lines = [];
    while (fontSize >= 40) {
      ctx.font = '700 ' + fontSize + 'px "Playfair Display", "Amiri", serif';
      lines = wrapLines(ctx, '“' + t.text + '”', W - 160);
      if (lines.length * fontSize * 1.5 <= 780) break;
      fontSize -= 6;
    }
    ctx.fillStyle = '#c9a86f';
    const lineH = fontSize * 1.5;
    let y = 1080 - ((lines.length - 1) * lineH) / 2;
    for (const ln of lines) { ctx.fillText(ln, W / 2, y); y += lineH; }
    ctx.font = '700 48px "Playfair Display", "Amiri", serif';
    ctx.fillStyle = 'rgba(232,226,216,0.9)';
    ctx.fillText('— ' + (t.client_name || 'عميل'), W / 2, H - 300);
    ctx.font = '900 60px "Playfair Display", "Amiri", serif';
    ctx.fillStyle = bronzeGrad;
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

  function filesHtml(g, favCounts, coverFileId) {
    if (!g.files.length) return '<div class="empty">لسه مفيش صور في المعرض ده — ارفع أول صور من فوق 👆</div>';
    // Nothing under the photos: no filename/size caption. The only
    // actions are two corner circles on the photo itself — download
    // top-right, delete bottom-left (physical sides, same in RTL/LTR).
    return '<div class="files">' + g.files.map((f) => {
      return '<div class="file"><div class="ph">' +
      '<img loading="lazy" src="' + esc(ownerFileUrl(g.id, f.id, true)) + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(ownerFileUrl(g.id, f.id, false)) + '">' +
      '<a class="corner-btn tr" href="' + esc(ownerFileUrl(g.id, f.id, false)) + '" download="' + esc(f.filename) + '" aria-label="تحميل الصورة">' + ICO_DOWN + '</a>' +
      '<button class="corner-btn bl danger" data-delfile="' + f.id + '" type="button" aria-label="حذف الصورة">' + ICO_TRASH + '</button>' +
      '</div></div>';
    }).join('') + '</div>';
  }

  function bindFileDeletes(g) {
    document.querySelectorAll('[data-delfile]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('تحذف الصورة دي من المعرض؟')) return;
        try {
          const del = await api('/api/galleries/' + g.id + '/photos/' + b.getAttribute('data-delfile'), { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast('تعذّر حذف الصورة من السحابة — ستُعاد المحاولة تلقائيًا');
          else toast('تم حذف الصورة');
          renderGalleryDetail(g.id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  // Cover-photo section (gallery settings): current cover thumbnail
  // (or a placeholder when none is set) + upload + remove. The cover
  // is uploaded as a normal gallery photo and then set as the cover —
  // there is no more set-as-cover button on the photo cards.
  function coverSectionHtml(g) {
    const cover = g.files.find((f) => f.id === Number(g.cover_file_id));
    const now = cover
      ? '<div class="cover-now"><img src="' + esc(ownerFileUrl(g.id, cover.id, true)) + '" alt="' + esc(cover.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(ownerFileUrl(g.id, cover.id, false)) + '"><span class="cover-name">الغلاف الحالي: ' + esc(cover.filename) + '</span></div>'
      : '<p class="hint">لسه مفيش صورة غلاف مخصصة — الغلاف الحالي أول صورة في المعرض.</p>';
    return now +
      '<label class="cover-pick">اختار صورة الغلاف<input type="file" id="cover-file" accept="image/*"></label>' +
      '<div class="cover-actions">' +
        '<button class="btn accent" id="cover-save" type="button">ارفع صورة غلاف</button>' +
        (cover ? '<button class="btn ghost" id="cover-remove" type="button">إزالة الغلاف</button>' : '') +
      '</div>' +
      '<div class="up-progress" id="cover-progress" hidden><div class="up-progress-bar" id="cover-bar" style="width:0%"></div></div>' +
      '<p class="hint" id="cover-status"></p><p class="err" id="e-cover"></p>';
  }

  // Upload ONE photo through the existing direct-upload flow
  // (upload-urls -> presigned PUT -> upload-confirm) and return the
  // registered file row. Single-file version of the gallery uploader,
  // used for the cover-photo upload. Direct PUT first, same-origin
  // fallback on any failure; the Content-Type is exactly the one the
  // server returned (R2 signs it).
  async function uploadOnePhoto(gid, file, onProgress) {
    const data = await api('/api/galleries/' + gid + '/upload-urls', { method: 'POST', body: JSON.stringify({ files: [{ name: file.name, size: file.size, type: file.type || '' }] }) });
    const u = data.urls[0];
    const put = (url) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      xhr.setRequestHeader('Content-Type', u.contentType);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve() : reject(new Error('HTTP ' + xhr.status));
      xhr.onerror = () => reject(new Error('network error'));
      xhr.send(file);
    });
    let ok = false;
    try { await put(u.url); ok = true; } catch { /* direct PUT failed — try the same-origin fallback */ }
    if (!ok && u.fallbackUrl) { try { await put(u.fallbackUrl); ok = true; } catch { /* fallback failed too */ } }
    if (!ok) throw new Error('تعذّر رفع الصورة');
    const res = await api('/api/galleries/' + gid + '/upload-confirm', { method: 'POST', body: JSON.stringify({ keys: [u.key] }) });
    const added = (res.added || [])[0];
    if (!added) throw new Error('تعذّر تأكيد رفع الصورة');
    return added;
  }

  function bindCoverUpload(id) {
    const input = document.getElementById('cover-file');
    const saveBtn = document.getElementById('cover-save');
    const removeBtn = document.getElementById('cover-remove');
    const errEl = document.getElementById('e-cover');
    const statusEl = document.getElementById('cover-status');
    const barWrap = document.getElementById('cover-progress');
    const bar = document.getElementById('cover-bar');
    if (saveBtn) saveBtn.onclick = async () => {
      const file = (input.files || [])[0];
      if (errEl) errEl.textContent = '';
      if (!file) { if (errEl) errEl.textContent = 'اختار صورة الأول'; return; }
      if (!file.type || !file.type.startsWith('image/')) { if (errEl) errEl.textContent = 'اختار صورة (JPG أو PNG أو WebP)'; return; }
      if (file.size > MAX_COVER_BYTES) { if (errEl) errEl.textContent = 'الصورة أكبر من ٢٥ م.ب'; return; }
      saveBtn.disabled = true;
      if (barWrap) barWrap.hidden = false;
      if (bar) bar.style.width = '0%';
      if (statusEl) statusEl.textContent = 'جارٍ رفع صورة الغلاف…';
      try {
        const added = await uploadOnePhoto(id, file, (p) => {
          if (bar) bar.style.width = Math.round(p * 100) + '%';
          if (statusEl) statusEl.textContent = 'جارٍ رفع صورة الغلاف… ' + Math.round(p * 100) + '٪';
        });
        await api('/api/galleries/' + id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_file_id: added.id }) });
        toast('تم تعيين صورة الغلاف');
        renderGalleryDetail(id);
      } catch (err) {
        if (errEl) errEl.textContent = err.message;
        toast(err.message);
      } finally { saveBtn.disabled = false; }
    };
    if (removeBtn) removeBtn.onclick = async () => {
      if (!confirm('تشيل صورة الغلاف؟ هيرجع الغلاف لأول صورة في المعرض.')) return;
      try {
        await api('/api/galleries/' + id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_file_id: null }) });
        toast('تم إزالة صورة الغلاف');
        renderGalleryDetail(id);
      } catch (err) { toast(err.message); }
    };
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
        '<button class="btn accent" id="logo-save" type="button" disabled>حفظ الشعار</button></div>' +
      '<div class="card" style="max-width:640px;margin-top:16px"><h2>روابط التواصل</h2><p class="sub">روابطك بتظهر تحت كل معرض من معارضك — العميل يقدر يتابعك منها. اكتب الرابط كامل أو اسم الحساب، وسيب اللي مش عايزه فاضي.</p>' +
        '<form id="f-social">' +
        ['instagram', 'facebook', 'tiktok', 'whatsapp', 'website'].map((f) => {
          const labels = { instagram: 'إنستجرام', facebook: 'فيسبوك', tiktok: 'تيك توك', whatsapp: 'واتساب', website: 'الموقع' };
          const ph = { instagram: 'instagram.com/اسمك أو @اسمك', facebook: 'facebook.com/اسمك', tiktok: 'tiktok.com/@اسمك', whatsapp: 'رقمك أو wa.me/رقمك', website: 'https://موقعك.com' };
          return '<label>' + labels[f] + '<input type="text" name="' + f + '" maxlength="200" placeholder="' + ph[f] + '" value="' + esc((me?.social_links || {})[f] || '') + '"></label>';
        }).join('') +
        '<p class="err" id="e-social"></p><button class="btn" type="submit">حفظ الروابط</button></form></div>';

    document.getElementById('f-social').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-social');
      errEl.textContent = '';
      const body = {};
      for (const f of ['instagram', 'facebook', 'tiktok', 'whatsapp', 'website']) body[f] = String(fd.get(f) || '').trim();
      try {
        const d = await api('/api/me', { method: 'PATCH', body: JSON.stringify(body) });
        me = d.photographer;
        toast('تم حفظ الروابط — هتظهر تحت معارضك');
      } catch (err) { errEl.textContent = err.message; }
    };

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
  // Social link icons (inline SVG, only filled ones are shown).
  const SOCIAL_ICONS = {
    instagram: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.4" fill="currentColor"/></svg>',
    facebook: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M13.5 21v-7h2.4l.4-2.9h-2.8V9.2c0-.8.3-1.4 1.5-1.4h1.4V5.2c-.3 0-1.1-.1-2.1-.1-2.1 0-3.6 1.3-3.6 3.7v2.3H8.3V14h2.4v7h2.8z"/></svg>',
    tiktok: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M16.5 3c.4 2.3 1.9 3.8 4 4v3c-1.5 0-2.9-.5-4-1.3v6.3c0 3.4-2.6 6-6 6s-6-2.6-6-6 2.6-6 6-6c.3 0 .7 0 1 .1v3.1c-.3-.1-.6-.2-1-.2-1.7 0-3 1.3-3 3s1.3 3 3 3 3-1.3 3-3V3h3z"/></svg>',
    whatsapp: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.3 0 .7-.2 1l-2.3 2.2z"/></svg>',
    website: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><ellipse cx="12" cy="12" rx="4" ry="9" fill="none" stroke="currentColor" stroke-width="2"/><line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" stroke-width="2"/></svg>',
  };
  // A stored social value is a full link or a handle — turn it into a
  // clickable https URL. WhatsApp accepts a phone number (wa.me link).
  function socialHref(kind, value) {
    if (!value) return null;
    if (/^https?:\/\//i.test(value)) return value;
    const handle = value.replace(/^@/, '');
    if (kind === 'instagram') return 'https://instagram.com/' + handle;
    if (kind === 'facebook') return 'https://facebook.com/' + handle;
    if (kind === 'tiktok') return 'https://tiktok.com/@' + handle;
    if (kind === 'whatsapp') {
      const digits = value.replace(/[^\d]/g, '');
      if (/^\+?\d[\d\s-]*$/.test(value) && digits.length >= 8) return 'https://wa.me/' + digits;
      return 'https://' + value;
    }
    return 'https://' + value; // website
  }
  const SOCIAL_LABELS = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', whatsapp: 'WhatsApp', website: 'Website' };

  function pubSocialHtml(meta) {
    const links = meta.social_links || {};
    const kinds = ['instagram', 'facebook', 'tiktok', 'whatsapp', 'website'].filter((k) => links[k] && socialHref(k, links[k]));
    if (!kinds.length) return '';
    return '<div class="card pub-social"><h2>' + esc(t('pub_social_title')) + '</h2>' +
      '<div class="social-icons">' + kinds.map((k) =>
        '<a class="social-icon-btn" href="' + esc(socialHref(k, links[k])) + '" target="_blank" rel="noopener" aria-label="' + SOCIAL_LABELS[k] + '" title="' + SOCIAL_LABELS[k] + '">' + SOCIAL_ICONS[k] + '</a>'
      ).join('') + '</div>' +
      '<p class="sub">' + esc(t('pub_follow', { name: meta.photographer_name })) + '</p></div>';
  }

  function pubBannerHtml() {
    // Pixells-style join banner: a photo mosaic of REAL session photos
    // (Unsplash, lazy + onerror fallback to the gradient tile) with a
    // centered card on top and small floating icons scattered over it.
    let tiles = '';
    for (let i = 0; i < 24; i++) {
      const tall = i % 5 === 2 ? ' tall' : '';
      tiles += '<div class="join-tile t' + ((i % 4) + 1) + tall + '">' + sessionImg(UNSPLASH_IDS[i % UNSPLASH_IDS.length], 400, '') + '</div>';
    }
    return '<div class="join-banner">' +
      '<div class="join-mosaic">' + tiles + '</div>' +
      '<div class="join-mosaic-veil"></div>' +
      '<div class="join-card">' +
        '<h2>' + esc(t('pub_join_title')) + '</h2>' +
        '<p>' + esc(t('pub_join_sub')) + '</p>' +
        '<a class="btn hero-cta" href="#/signup">' + esc(t('pub_join_btn')) + '</a></div>' +
      '<span class="join-float-icon" style="top:12%;inset-inline-start:8%">📷</span>' +
      '<span class="join-float-icon" style="top:64%;inset-inline-start:14%">❤️</span>' +
      '<span class="join-float-icon" style="top:18%;inset-inline-end:10%">⭐</span>' +
      '<span class="join-float-icon" style="top:70%;inset-inline-end:8%">🎞️</span>' +
    '</div>';
  }

  async function renderPublicGallery(code) {
    view.innerHTML = '<p class="hint" style="text-align:center">جارٍ التحميل…</p>';
    let meta;
    try {
      meta = await api('/api/g/' + code);
    } catch (err) {
      view.innerHTML = '<div class="pub"><h1>المعرض غير موجود</h1><p class="by">' + esc(err.message) + '</p><p><a href="#/">شوتك — الرئيسية</a></p></div>';
      return;
    }
    const coupleTitle = coupleNames(meta);
    const heroSub = t('pub_hero_sub', { n: meta.fileCount, date: fmtDate(meta.expires_at) });
    const titleLatin = isLatinTitle(coupleTitle);
    const eyebrowLatin = isLatinTitle(meta.photographer_name || 'شوتك');
    view.innerHTML =
      '<div class="pub">' +
        '<section class="pub-hero">' +
          '<div class="pub-hero-photo" id="pub-hero-photo">' +
            (meta.logo_url ? '<img src="' + esc(meta.logo_url) + '" alt="">' : '<span class="pub-hero-plane">✈️</span>') +
          '</div>' +
          '<div class="pub-hero-panel">' +
            '<div class="pub-hero-frame">' +
              (meta.logo_url ? '<img class="pub-hero-logo" src="' + esc(meta.logo_url) + '" alt="شعار ' + esc(meta.photographer_name) + '">' : '') +
              '<div class="pub-hero-eyebrow' + (eyebrowLatin ? ' latin' : '') + '">' + esc(meta.photographer_name || 'شوتك') + '</div>' +
              '<h1 class="pub-hero-title' + (titleLatin ? ' pub-hero-title-latin' : '') + '" style="font-family:' + esc(coverFontFamily(meta.cover_font)) + '">' + esc(coupleTitle) + '</h1>' +
              '<p class="pub-hero-sub">' + esc(heroSub) + '</p>' +
            '</div>' +
          '</div>' +
          '<button class="pub-hero-scroll" type="button" aria-label="انزل للصور">⌄</button>' +
        '</section>' +
        '<div class="card lock" id="pub-lock"><h2>' + esc(t('pub_unlock_title')) + '</h2><p class="sub">' + esc(t('pub_unlock_sub')) + '</p>' +
          '<form id="f-unlock"><label>' + esc(t('pub_unlock_label')) + '<input type="password" name="password" required></label>' +
          '<p class="err" id="e-unlock"></p><button class="btn accent" type="submit">' + esc(t('pub_unlock_btn')) + '</button></form></div>' +
        '<div id="pub-files"></div>' +
        '<div id="reviews-wrap"></div>' +
        '<div id="testi-wrap"></div>' +
        '<div id="pub-social">' + pubSocialHtml(meta) + '</div>' +
        '<div id="pub-banner">' + pubBannerHtml() + '</div>' +
      '</div>';

    // Scroll-down arrow at the bottom of the cover hero.
    const scrollBtn = document.querySelector('.pub-hero-scroll');
    if (scrollBtn) scrollBtn.onclick = () => { const el = document.getElementById('pub-files'); if (el) el.scrollIntoView({ behavior: 'smooth' }); };

    // An unlocked session survives a language switch (route re-render).
    if (pub && pub.code === code) showUnlockedPub();

    document.getElementById('f-unlock').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-unlock');
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + code + '/unlock', { method: 'POST', body: JSON.stringify({ password: fd.get('password'), client_ref: getClientRef() }) });
        pub = {
          code, token: d.token, files: d.files || [], favs: new Set(), favOnly: false,
          picks: new Set(), pickOnly: false, albumLimit: d.album_pick_limit ?? null,
          myTesti: null, testiEdit: false, testiRating: 0, coverId: d.cover_file_id ?? null, meta,
        };
        try {
          const mine = await api('/api/g/' + code + '/favorites?token=' + encodeURIComponent(pub.token) + '&client_ref=' + encodeURIComponent(getClientRef()));
          pub.favs = new Set((mine.favorites || []).map(Number));
        } catch {}
        try {
          const minePicks = await api('/api/g/' + code + '/album-picks?token=' + encodeURIComponent(pub.token) + '&client_ref=' + encodeURIComponent(getClientRef()));
          pub.picks = new Set((minePicks.picks || []).map(Number));
          if (minePicks.limit !== undefined) pub.albumLimit = minePicks.limit;
        } catch {}
        showUnlockedPub();
      } catch (err) { errEl.textContent = err.message; }
    };
  }

  // The unlocked public view: cover hero photo, masonry grid, reviews,
  // opinion box. Reads the module-level `pub` session.
  function showUnlockedPub() {
    if (!pub) return;
    const lock = document.getElementById('pub-lock');
    if (lock) lock.style.display = 'none';
    // Cover hero: the photo the photographer picked, else the first one.
    const hero = document.getElementById('pub-hero-photo');
    if (hero) {
      const cover = pub.files.find((f) => f.id === Number(pub.coverId)) || pub.files[0];
      if (cover) hero.innerHTML = '<img src="' + esc(cover.url) + '" alt="' + esc(cover.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(cover.url + '&direct=1') + '">';
    }
    renderPubFiles();
    loadTestimonialBox();
    loadReviews();
  }

  function pubFilesHtml() {
    // Album-pick filter takes precedence over the favorites filter; the
    // two chips are mutually exclusive (toggling one turns the other off).
    const shown = pub.pickOnly ? pub.files.filter((f) => pub.picks.has(f.id))
      : pub.favOnly ? pub.files.filter((f) => pub.favs.has(f.id)) : pub.files;
    const grid = shown.length
      ? '<div class="pubgrid">' + shown.map((f) => {
          const on = pub.favs.has(f.id);
          const picked = pub.picks.has(f.id);
          const directUrl = f.url + '&direct=1';
          return '<div class="file"><div class="ph">' +
            '<img loading="lazy" src="' + esc(f.url) + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(directUrl) + '">' +
            '<a class="corner-btn tr" href="' + esc(f.url) + '" download="' + esc(f.filename) + '" aria-label="تحميل الصورة">' + ICO_DOWN + '</a>' +
            '<button class="corner-btn tl pick-btn' + (picked ? ' on' : '') + '" data-pick="' + f.id + '" type="button" aria-label="اختيار للألبوم">✓</button>' +
            '<button class="corner-btn bl fav-btn' + (on ? ' on' : '') + '" data-fav="' + f.id + '" type="button" aria-label="مفضلة">' + (on ? '❤️' : '🤍') + '</button>' +
            '</div></div>';
        }).join('') + '</div>'
      : '<div class="empty">' + esc(pub.pickOnly ? t('pub_no_picks') : t('pub_no_favs')) + '</div>';
    return '<div class="zipbar"><a class="btn accent" href="/api/g/' + esc(pub.code) + '/zip?token=' + encodeURIComponent(pub.token) + '">' + esc(t('pub_zip', { n: pub.files.length })) + '</a></div>' +
      '<div class="favbar"><button class="btn ghost sm fav-chip' + (pub.favOnly ? ' active' : '') + '" id="fav-filter" type="button">' + esc(t('pub_favs', { n: pub.favs.size })) + '</button>' +
      '<button class="btn ghost sm fav-chip' + (pub.pickOnly ? ' active' : '') + '" id="pick-filter" type="button">' + esc(t('pub_album_filter', { n: pub.picks.size })) + '</button>' +
      '<span class="album-counter">' + esc(t('pub_album_counter', { n: pub.picks.size, limit: pub.albumLimit == null ? '∞' : pub.albumLimit })) + '</span></div>' +
      grid;
  }

  function renderPubFiles() {
    const wrap = document.getElementById('pub-files');
    if (!wrap || !pub) return;
    wrap.innerHTML = pubFilesHtml();
    document.getElementById('fav-filter').onclick = () => { pub.favOnly = !pub.favOnly; pub.pickOnly = false; renderPubFiles(); };
    document.getElementById('pick-filter').onclick = () => { pub.pickOnly = !pub.pickOnly; pub.favOnly = false; renderPubFiles(); };
    // Live counter + album chip text (updated on every pick toggle
    // without a full re-render).
    function updateAlbumUi() {
      const chip = document.getElementById('pick-filter');
      if (chip) chip.textContent = t('pub_album_filter', { n: pub.picks.size });
      const counter = document.querySelector('.album-counter');
      if (counter) counter.textContent = t('pub_album_counter', { n: pub.picks.size, limit: pub.albumLimit == null ? '∞' : pub.albumLimit });
    }
    wrap.querySelectorAll('[data-pick]').forEach((b) => {
      b.onclick = async () => {
        const fid = Number(b.getAttribute('data-pick'));
        const wasOn = pub.picks.has(fid);
        // Optimistic: flip now, confirm with the server, revert on failure.
        if (wasOn) pub.picks.delete(fid); else pub.picks.add(fid);
        b.classList.toggle('on', !wasOn);
        updateAlbumUi();
        try {
          const d = await api('/api/g/' + pub.code + '/album-picks?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ file_id: fid, client_ref: getClientRef() }) });
          if (d.limit !== undefined) pub.albumLimit = d.limit;
          updateAlbumUi();
        } catch (err) {
          if (wasOn) pub.picks.add(fid); else pub.picks.delete(fid);
          b.classList.toggle('on', wasOn);
          updateAlbumUi();
          toast(String(err.message || '').includes('album limit') && pub.albumLimit != null
            ? t('pub_album_limit', { n: pub.albumLimit })
            : err.message);
          return;
        }
        if (pub.pickOnly) renderPubFiles();
      };
    });
    wrap.querySelectorAll('[data-fav]').forEach((b) => {
      b.onclick = async () => {
        const fid = Number(b.getAttribute('data-fav'));
        const wasOn = pub.favs.has(fid);
        // Optimistic: flip now, confirm with the server, revert on failure.
        if (wasOn) pub.favs.delete(fid); else pub.favs.add(fid);
        b.classList.toggle('on', !wasOn);
        b.textContent = !wasOn ? '❤️' : '🤍';
        const chip = document.getElementById('fav-filter');
        if (chip) chip.textContent = t('pub_favs', { n: pub.favs.size });
        try {
          await api('/api/g/' + pub.code + '/favorites?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ file_id: fid, client_ref: getClientRef() }) });
        } catch (err) {
          if (wasOn) pub.favs.add(fid); else pub.favs.delete(fid);
          b.classList.toggle('on', wasOn);
          b.textContent = wasOn ? '❤️' : '🤍';
          const chip2 = document.getElementById('fav-filter');
          if (chip2) chip2.textContent = t('pub_favs', { n: pub.favs.size });
          toast(err.message);
          return;
        }
        if (pub.favOnly) renderPubFiles();
      };
    });
  }

  async function loadTestimonialBox() {
    const wrap = document.getElementById('testi-wrap');
    if (!wrap || !pub) return;
    try {
      const d = await api('/api/g/' + pub.code + '/testimonials?token=' + encodeURIComponent(pub.token) + '&client_ref=' + encodeURIComponent(getClientRef()));
      pub.myTesti = d.testimonial || null;
    } catch { pub.myTesti = null; }
    renderTestiBox();
  }

  function renderTestiBox() {
    const wrap = document.getElementById('testi-wrap');
    if (!wrap || !pub) return;
    if (pub.myTesti && !pub.testiEdit) {
      wrap.innerHTML = '<div class="card testi-box"><h2>' + esc(t('pub_opinion_thanks')) + '</h2>' +
        (pub.myTesti.rating ? '<div class="stars-shown">' + '★'.repeat(pub.myTesti.rating) + '☆'.repeat(5 - pub.myTesti.rating) + '</div>' : '') +
        '<p>“' + esc(pub.myTesti.text) + '”</p>' +
        '<button class="btn ghost sm" id="testi-edit" type="button">' + esc(t('pub_opinion_edit')) + '</button></div>';
      document.getElementById('testi-edit').onclick = () => { pub.testiEdit = true; pub.testiRating = pub.myTesti.rating || 0; renderTestiBox(); };
      return;
    }
    wrap.innerHTML = '<div class="card testi-box"><h2>' + esc(t('pub_opinion_title')) + '</h2><p class="sub">' + esc(t('pub_opinion_sub')) + '</p>' +
      '<label>' + esc(t('pub_opinion_name')) + '<input type="text" id="testi-name" maxlength="100" placeholder="' + esc(t('pub_opinion_name')) + '" value="' + esc(pub.myTesti?.client_name || '') + '"></label>' +
      '<label>' + esc(t('pub_opinion_text')) + '</label><div class="stars-pick" id="testi-stars">' +
        [1, 2, 3, 4, 5].map((n) => '<button type="button" data-star="' + n + '" class="' + (n <= pub.testiRating ? 'on' : '') + '">★</button>').join('') + '</div>' +
      '<label>' + esc(t('pub_opinion_text')) + '<textarea id="testi-text" rows="3" maxlength="500" placeholder="…">' + esc(pub.myTesti?.text || '') + '</textarea></label>' +
      '<p class="err" id="testi-err"></p>' +
      '<button class="btn accent" id="testi-send" type="button">' + esc(t('pub_opinion_send')) + '</button></div>';
    document.querySelectorAll('#testi-stars [data-star]').forEach((b) => {
      b.onclick = () => {
        pub.testiRating = Number(b.getAttribute('data-star'));
        document.querySelectorAll('#testi-stars [data-star]').forEach((x) => x.classList.toggle('on', Number(x.getAttribute('data-star')) <= pub.testiRating));
      };
    });
    document.getElementById('testi-send').onclick = async () => {
      const errEl = document.getElementById('testi-err');
      const text = document.getElementById('testi-text').value.trim();
      if (!text) { errEl.textContent = 'اكتب رأيك الأول'; return; }
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + pub.code + '/testimonials?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ name: document.getElementById('testi-name').value.trim(), rating: pub.testiRating || null, text, client_ref: getClientRef() }) });
        pub.myTesti = d.testimonial; pub.testiEdit = false;
        renderTestiBox();
        loadReviews();
        toast('شكراً لرأيك! ❤');
      } catch (err) { errEl.textContent = err.message; }
    };
  }

  // Public reviews under the grid: average stars + count + review cards
  // (newest first). Reuses the testimonials table — no new table.
  async function loadReviews() {
    const wrap = document.getElementById('reviews-wrap');
    if (!wrap || !pub) return;
    let data = { testimonials: [], average: null, count: 0 };
    try {
      data = await api('/api/g/' + pub.code + '/testimonials?token=' + encodeURIComponent(pub.token));
    } catch { /* reviews stay hidden on failure */ return; }
    const list = data.testimonials || [];
    if (!list.length) {
      wrap.innerHTML = '<div class="card section-card reviews"><h2>' + esc(t('pub_reviews_title')) + '</h2><p class="sub">' + esc(t('pub_reviews_empty')) + '</p></div>';
      return;
    }
    const avg = data.average != null ? data.average : null;
    const avgStars = avg != null ? '★'.repeat(Math.round(avg)) + '☆'.repeat(5 - Math.round(avg)) : '';
    const cards = list.map((x) => {
      const stars = '★'.repeat(x.rating || 0) + '☆'.repeat(5 - (x.rating || 0));
      return '<div class="review-card">' +
        '<div class="review-head"><span class="review-name">' + esc(x.client_name || 'عميل') + '</span>' +
        (x.rating ? '<span class="review-stars">' + stars + '</span>' : '') + '</div>' +
        '<p class="review-text">“' + esc(x.text) + '”</p>' +
        '<div class="review-date">' + esc(relTime(x.created_at)) + '</div></div>';
    }).join('');
    wrap.innerHTML = '<div class="card section-card reviews"><h2>' + esc(t('pub_reviews_title')) + '</h2>' +
      '<p class="reviews-avg">' + (avg != null
        ? '<span class="review-stars big">' + avgStars + '</span> <strong>' + avg + '</strong> · ' + esc(t('pub_reviews_count', { n: data.count }))
        : esc(t('pub_reviews_none'))) + '</p>' +
      '<div class="reviews-list">' + cards + '</div></div>';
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
    if (parts[0] === 'examples') {
      if (parts[1]) renderExampleDemo(parts[1]); else renderExamples();
      return;
    }
    if (parts[0] === 'contact') {
      renderContact();
      return;
    }
    if (parts[0] === 'signup') {
      renderLanding(true);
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
  bindNavToggle();
  loadMe().then(route);
})();
