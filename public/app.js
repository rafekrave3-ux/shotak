// Shotak — single-page app (Arabic RTL by default, English toggle).
// Hash routes: #/ (landing or dashboard), #/dashboard, #/gallery/:id,
// #/settings, #/admin (owner only), #/examples, #/contact, #/signup, #/g/:code (public client page).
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
  const COVER_FONTS = ['Playfair Display', 'Cormorant Garamond', 'Great Vibes', 'Marcellus', 'Cinzel', 'EB Garamond', 'Libre Baskerville', 'Montserrat', 'Libre Caslon Text', 'Archivo Narrow', 'Bebas Neue', 'Forum', 'Poppins'];
  const DEFAULT_COVER_FONT = 'Playfair Display';
  // Cover styles (Pixells design tab): 12 styles for the public hero.
  // Same allowlist as the server; the label key comes from I18N.
  const COVER_STYLES = [
    { id: 'simple', label: 'cs_simple' }, { id: 'middle', label: 'cs_middle' },
    { id: 'classic', label: 'cs_classic' }, { id: 'story', label: 'cs_story' },
    { id: 'line', label: 'cs_line' }, { id: 'frame', label: 'cs_frame' },
    { id: 'magazine', label: 'cs_magazine' }, { id: 'divider', label: 'cs_divider' },
    { id: 'borders', label: 'cs_borders' }, { id: 'print', label: 'cs_print' },
    { id: 'no-cover', label: 'cs_nocover' }, { id: 'classic2', label: 'cs_classic2' },
  ];
  const DEFAULT_COVER_STYLE = 'classic';
  // Gallery themes: named palettes (bg / surface / ink / accent) — the
  // same values as the server; the public gallery applies them live via
  // CSS vars on the .pub root.
  const THEMES = {
    cream: { bg: '#f7f2ea', surface: '#fdfaf3', ink: '#2b2118', accent: '#b08d57' },
    ink: { bg: '#2b2118', surface: '#3a2d20', ink: '#f7f2ea', accent: '#c9a86f' },
    sage: { bg: '#eef0e6', surface: '#f8f9f2', ink: '#2c3325', accent: '#7d8b6a' },
    blush: { bg: '#f9efe9', surface: '#fdf8f3', ink: '#3d2723', accent: '#b76e5a' },
    slate: { bg: '#e9edf1', surface: '#f6f8fa', ink: '#232c33', accent: '#5b7a99' },
    sand: { bg: '#f1e8d8', surface: '#faf5ea', ink: '#33291c', accent: '#a9803e' },
    rose: { bg: '#f7ecec', surface: '#fdf6f6', ink: '#3a2326', accent: '#a85d6e' },
    forest: { bg: '#e9efe7', surface: '#f4f7f2', ink: '#22301f', accent: '#4f7a4a' },
    ocean: { bg: '#e6eef4', surface: '#f2f7fa', ink: '#1e2c38', accent: '#3f7ea6' },
    plum: { bg: '#f0e9f0', surface: '#f8f3f8', ink: '#2e2230', accent: '#7a5a8a' },
    amber: { bg: '#f8f0dd', surface: '#fdf8ec', ink: '#33270f', accent: '#b07d2a' },
    charcoal: { bg: '#e8e8e8', surface: '#f5f5f5', ink: '#1c1c1c', accent: '#6b6b6b' },
  };
  const THEME_ORDER = ['cream', 'ink', 'sage', 'blush', 'slate', 'sand', 'rose', 'forest', 'ocean', 'plum', 'amber', 'charcoal'];
  const DEFAULT_THEME = 'cream';
  function themeVars(themeId) {
    const th = THEMES[themeId] || THEMES[DEFAULT_THEME];
    return '--pub-bg:' + th.bg + ';--pub-surface:' + th.surface + ';--pub-ink:' + th.ink + ';--pub-accent:' + th.accent + ';';
  }
  // Grid styles (Pixells design tab): direction + tile size + spacing.
  const GRID_DIRECTIONS = ['vertical', 'horizontal'];
  const GRID_SIZES = ['large', 'normal', 'very-small'];
  const GRID_SPACINGS = ['small', 'medium', 'large', 'very-large'];
  const DEFAULT_GRID_STYLE = { direction: 'vertical', size: 'normal', spacing: 'medium' };
  const GRID_GAPS = { small: '4px', medium: '8px', large: '16px', 'very-large': '28px' };
  function cleanGridStyleLocal(v) {
    if (!v || typeof v !== 'object') return { ...DEFAULT_GRID_STYLE };
    return {
      direction: GRID_DIRECTIONS.includes(v.direction) ? v.direction : 'vertical',
      size: GRID_SIZES.includes(v.size) ? v.size : 'normal',
      spacing: GRID_SPACINGS.includes(v.spacing) ? v.spacing : 'medium',
    };
  }
  // AI colors: the 7 dominant-color buckets the owner scan assigns per
  // photo (same keys the server stores in ai_index.colors).
  const FACE_COLORS = ['gray', 'orange', 'yellow', 'green', 'blue', 'bw', 'black'];
  const MAX_SNIPPETS = 6;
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
  // The big-names cover stacks the couple on separate lines: "Sara" /
  // "&" / "Ahmed" (the "&" is always the separator — see coupleNames).
  // A plain gallery title has no separator and stays on one line.
  function heroTitleLines(title) {
    const s = String(title || '');
    const i = s.indexOf(' & ');
    if (i < 0) return [s];
    return [s.slice(0, i), '&', s.slice(i + 3)];
  }
  // Wide letter-spacing suits Latin serif names (like the Pixells cover);
  // Arabic script must never be letter-spaced (it breaks the joining).
  function isLatinTitle(s) { return /^[\x00-\x7F\s&'’.,-]+$/.test(String(s || '')); }

  let me = null; // {id, name, email, logo_url, social_links, isAdmin}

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
  // Grid thumbnails: the same file endpoint with ?thumb=1 serves a small
  // cached JPEG (~800px) instead of the full original, so grids load in
  // seconds. Full originals are still used for open/download.
  function ownerThumbUrl(gid, fid) {
    return '/api/galleries/' + gid + '/file/' + fid + '?thumb=1&token=' + encodeURIComponent(getToken() || '');
  }

  // Icon-only overlay buttons: inline SVG glyphs, no text labels —
  // download is a small circle with a down-arrow, delete a circle
  // with a trash icon; the heart stays a glyph.
  const ICO_DOWN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v14"/><path d="M6 12l6 6 6-6"/></svg>';
  const ICO_TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
  const ICO_MOVE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';

  // ---- bilingual UI (the whole app) ----
  // Small dictionary for every UI string in the app. User content
  // (gallery titles, reviews, names) is never translated — it stays
  // exactly as written. Default Arabic; the choice persists in
  // localStorage and flips the page direction (RTL/LTR).
  const I18N = {
    ar: {
      nav_home: 'الرئيسية', nav_examples: 'أمثلة', nav_contact: 'تواصل معانا',
      nav_galleries: 'معارضي', nav_settings: 'الإعدادات',
      nav_logout: 'تسجيل الخروج',
      hero_title: 'سلّم صورك <em>لعملائك</em> بسهولة',
      hero_sub: 'جلسة التصوير توصل لعميلك بلينك وباسورد، بسرعة وبدون وجع دماغ.',
      hero_cta: 'يلا نبدأ',
      feat_title: 'مميزات شوتك',
      feat_quality: 'جودة كاملة', feat_quality_d: 'الصور الأصلية بتتحفظ زي ما هي، من غير أي ضغط يقلل جودتها.',
      feat_lock: 'لينك وباسوورد', feat_lock_d: 'كل معرض ليه لينك خاص وباسوورد — العميل بس اللي يقدر يشوف صوره.',
      feat_logo: 'شعارك على الصفحة', feat_logo_d: 'صفحة التحميل بتظهر بشعارك واسمك — العميل يحس إن ده شغلك.',
      feat_expiry: 'مدة تناسبك', feat_expiry_d: 'اختار المعرض يفضل ٧ أيام أو ٣٠ أو ٩٠ يوم — على حسب اتفاقك مع العميل.',
      show_title: 'شوف معرضك زي ما عميلك هيشوفه',
      deck_prev: 'السابق', deck_next: 'التالي', deck_slide: 'الشريحة',
      how_title: 'إزاي شوتك بيشتغل؟', how_sub: 'تلات خطوات وبس — من غير وجع دماغ.',
      how_1_t: 'ارفع الصور', how_1_d: 'ارفع لحد ٢٠٠ صورة في المرة، بجودتها الأصلية كاملة.',
      how_2_t: 'ابعت اللينك والباسورد', how_2_d: 'كل معرض ليه لينك خاص وباسورد — ابعته لعميلك على واتساب.',
      how_3_t: 'عميلك يحمّل بجودة كاملة', how_3_d: 'العميل يشوف الصور ويحمّلها كلها ZIP، من غير ما يعمل حساب.',
      why_title: 'ليه شوتك؟', why_sub: 'تطوّر تسليم الصور عبر السنين.',
      why_t1_t: 'أقراص DVD', why_t1_d: 'تستلم صورك على أسطوانة',
      why_t2_t: 'فلاشة USB', why_t2_d: 'تنقلها على فلاشة',
      why_t3_t: 'Dropbox', why_t3_d: 'ترفعها على السحابة',
      why_t4_t: 'WeTransfer', why_t4_d: 'تبعتها بلينك بينتهي',
      why_t5_t: 'Google Drive', why_t5_d: 'مجلدات وأذونات',
      why_t6_t: 'Shotak', why_t6_d: 'التسليم الرقمي: لينك وباسورد، جودة كاملة، من غير حساب',
      why_today: 'اليوم',
      testi_title: 'قالوا عن شوتك', testi_anon: 'عميل',
      faq_title: 'أسئلة شائعة',
      faq_free_q: 'هل شوتك مجاني؟', faq_free_a: 'أيوه، شوتك مجاني — اعمل حساب وارفع معارضك من غير أي اشتراك.',
      faq_long_q: 'المعرض بيفضل قد إيه؟', faq_long_a: 'وانت بتعمل المعرض بتختار ٧ أو ٣٠ أو ٩٠ يوم، وبعدها المعرض بيتمسح لوحده من غير ما تعمل حاجة.',
      faq_qual_q: 'الصور بتوصل بجودتها الأصلية؟', faq_qual_a: 'أيوه، الصور بتتحفظ زي ما هي من غير أي ضغط، والعميل بيحمّلها بجودتها الكاملة.',
      faq_pass_q: 'العميل محتاج حساب عشان يشوف الصور؟', faq_pass_a: 'لأ، العميل بيفتح اللينك ويدخل الباسورد وبس — من غير حساب ولا تحميل تطبيق.',
      faq_up_q: 'أقدر أرفع كام صورة؟', faq_up_a: 'لحد ٢٠٠ صورة في المرة الواحدة، وكل صورة لحد ٢٥ ميجا.',
      cta_title: 'ابدأ مجاناً', cta_sub: 'اعمل حسابك دلوقتي وسلّم أول معرض لعميلك النهاردة.', cta_btn: 'اعمل حسابك مجاناً',
      stats_galleries: 'معرض', stats_photos: 'صورة تم تسليمها',
      nav_cta: 'ابدأ مجاناً',
      signup_title: 'حساب جديد', signup_sub: 'اعمل حسابك كمصور في أقل من دقيقة.',
      signin_title: 'تسجيل الدخول', signin_sub: 'عندك حساب؟ ادخل على معارضك.', auth_close: 'إغلاق',
      signup_btn: 'إنشاء الحساب', signin_btn: 'دخول',
      label_name: 'الاسم', label_email: 'الإيميل', label_password: 'كلمة السر',
      pub_photos: 'صورة', pub_by: 'تصوير: {name} · {n} صورة · متاح لحد {date}',
      pub_unlock_title: 'ادخل باسوورد المعرض', pub_unlock_sub: 'الباسوورد اللي المصور بعتهولك مع اللينك.',
      pub_unlock_btn: 'فتح الصور', pub_unlock_label: 'الباسوورد',
      pub_zip: 'تحميل الكل ZIP ({n} صورة)',
      pub_nozip: 'تحميل بدون ضغط ({n} صورة)',
      pub_zip_preparing: 'جارٍ تجهيز الـ ZIP…',
      pub_nozip_progress: 'بنحمّل صورة {done} من {total}',
      pub_nozip_done: 'تم تحميل {n} صورة',
      pub_zip_progress: 'بنجهز ملف التحميل… صورة {done} من {total}',
      pub_zip_done: 'تم تحميل {n} صورة في ملف واحد',
      pub_zip_fail: 'تعذّر تجهيز ملف التحميل — جرّب تاني',
      pub_zip_lib_fail: 'تعذّر تحميل مكتبة الضغط — جرّب تاني',
      pub_nozip_more: 'كمّل تحميل باقي الصور ({n} متبقية)',
      pub_favs: 'المفضلة ❤ ({n})', pub_no_favs: 'مفيش صور مفضلة لسه — دوس على القلب 🤍 على أي صورة تعجبك.',
      pub_no_photos: 'لسه مفيش صور في المعرض ده.', pub_no_match: 'مفيش صور مطابقة للفلتر ده.',
      pub_album_counter: 'صور الألبوم: {n} / {limit}',
      pub_album_filter: 'صور الألبوم ✓ ({n})',
      pub_no_picks: 'مفيش صور مختارة للألبوم لسه — دوس على علامة ✓ على أي صورة عايزها في الألبوم.',
      pub_album_limit: 'وصلت للحد الأقصى ({n} صورة)',
      pub_album_limit_bad: 'حد صور الألبوم لازم يكون من ١ لـ ٥٠٠ (أو فاضي من غير حد)',
      face_btn: 'الوجوه 👥', face_analyzing: 'جارٍ تحليل الوجوه…',
      face_progress: 'حلّل {done} من {total} صورة',
      face_none: 'مفيش وشوش اتلاقت في الصور دي',
      face_all: 'الكل', face_cancel: 'إلغاء',
      face_note: 'التحليل بيحصل على جهازك، ومفيش صور بتترفع.',
      face_fail: 'تعذّر تحليل الوجوه — حاول تاني',
      face_photos: '{n} صورة',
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
      testi_star: 'تقييم {n} نجوم',
      pub_reviews_title: 'آراء العملاء', pub_reviews_empty: 'لسه مفيش آراء — كون أول واحد يكتب رأيه.',
      pub_reviews_count: '{n} رأي', pub_reviews_none: 'لسه مفيش تقييم',
      pub_social_title: 'تابع المصور', pub_follow: 'تابع {name}',
      pub_join_title: 'انضم إلى أفضل المصورين الذين يبنون معارض مذهلة',
      pub_join_sub: 'ابدأ مجانًا — من غير أي اشتراك.',
      pub_join_btn: 'ابدأ الآن',
      pub_hero_sub: '{n} صورة · متاح لحد {date}',
      pub_cover_label: 'معرض الزفاف', pub_cover_cta: 'ادخل الباسوورد',
      ex_title: 'أمثلة', ex_sub: 'شوف شكل معرض Shotak عند العميل — غلاف، شبكة صور، مفضلة، وآراء.',
      ex_wedding: 'فرح', ex_wedding_d: 'معرض فرح كامل: غلاف بصورة العرسان، شبكة صور متعرجة، والضيوف يعلّموا على صورهم المفضلة بالقلب.',
      ex_portrait: 'بورتريه', ex_portrait_d: 'جلسة بورتريه: صور بجودتها الكاملة، تحميل فردي أو ZIP، ورأي العميل بيظهر تحت المعرض.',
      ex_event: 'مناسبة', ex_event_d: 'حفلة أو مناسبة: مئات الصور في معرض واحد، والعميل يلاقي صوره بسرعة من غير ما يدوّر.',
      ct_title: 'تواصل معانا', ct_sub: 'عندك سؤال أو اقتراح؟ ابعتلنا رسالة وهنرد عليك.',
      ct_name: 'الاسم', ct_email: 'الإيميل', ct_msg: 'رسالتك', ct_send: 'إرسال الرسالة',
      ct_sent: 'وصلت رسالتك! شكراً — هنرد عليك قريب.', ct_again: 'ابعت رسالة تانية',
      ft_tag: 'Shotak — سلّم صورك لعملائك بسهولة',
      ft_about: 'عن Shotak', ft_privacy: 'الخصوصية', ft_terms: 'الشروط',
      // document + generic
      doc_title: 'Shotak — سلّم صورك لعملائك بسهولة',
      doc_desc: 'Shotak — موقع تسليم الصور للمصورين: جلسة التصوير توصل لعميلك بلينك وباسورد، بسرعة وبدون وجع دماغ. الصور الأصلية بجودتها الكاملة.',
      brand: 'Shotak', nav_menu: 'القائمة',
      loading: 'جارٍ التحميل…', delete_btn: 'حذف', copied: 'تم النسخ',
      err_http: 'خطأ {status}',
      // relative time + file sizes
      rel_now: 'الآن', rel_min: 'منذ {n} دقيقة', rel_hour: 'منذ {n} ساعة',
      rel_yesterday: 'أمس', rel_days: 'منذ {n} أيام',
      size_mb: ' م.ب', size_kb: ' ك.ب', size_b: ' بايت',
      // social sign-in
      soc_google: 'دخول بجوجل', soc_facebook: 'دخول بفيسبوك', soc_or: 'أو',
      ph_password_min: '٨ أحرف على الأقل',
      // examples demo
      ex_demo_badge: 'معرض تجريبي — مثال توضيحي', scroll_photos: 'انزل للصور',
      ex_rev_sara_1: 'أحلى صور فرح شفتها — كل صورة أحلى من اللي قبلها.',
      ex_rev_sara_2: 'التحميل كان سريع والجودة ممتازة.',
      ex_rev_emma: 'الصور أحلى من الخيال — كل مرة بنفتح المعرض بنعيش يومنا من تاني.',
      ex_rev_james: 'التحميل كان سهل وشاركنا الصور مع العيلة كلها.',
      ex_rev_nour: 'المعرض شكله أنيق أوي — زي المجلة.',
      ex_kind_wedding: 'فرح', ex_kind_engagement: 'خطوبة',
      ex_sec_ceremony: 'المراسم', ex_sec_photoshoot: 'جلسة تصوير', ex_sec_engagement: 'الخطوبة',
      // dashboard
      dash_title: 'المعارض',
      dash_photos: '{n} صورة', dash_expires: 'ينتهي {date}',
      badge_expired: 'منتهي', badge_active: 'نشط',
      copy_link: 'نسخ اللينك', open_gallery: 'فتح المعرض',
      gal_tab: 'المعارض',
      gal_search_ph: 'بحث',
      gal_filter_event: 'تاريخ الحدث',
      gal_filter_status: 'الحالة',
      gal_status_all: 'الكل', gal_status_active: 'نشط', gal_status_expired: 'منتهي',
      gal_sort_newest: 'الأحدث', gal_sort_oldest: 'الأقدم',
      gal_create_card: 'إنشاء معرض',
      gal_no_results: 'مفيش معارض مطابقة — جرّب كلمة أو فلتر تاني',
      gal_modal_title: 'معرض جديد',
      gal_modal_name: 'اسم المعرض',
      gal_modal_name_ph: 'مثال: زفاف أحمد وسارة',
      gal_modal_date: 'تاريخ المناسبة',
      gal_modal_date_bad: 'اختار تاريخ مناسبة صحيح',
      gal_cancel: 'إلغاء',
      gal_clear_date: 'مسح التاريخ',
      f_title: 'عنوان المعرض', f_groom: 'اسم العريس', f_bride: 'اسم العروسة',
      f_password: 'باسوورد العميل', f_duration: 'المدة',
      ph_title_ex: 'مثال: فرح أحمد وسارة', ph_groom_ex: 'اختياري — مثال: أحمد',
      ph_bride_ex: 'اختياري — مثال: سارة', ph_password_min4: '٤ أحرف على الأقل',
      dur_7: '٧ أيام', dur_30: '٣٠ يوم', dur_90: '٩٠ يوم',
      create_gallery: 'إنشاء المعرض',
      dash_empty: 'لسه مفيش معارض — اعمل أول معرض لجلسة تصوير من فوق 👆',
      dash_welcome: 'أهلاً بعودتك، {name}!',
      dash_welcome_sub: 'نظرة عامة على الاستوديو الخاص بك.',
      dash_qa_title: 'إجراءات سريعة',
      dash_qa_new: 'معرض جديد',
      dash_qa_new_d: 'اعمل معرض لجلسة تصوير جديدة',
      dash_qa_copy: 'نسخ لينك آخر معرض',
      dash_qa_copy_d: 'انسخ لينك أحدث معرض عندك',
      dash_qa_examples: 'شوف الأمثلة',
      dash_qa_examples_d: 'معارض تجريبية جاهزة',
      dash_qa_admin: 'لوحة الإدارة',
      dash_qa_admin_d: 'إحصائيات وتخزين وكل المعارض',
      dash_qa_settings: 'الإعدادات',
      dash_qa_settings_d: 'عدّل ملفك وشعارك',
      dash_perf_title: 'ملخص الأداء',
      dash_stat_active: 'المعارض النشطة',
      dash_stat_views: 'المشاهدات الشهرية',
      dash_storage_of: 'مستخدم من {total}',
      dash_upgrade: 'تفاصيل التخزين',
      dash_mb_unit: 'ميجابايت',
      dash_gb_unit: 'جيجابايت',
      dash_load_err: 'تعذّر تحميل المعارض — حدّث الصفحة وحاول تاني',
      dash_side_dash: 'لوحة التحكم',
      toast_gallery_created: 'تم إنشاء المعرض — انسخ لينكه وابعته للعميل',
      toast_gallery_created_copied: 'تم إنشاء المعرض — اللينك اتنسخ',
      toast_link_copied: 'اللينك اتنسخ — ابعته للعميل',
      confirm_del_gallery: 'تحذف المعرض ده نهائياً بكل صوره؟',
      toast_cloud_fail_gallery: 'تعذّر حذف بعض الصور من السحابة — ستُعاد المحاولة تلقائيًا',
      toast_gallery_deleted: 'تم حذف المعرض',
      // activity
      act_title: 'آخر النشاطات',
      act_empty: 'لا يوجد نشاط بعد — أول ما عميل يفتح معرض أو يحمّل صورة هتشوفه هنا.',
      act_today: 'اليوم ({n})',
      act_open: 'فتح معرض «{title}»',
      act_dl_photo: 'حمّل صورة من معرض «{title}»',
      act_dl_photo_named: 'حمّل صورة «{file}» من معرض «{title}»',
      act_zip: 'حمّل كل صور معرض «{title}» (ZIP)',
      // gallery detail
      back_galleries: '← رجوع للمعارض', copy_client_link: 'نسخ لينك العميل',
      up_title: 'رفع صور',
      up_sub: 'الصور بتتحفظ بجودتها الكاملة من غير ضغط، وبتترفع مباشرة للتخزين — ٤ صور في نفس الوقت، فالرفع أسرع بكتير. اختار لحد ٢٠٠ صورة في المرة (كل صورة لحد ٢٥ م.ب).',
      up_pick: 'اختار صور من جهازك',
      up_drop_hint: 'أو اسحب الصور هنا — لحد ٢٠٠ صورة في المرة',
      gd_details: 'بيانات المعرض',
      gd_details_sub: 'اسم العريس والعروسة بيظهروا كعنوان كبير على غلاف المعرض.',
      ph_optional: 'اختياري', save_details: 'حفظ البيانات',
      cover_title: 'صورة الغلاف',
      cover_sub: 'ارفع صورة خاصة للغلاف — هتظهر على غلاف المعرض بدل أول صورة في الألبوم. صورة واحدة بس، لحد ٢٥ م.ب.',
      font_title: 'خط اسم العرسان',
      font_sub: 'اختار خط عنوان الغلاف — كل خط معروض باسمه.',
      up_too_many: 'اختارت {n} صورة — الحد الأقصى {max} في المرة، هنرفع أول {max} بس',
      up_picked: 'اخترت {n} من {max}', up_preparing: 'جارٍ تجهيز الرفع…',
      up_start_fail: 'تعذّر بدء الرفع: {err}',
      up_progress: 'جارٍ رفع {done} / {total}',
      up_done_base: 'اترفع {n} من {total}', up_done_failed: ' — وفشل {n}',
      up_done_skipped: ' — وتخطينا {n}', up_failed_more: '…و {n} صورة تانية',
      up_confirm_fail: 'اترفعت الصور بس التأكيد فشل: {err}',
      toast_details_saved: 'تم حفظ بيانات المعرض', toast_font_changed: 'تم تغيير خط الغلاف',
      // favorites + testimonials (owner view)
      fav_title: 'اختيارات العملاء',
      fav_empty: 'لسه مفيش عميل اختار صور من المعرض ده — أول ما عميل يعلّم على صورة بالقلب هتشوفها هنا.',
      fav_sub: 'الصور اللي العملاء علّموا عليها كمفضلة في المعرض ده.',
      fav_client: 'عميل {i} — اختار {n} صورة',
      testi_empty: 'لسه مفيش آراء — أول ما عميل يكتب رأيه هيظهر هنا ككارت جاهز للستوري.',
      testi_sub: 'كروت جاهزة للستوري — حمّلها كصورة وانشرها عندك.',
      testi_copy: 'نسخ النص', testi_dl: 'تحميل كصورة',
      confirm_del_testi: 'تحذف الرأي ده؟', toast_testi_deleted: 'تم حذف الرأي',
      toast_testi_copied: 'تم نسخ الرأي', anon_client: 'عميل',
      toast_story_fail: 'تعذر إنشاء الصورة', toast_story_dl: 'تم تحميل كارت الستوري',
      err_upload_photo: 'تعذّر رفع الصورة', err_confirm_photo: 'تعذّر تأكيد رفع الصورة',
      // files + cover section
      files_empty: 'لسه مفيش صور في المعرض ده — ارفع أول صور من فوق 👆',
      aria_dl_photo: 'تحميل الصورة', aria_del_photo: 'حذف الصورة',
      aria_pick_album: 'اختيار للألبوم', aria_fav: 'مفضلة',
      confirm_del_photo: 'تحذف الصورة دي من المعرض؟',
      toast_cloud_fail_photo: 'تعذّر حذف الصورة من السحابة — ستُعاد المحاولة تلقائيًا',
      toast_photo_deleted: 'تم حذف الصورة',
      cover_now: 'الغلاف الحالي: {file}',
      cover_none: 'لسه مفيش صورة غلاف مخصصة — الغلاف الحالي أول صورة في المعرض.',
      cover_pick: 'اختار صورة الغلاف', cover_upload: 'ارفع صورة غلاف',
      cover_remove: 'إزالة الغلاف', cover_need_file: 'اختار صورة الأول',
      cover_need_image: 'اختار صورة (JPG أو PNG أو WebP)',
      cover_too_big: 'الصورة أكبر من ٢٥ م.ب',
      cover_uploading: 'جارٍ رفع صورة الغلاف…',
      cover_uploading_pct: 'جارٍ رفع صورة الغلاف… {pct}٪',
      toast_cover_set: 'تم تعيين صورة الغلاف',
      confirm_cover_remove: 'تشيل صورة الغلاف؟ هيرجع الغلاف لأول صورة في المعرض.',
      toast_cover_removed: 'تم إزالة صورة الغلاف',
      // gallery detail page (Pixells layout): top bar, toolbar, rail
      gd_back: 'رجوع للمعارض',
      gd_preview: 'معاينة',
      gd_status_published: 'منشور',
      gd_status_unpublished: 'غير منشور',
      gd_status_hint_unpub: 'الرابط العام مخفي لحد ما تنشر المعرض تاني.',
      gd_upload_files: 'رفع الملفات',
      gd_tile_size: 'تغيير حجم الصور',
      gd_filter: 'تصفية',
      gd_filter_all: 'الكل',
      gd_filter_fav: 'المفضلة',
      gd_filter_picks: 'مختارة للألبوم',
      gd_filter_cover: 'الغلاف',
      // gallery sections (Pixells "إضافة قسم")
      gd_add_section: 'إضافة قسم',
      gd_section_name: 'اسم القسم',
      gd_section_name_ph: 'مثال: التحضيرات',
      gd_section_create: 'إنشاء القسم',
      gd_section_rename_title: 'إعادة تسمية القسم',
      gd_section_rename: 'إعادة تسمية',
      gd_section_delete: 'حذف القسم',
      gd_section_uncategorized: 'بدون قسم',
      gd_section_upload_to: 'ارفع في:',
      gd_section_empty: 'لسه مفيش صور في القسم ده',
      gd_section_delete_confirm: 'تحذف القسم ده؟ الصور اللي فيه هتتنقل لـ "بدون قسم" ومش هتتمسح.',
      gd_section_created: 'تم إنشاء القسم',
      gd_section_renamed: 'تم تعديل اسم القسم',
      gd_section_deleted: 'تم حذف القسم — الصور اتنقلت لبدون قسم',
      gd_section_name_bad: 'اسم القسم لازم يكون من حرف لـ ١٠٠ حرف',
      gd_section_move: 'نقل إلى قسم',
      gd_section_moved: 'تم نقل الصورة إلى {section}',
      gd_rail_settings: 'الإعدادات',
      gd_rail_design: 'التصميم',
      gd_rail_analytics: 'التحليلات',
      gd_rail_sharing: 'المشاركة والخصوصية',
      gd_rail_downloads: 'التنزيلات',
      gd_rail_delete: 'حذف المعرض',
      gd_rail_password: 'باسوورد العميل',
      gd_rail_dl_zip: 'تحميل الكل (ZIP)',
      gd_rail_dl_nozip: 'تحميل بدون ضغط',
      gd_rail_stats_photos: 'الصور',
      gd_rail_stats_opens: 'الفتحات',
      gd_rail_stats_opens_month: 'فتحات الشهر',
      gd_rail_stats_downloads: 'التحميلات',
      gd_rail_stats_zips: 'تحميل الكل (ZIP)',
      gd_rail_stats_favs: 'المفضلة',
      gd_rail_stats_picks: 'اختيارات الألبوم',
      gd_rail_collapse: 'طي القائمة',
      gd_rail_cover_badge: 'الغلاف',
      gd_rail_no_cover: 'مفيش صورة غلاف',
      // Rail sub-pages (Pixells): menu + sharing / downloads / AI / design / analytics
      gd_menu_gallery: 'المعرض',
      gd_menu_sharing: 'المشاركة والخصوصية',
      gd_menu_downloads: 'التنزيلات',
      gd_menu_ai: 'البحث بالذكاء الاصطناعي',
      gd_menu_cover: 'نمط الغلاف',
      gd_menu_font: 'خط العرض',
      gd_menu_theme: 'السمة',
      gd_menu_grid: 'نمط الشبكة',
      gd_menu_views: 'المشاهدات',
      gd_menu_favorites: 'المفضلة',
      gd_menu_shares: 'المشاركات الفورية',
      sh_title: 'المشاركة والخصوصية',
      sh_link_title: 'رابط المعرض',
      sh_link_hint: 'شارك الرابط مع عملائك — يحتاجون كلمة المرور للدخول.',
      sh_settings_title: 'إعدادات المعرض',
      sh_show_gallery: 'المعرض ظاهر للعملاء',
      sh_show_gallery_hint: 'عند الإيقاف يختفي الرابط العام لحد ما تنشره تاني.',
      sh_show_date: 'عرض تاريخ المناسبة',
      sh_show_date_hint: 'يظهر التاريخ على غلاف المعرض للعملاء.',
      sh_save: 'حفظ',
      sh_passwords_title: 'كلمات المرور',
      sh_guest_pw: 'كلمة مرور الضيف',
      sh_guest_pw_hint: 'للضيوف: عرض فقط بدون تحميل.',
      sh_client_pw: 'كلمة مرور العميل',
      sh_client_pw_hint: 'للعميل: عرض وتحميل كامل.',
      sh_pw_new: 'كلمة المرور الجديدة',
      sh_pw_set: 'تعيين',
      sh_pw_change: 'تغيير',
      sh_pw_remove: 'إزالة',
      sh_pw_saved: 'تم تغيير كلمة المرور',
      sh_pw_removed: 'تمت إزالة كلمة المرور',
      sh_pw_short: 'كلمة المرور لازم تكون من ٤ لـ ٣٢ حرف',
      sh_snippets_title: 'معاينة قبل الدخول',
      sh_snippets: 'عرض مقتطفات',
      sh_snippets_hint: 'أظهر بضع صور قبل كلمة المرور.',
      sh_snippets_pick: 'اختار الصور من المعرض',
      sh_snippets_max: '٦ صور كحد أقصى',
      sh_snippets_full: 'وصلت للحد الأقصى — شيل صورة الأول',
      sh_saved: 'تم الحفظ',
      sh_extend_title: 'مدّ صلاحية المعرض', sh_extend_btn: 'مدّ الصلاحية',
      dl_title: 'التنزيلات',
      dl_allow: 'السماح بالتنزيل',
      dl_allow_hint: 'عند الإيقاف لا يستطيع أحد تحميل أي صورة.',
      dl_what: 'ماذا يستطيع الزوار تنزيله؟',
      dl_whole: 'المعرض كاملًا (ZIP)',
      dl_single: 'صور منفردة',
      dl_quality: 'جودة التحميل',
      dl_q_original: 'دقة عالية (الأصلية)',
      dl_q_1080: 'حجم الويب — 1080px',
      dl_q_2048: 'حجم الويب — 2048px',
      dl_pin_title: 'رقم التحميل السري (PIN)',
      dl_pin_enable: 'تفعيل رقم سري للتحميل',
      dl_pin_value: 'الرقم السري',
      dl_pin_regen: 'توليد رقم جديد',
      dl_pin_copy: 'نسخ الرقم',
      dl_pin_zip: 'الرقم مطلوب لتحميل المعرض كاملًا',
      dl_pin_single: 'الرقم مطلوب لتحميل صور منفردة',
      dl_pin_client: 'الرقم مطلوب من العميل أيضًا',
      dl_limit_title: 'حد التحميل',
      dl_limit_enable: 'تحديد عدد الصور المسموح تحميلها',
      dl_limit_label: 'الحد الأقصى (صورة)',
      dl_saved: 'تم حفظ إعدادات التنزيل',
      ai_title: 'البحث بالذكاء الاصطناعي',
      ai_enable: 'تفعيل البحث بالذكاء الاصطناعي',
      ai_enable_hint: 'يستطيع العملاء البحث عن صورهم بالوجه.',
      ai_face_login: 'الدخول ببصمة الوجه',
      ai_face_login_hint: 'يدخل الزائر بصورة سيلفي تطابق أحد الوجوه.',
      ai_scan_title: 'فحص الصور',
      ai_scan_btn: 'افحص الصور الآن',
      ai_scanning: 'جارٍ الفحص…',
      ai_scan_done: 'تم الفحص — الوجوه والألوان جاهزة',
      ai_scan_hint: 'الفحص يتم على جهازك — لا تُرفع أي صورة.',
      ai_scan_progress: 'فحص {done} من {total} صورة',
      ai_scan_empty: 'المعرض فاضي — ارفع صور الأول.',
      ai_faces_title: 'الوجوه المكتشفة',
      ai_faces_empty: 'لم يتم اكتشاف وجوه بعد — افحص الصور أولًا.',
      ai_colors_title: 'الألوان المكتشفة',
      ai_colors_empty: 'الألوان تظهر بعد الفحص.',
      ai_rep_title: 'اختر الصورة التمثيلية',
      ai_rep_hint: 'هذه الصورة هي التي يراها العملاء لهذا الوجه.',
      ai_rep_saved: 'تم اختيار الصورة التمثيلية',
      ai_color_gray: 'رمادي',
      ai_color_orange: 'برتقالي',
      ai_color_yellow: 'أصفر',
      ai_color_green: 'أخضر',
      ai_color_blue: 'أزرق',
      ai_color_bw: 'أبيض وأسود',
      ai_color_black: 'أسود',
      ai_photos: '{n} صورة',
      ds_preview: 'معاينة',
      ds_desktop: 'كمبيوتر',
      ds_mobile: 'موبايل',
      ds_cover_title: 'نمط الغلاف',
      ds_cover_pick: 'اختر صورة الغلاف',
      ds_cover_upload_new: 'أو ارفع صورة غلاف جديدة',
      ds_focal: 'نقطة التركيز',
      ds_focal_hint: 'اضغط على صورة الغلاف في المعاينة لتحديد نقطة التركيز.',
      ds_font_title: 'خط العرض',
      ds_font_hint: 'خط أسماء العرسان على الغلاف.',
      ds_theme_title: 'السمة',
      ds_theme_hint: 'الألوان تغيّر شكل المعرض كاملًا فورًا.',
      ds_theme_more: 'المزيد',
      ds_grid_title: 'نمط الشبكة',
      ds_grid_dir: 'الاتجاه',
      ds_grid_vertical: 'عمودي',
      ds_grid_horizontal: 'أفقي',
      ds_grid_size: 'الحجم',
      ds_grid_large: 'كبير',
      ds_grid_normal: 'عادي',
      ds_grid_tiny: 'صغير جدًا',
      ds_grid_spacing: 'التباعد',
      ds_grid_s: 'صغير',
      ds_grid_m: 'متوسط',
      ds_grid_l: 'كبير',
      ds_grid_xl: 'كبير جدًا',
      ds_saved: 'تم تطبيق التغيير',
      cs_simple: 'بسيط',
      cs_middle: 'وسط',
      cs_classic: 'كلاسيكي',
      cs_story: 'روائي',
      cs_line: 'خط',
      cs_frame: 'إطار',
      cs_magazine: 'مجلة',
      cs_divider: 'فاصل',
      cs_borders: 'حدود',
      cs_print: 'طباعة',
      cs_nocover: 'بدون غلاف',
      cs_classic2: 'كلاسيك',
      theme_cream: 'كريمي',
      theme_ink: 'حبر',
      theme_sage: 'ميرمية',
      theme_blush: 'وردي فاتح',
      theme_slate: 'رمادي مزرق',
      theme_sand: 'رملي',
      theme_rose: 'وردي',
      theme_forest: 'غابة',
      theme_ocean: 'محيط',
      theme_plum: 'برقوقي',
      theme_amber: 'كهرماني',
      theme_charcoal: 'فحمي',
      an_title: 'التقارير',
      an_visitors: 'الأشخاص الذين زاروا هذا المعرض',
      an_views: 'الزيارات',
      an_downloads: 'التنزيلات',
      an_favorites: 'المفضلة',
      an_shares: 'المشاركات',
      an_csv: 'تحميل CSV',
      an_empty: 'لا توجد بيانات بعد.',
      an_days: 'الفترة',
      an_all: 'الكل',
      an_col_date: 'التاريخ',
      an_col_what: 'ماذا',
      an_col_file: 'الصورة',
      an_col_client: 'الزائر',
      an_col_count: 'العدد',
      an_zip: 'المعرض كاملًا',
      an_single: 'صورة منفردة',
      pub_face_search: 'ابحث بصورتي',
      pub_face_login: 'ادخل ببصمة وجهك',
      pub_face_no_face: 'لم نجد وجهًا في الصورة — جرّب صورة أوضح',
      pub_face_no_match: 'لم نجد صورًا تطابق وجهك في هذا المعرض',
      pub_face_results: 'صورك',
      pub_face_clear: 'عرض الكل',
      pub_guest_note: 'التحميل متاح بكلمة مرور العميل',
      pub_pin_title: 'رقم التحميل السري',
      pub_pin_hint: 'أدخل الرقم السري للتحميل',
      pub_pin_wrong: 'الرقم السري غير صحيح',
      pub_pin_ok: 'تأكيد',
      pub_share: 'مشاركة',
      pub_shared: 'تم نسخ الرابط',
      pub_snippets_title: 'معاينة من المعرض',
      pub_dl_disabled: 'التنزيل مغلق لهذا المعرض',
      pub_dl_limit: 'وصلت لحد التحميل المسموح',
      land_me_title: 'الشرق الأوسط',
      land_me_sub: 'صُمم للمصورين العرب: واجهة عربية كاملة، وأسماء عرسان بالعربي، وروابط بأسمائهم.',
      land_me_1: 'واجهة عربية كاملة',
      land_me_2: 'أسماء العرسان على الغلاف والرابط',
      land_me_3: 'مصمم للمصورين في المنطقة',
      land_me_examples: 'شوف الأمثلة',
      land_timeline_title: 'تطوّر سير العمل',
      land_trusted_title: 'يثق بنا مصورون',
      land_trusted_prev: 'السابق', land_trusted_next: 'التالي',
      land_trusted_galleries: '{n} معرض',
      land_trusted_photos: '{n} صورة',
      land_demos_title: 'معارض تجريبية',
      land_demos_sub: 'جرّب بنفسك — هذه معارض حقيقية كما يراها العميل.',
      gd_published_toast: 'تم نشر المعرض — الرابط العام شغال دلوقتي',
      gd_unpublished_toast: 'المعرض بقى غير منشور — الرابط العام مخفي',
      gd_password_changed: 'تم تغيير باسوورد العميل',
      gd_password_bad: 'الباسوورد لازم يكون من ٤ لـ ٣٢ حرف',
      gal_status_unpublished: 'غير منشور',
      // settings
      set_sub: 'اسمك وشعارك — الشعار بيظهر على صفحة تحميل العميل.',
      set_save_name: 'حفظ الاسم', set_logo_title: 'الشعار',
      set_logo_sub: 'شعارك بيظهر كبير فوق صفحة تحميل العميل. صورة JPG أو PNG أو WebP لحد ٢ م.ب.',
      set_logo_now_alt: 'الشعار الحالي',
      set_logo_none: 'لسه مفيش شعار — ارفع شعارك وهيظهر لعملائك.',
      set_logo_pick: 'اختار صورة الشعار', set_logo_preview_alt: 'معاينة الشعار',
      set_save_logo: 'حفظ الشعار', set_social_title: 'روابط التواصل',
      set_social_sub: 'روابطك بتظهر تحت كل معرض من معارضك — العميل يقدر يتابعك منها. اكتب الرابط كامل أو اسم الحساب، وسيب اللي مش عايزه فاضي.',
      soc_instagram: 'إنستجرام', soc_facebook_label: 'فيسبوك', soc_tiktok: 'تيك توك',
      soc_whatsapp: 'واتساب', soc_website: 'الموقع',
      ph_instagram: 'instagram.com/اسمك أو @اسمك', ph_facebook: 'facebook.com/اسمك',
      ph_tiktok: 'tiktok.com/@اسمك', ph_whatsapp: 'رقمك أو wa.me/رقمك',
      ph_website: 'https://موقعك.com', set_save_social: 'حفظ الروابط',
      toast_social_saved: 'تم حفظ الروابط — هتظهر تحت معارضك',
      toast_name_saved: 'تم حفظ الاسم',
      toast_logo_saved: 'تم حفظ الشعار — هيظهر على صفحة العميل',
      // public gallery
      pub_not_found: 'المعرض غير موجود', pub_home_link: 'Shotak — الرئيسية',
      pub_expired_title: 'المعرض ده انتهت صلاحيته', pub_expired_text: 'المعرض ده انتهت صلاحيته ومبقاش متاح.',
      pub_logo_alt: 'شعار {name}',
      testi_need_text: 'اكتب رأيك الأول', toast_testi_thanks: 'شكراً لرأيك! ❤',
      // OAuth return errors
      oauth_not_configured: 'الدخول بالسوشيال مش متفعل لسه — استخدم الإيميل وكلمة السر',
      oauth_no_email: 'حساب فيسبوك ده مفيهوش إيميل — ضيف إيميل لحسابك وحاول تاني',
      oauth_bad_state: 'انتهت صلاحية محاولة الدخول — حاول تاني',
      oauth_bad_origin: 'الدخول بالسوشيال مش مسموح من العنوان ده',
      oauth_failed: 'الدخول بالسوشيال فشل — حاول تاني أو استخدم الإيميل',
      // owner admin panel
      nav_admin: 'لوحة الإدارة',
      adm_title: 'لوحة الإدارة',
      adm_sub: 'كل المستخدمين والمعارض والتخزين والرسائل في مكان واحد.',
      adm_denied: 'الصفحة دي لصاحب الموقع بس.',
      adm_denied_sub: 'لو انت صاحب الموقع، تأكد إن إيميل حسابك هو إيميل الإدمن.',
      adm_stat_users: 'مستخدمين', adm_stat_galleries: 'معارض', adm_stat_photos: 'صور',
      adm_stat_expired: 'معرض منتهي', adm_stat_msgs: 'رسائل غير مقروءة',
      adm_storage_title: 'التخزين',
      adm_storage_used: 'مستخدم {used} من {total}',
      adm_storage_free: 'الحد المجاني: 10 جيجا',
      adm_storage_shotak: 'Shotak', adm_storage_mirsal: 'مرسال',
      adm_storage_refresh: 'تحديث الأرقام',
      adm_storage_over: 'تعديت الحد المجاني!',
      adm_storage_db_note: 'الأرقام من قاعدة البيانات — تعذرت قراءة الباكت',
      adm_per_user_title: 'التخزين لكل مصور',
      adm_per_user_sub: 'مين بيستهلك قد إيه من التخزين.',
      adm_col_name: 'الاسم', adm_col_email: 'الإيميل', adm_col_galleries: 'المعارض',
      adm_col_photos: 'الصور', adm_col_gb: 'التخزين', adm_col_joined: 'انضم',
      adm_users_title: 'المستخدمين', adm_galleries_title: 'كل المعارض',
      adm_msgs_title: 'رسائل التواصل', adm_msgs_empty: 'مفيش رسائل لسه.',
      adm_no_users: 'لسه مفيش مستخدمين.', adm_no_galleries: 'لسه مفيش معارض.',
      adm_col_title: 'العنوان', adm_col_owner: 'المصور', adm_col_expires: 'ينتهي',
      adm_col_status: 'الحالة', adm_col_link: 'اللينك',
      adm_status_expired: 'منتهي', adm_status_active: 'نشط',
      adm_confirm_del_gallery: 'تحذف المعرض ده نهائياً بكل صوره؟',
      adm_toast_gallery_deleted: 'تم حذف المعرض',
      adm_msg_mark_read: 'تعليم كمقروءة', adm_msg_mark_unread: 'تعليم كغير مقروءة',
      adm_confirm_del_msg: 'تحذف الرسالة دي نهائياً؟', adm_toast_msg_deleted: 'تم حذف الرسالة',
      adm_page_prev: 'السابق', adm_page_next: 'التالي',
      adm_page_of: 'صفحة {page} من {pages}',
      adm_gb_unit: 'جيجا',
      adm_showing: 'عرض {n} من {total}',

    },
    en: {
      nav_home: 'Home', nav_examples: 'Examples', nav_contact: 'Contact',
      nav_galleries: 'My galleries', nav_settings: 'Settings',
      nav_logout: 'Log out',
      hero_title: 'Deliver your photos <em>to your clients</em>, easily',
      hero_sub: 'Your photo session reaches your client with a link and a password — fast and hassle-free.',
      hero_cta: "Let's start",
      feat_title: 'Shotak features',
      feat_quality: 'Full quality', feat_quality_d: 'Originals are kept exactly as they are, with no compression.',
      feat_lock: 'Link + password', feat_lock_d: 'Every gallery has its own link and password — only your client can see their photos.',
      feat_logo: 'Your logo on the page', feat_logo_d: 'The download page shows your logo and name — clients feel it is your work.',
      feat_expiry: 'A duration that fits', feat_expiry_d: 'Keep the gallery for 7, 30 or 90 days — whatever you agreed with your client.',
      show_title: 'See your gallery the way your client will',
      deck_prev: 'Previous', deck_next: 'Next', deck_slide: 'Slide',
      how_title: 'How does Shotak work?', how_sub: 'Three steps — no hassle.',
      how_1_t: 'Upload the photos', how_1_d: 'Upload up to 200 photos at once, in full original quality.',
      how_2_t: 'Send the link and password', how_2_d: 'Every gallery has its own link and password — send it to your client on WhatsApp.',
      how_3_t: 'Your client downloads in full quality', how_3_d: 'Your client views the photos and downloads them all as a ZIP — no account needed.',
      why_title: 'Why Shotak?', why_sub: 'How photo delivery evolved over the years.',
      why_t1_t: 'DVD discs', why_t1_d: 'Get your photos on a disc',
      why_t2_t: 'USB flash drive', why_t2_d: 'Carry them on a flash drive',
      why_t3_t: 'Dropbox', why_t3_d: 'Upload them to the cloud',
      why_t4_t: 'WeTransfer', why_t4_d: 'Send them with a link that expires',
      why_t5_t: 'Google Drive', why_t5_d: 'Folders and permissions',
      why_t6_t: 'Shotak', why_t6_d: 'Digital delivery: link + password, full quality, no account needed',
      why_today: 'Today',
      testi_title: 'What clients say about Shotak', testi_anon: 'Client',
      faq_title: 'Frequently asked questions',
      faq_free_q: 'Is Shotak free?', faq_free_a: 'Yes, Shotak is free — create an account and upload your galleries with no subscription.',
      faq_long_q: 'How long does a gallery stay up?', faq_long_a: 'When you create a gallery you choose 7, 30 or 90 days — after that it is deleted automatically.',
      faq_qual_q: 'Do photos arrive in original quality?', faq_qual_a: 'Yes, photos are kept exactly as they are with no compression, and your client downloads them in full quality.',
      faq_pass_q: 'Does the client need an account to see the photos?', faq_pass_a: 'No — your client just opens the link and enters the password. No account, no app.',
      faq_up_q: 'How many photos can I upload?', faq_up_a: 'Up to 200 photos at once, each up to 25 MB.',
      cta_title: 'Start free', cta_sub: 'Create your account now and deliver your first gallery to a client today.', cta_btn: 'Create your free account',
      stats_galleries: 'galleries', stats_photos: 'photos delivered',
      nav_cta: 'Start free',
      signup_title: 'New account', signup_sub: 'Create your photographer account in under a minute.',
      signin_title: 'Sign in', signin_sub: 'Already have an account? Go to your galleries.', auth_close: 'Close',
      signup_btn: 'Create account', signin_btn: 'Sign in',
      label_name: 'Name', label_email: 'Email', label_password: 'Password',
      pub_photos: 'photos', pub_by: 'Shot by {name} · {n} photos · available until {date}',
      pub_unlock_title: 'Enter the gallery password', pub_unlock_sub: 'The password the photographer sent you with the link.',
      pub_unlock_btn: 'Open photos', pub_unlock_label: 'Password',
      pub_zip: 'Download all as ZIP ({n} photos)',
      pub_nozip: 'Download without ZIP ({n} photos)',
      pub_zip_preparing: 'Preparing ZIP…',
      pub_nozip_progress: 'Downloading photo {done} of {total}',
      pub_nozip_done: 'Downloaded {n} photos',
      pub_zip_progress: 'Preparing your download… photo {done} of {total}',
      pub_zip_done: 'Downloaded {n} photos in one file',
      pub_zip_fail: 'Could not prepare the download — please try again',
      pub_zip_lib_fail: 'Could not load the compression library — please try again',
      pub_nozip_more: 'Download the remaining photos ({n} left)',
      pub_favs: 'Favorites ❤ ({n})', pub_no_favs: 'No favorites yet — tap the 🤍 on any photo you like.',
      pub_no_photos: 'No photos in this gallery yet.', pub_no_match: 'No photos match this filter.',
      pub_album_counter: 'Album photos: {n} / {limit}',
      pub_album_filter: 'Album photos ✓ ({n})',
      pub_no_picks: 'No album photos picked yet — tap the ✓ on any photo you want in the album.',
      pub_album_limit: 'You reached the album limit ({n} photos)',
      pub_album_limit_bad: 'Album limit must be 1-500 (or empty for unlimited)',
      face_btn: 'Faces 👥', face_analyzing: 'Analyzing faces…',
      face_progress: 'Analyzed {done} of {total} photos',
      face_none: 'No faces found in these photos',
      face_all: 'All', face_cancel: 'Cancel',
      face_note: 'Analysis happens on your device — no photos are uploaded.',
      face_fail: 'Face analysis failed — try again',
      face_photos: '{n} photos',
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
      testi_star: 'Rate {n} stars',
      pub_reviews_title: 'Client reviews', pub_reviews_empty: 'No reviews yet — be the first to write one.',
      pub_reviews_count: '{n} reviews', pub_reviews_none: 'No rating yet',
      pub_social_title: 'Follow the photographer', pub_follow: 'Follow {name}',
      pub_join_title: 'Join the best photographers building stunning galleries',
      pub_join_sub: 'Start free — no subscription, ever.',
      pub_join_btn: 'Start now',
      pub_hero_sub: '{n} photos · available until {date}',
      pub_cover_label: 'Wedding Gallery', pub_cover_cta: 'Enter password',
      ex_title: 'Examples', ex_sub: 'See what a Shotak gallery looks like for the client — cover, photo grid, favorites and reviews.',
      ex_wedding: 'Wedding', ex_wedding_d: 'A full wedding gallery: a cover with the couple, a masonry photo grid, and guests hearting their favorite photos.',
      ex_portrait: 'Portrait', ex_portrait_d: 'A portrait session: full-quality photos, single or ZIP download, and the client review right under the gallery.',
      ex_event: 'Event', ex_event_d: 'A party or event: hundreds of photos in one gallery, and clients find their photos fast.',
      ct_title: 'Contact us', ct_sub: 'Have a question or a suggestion? Send us a message and we will get back to you.',
      ct_name: 'Name', ct_email: 'Email', ct_msg: 'Your message', ct_send: 'Send message',
      ct_sent: 'Message received! Thank you — we will reply soon.', ct_again: 'Send another message',
      ft_tag: 'Shotak — Deliver your photos to your clients, easily',
      ft_about: 'About Shotak', ft_privacy: 'Privacy', ft_terms: 'Terms',
      // document + generic
      doc_title: 'Shotak — Deliver your photos to your clients, easily',
      doc_desc: 'Shotak — photo delivery for photographers: your session reaches your client with a link and password, fast and hassle-free. Originals at full quality.',
      brand: 'Shotak', nav_menu: 'Menu',
      loading: 'Loading…', delete_btn: 'Delete', copied: 'Copied',
      err_http: 'Error {status}',
      // relative time + file sizes
      rel_now: 'Just now', rel_min: '{n} min ago', rel_hour: '{n} hr ago',
      rel_yesterday: 'Yesterday', rel_days: '{n} days ago',
      size_mb: ' MB', size_kb: ' KB', size_b: ' B',
      // social sign-in
      soc_google: 'Sign in with Google', soc_facebook: 'Sign in with Facebook', soc_or: 'or',
      ph_password_min: 'At least 8 characters',
      // examples demo
      ex_demo_badge: 'Demo gallery — sample', scroll_photos: 'Scroll to photos',
      ex_rev_sara_1: 'The most beautiful wedding photos I have ever seen — every photo better than the last.',
      ex_rev_sara_2: 'Download was fast and the quality is excellent.',
      ex_rev_emma: 'The photos are beyond beautiful — we relive our day every time we open the gallery.',
      ex_rev_james: 'So easy to download and share with the whole family.',
      ex_rev_nour: 'The gallery feels so elegant — like a magazine.',
      ex_kind_wedding: 'Wedding', ex_kind_engagement: 'Engagement',
      ex_sec_ceremony: 'Ceremony', ex_sec_photoshoot: 'Photoshoot', ex_sec_engagement: 'Engagement',
      // dashboard
      dash_title: 'Galleries',
      dash_photos: '{n} photos', dash_expires: 'Expires {date}',
      badge_expired: 'Expired', badge_active: 'Active',
      copy_link: 'Copy link', open_gallery: 'Open gallery',
      gal_tab: 'Galleries',
      gal_search_ph: 'Search',
      gal_filter_event: 'Event date',
      gal_filter_status: 'Status',
      gal_status_all: 'All', gal_status_active: 'Active', gal_status_expired: 'Expired',
      gal_sort_newest: 'Newest', gal_sort_oldest: 'Oldest',
      gal_create_card: 'Create gallery',
      gal_no_results: 'No galleries match — try another word or filter',
      gal_modal_title: 'New gallery',
      gal_modal_name: 'Gallery name',
      gal_modal_name_ph: 'Example: Ahmed & Sara’s wedding',
      gal_modal_date: 'Event date',
      gal_modal_date_bad: 'Choose a valid event date',
      gal_cancel: 'Cancel',
      gal_clear_date: 'Clear date',
      f_title: 'Gallery title', f_groom: 'Groom’s name', f_bride: 'Bride’s name',
      f_password: 'Client password', f_duration: 'Duration',
      ph_title_ex: 'Example: Ahmed & Sara’s wedding', ph_groom_ex: 'Optional — e.g. Ahmed',
      ph_bride_ex: 'Optional — e.g. Sara', ph_password_min4: 'At least 4 characters',
      dur_7: '7 days', dur_30: '30 days', dur_90: '90 days',
      create_gallery: 'Create gallery',
      dash_empty: 'No galleries yet — create your first gallery for a photo session above 👆',
      dash_welcome: 'Welcome back, {name}!',
      dash_welcome_sub: 'An overview of your studio.',
      dash_qa_title: 'Quick Actions',
      dash_qa_new: 'New gallery',
      dash_qa_new_d: 'Create a gallery for a new photo session',
      dash_qa_copy: 'Copy latest gallery link',
      dash_qa_copy_d: 'Copy the link of your newest gallery',
      dash_qa_examples: 'View examples',
      dash_qa_examples_d: 'Ready-made demo galleries',
      dash_qa_admin: 'Admin panel',
      dash_qa_admin_d: 'Stats, storage and all galleries',
      dash_qa_settings: 'Settings',
      dash_qa_settings_d: 'Edit your profile and logo',
      dash_perf_title: 'Performance Summary',
      dash_stat_active: 'Active galleries',
      dash_stat_views: 'Monthly views',
      dash_storage_of: 'used of {total}',
      dash_upgrade: 'Storage details',
      dash_mb_unit: 'MB',
      dash_gb_unit: 'GB',
      dash_load_err: 'Could not load galleries — refresh the page and try again',
      dash_side_dash: 'Dashboard',
      toast_gallery_created: 'Gallery created — copy its link and send it to your client',
      toast_gallery_created_copied: 'Gallery created — link copied',
      toast_link_copied: 'Link copied — send it to your client',
      confirm_del_gallery: 'Delete this gallery permanently with all its photos?',
      toast_cloud_fail_gallery: 'Some photos could not be deleted from the cloud — it will be retried automatically',
      toast_gallery_deleted: 'Gallery deleted',
      // activity
      act_title: 'Recent activity',
      act_empty: 'No activity yet — when a client opens a gallery or downloads a photo you will see it here.',
      act_today: 'Today ({n})',
      act_open: 'Opened gallery “{title}”',
      act_dl_photo: 'Downloaded a photo from gallery “{title}”',
      act_dl_photo_named: 'Downloaded photo “{file}” from gallery “{title}”',
      act_zip: 'Downloaded all photos of gallery “{title}” (ZIP)',
      // gallery detail
      back_galleries: '← Back to galleries', copy_client_link: 'Copy client link',
      up_title: 'Upload photos',
      up_sub: 'Photos are kept at full quality with no compression, and upload straight to storage — 4 at a time, so uploading is much faster. Pick up to 200 photos at once (each up to 25 MB).',
      up_pick: 'Choose photos from your device',
      up_drop_hint: 'Or drag photos here — up to 200 at a time',
      gd_details: 'Gallery details',
      gd_details_sub: 'The groom’s and bride’s names appear as the big title on the gallery cover.',
      ph_optional: 'Optional', save_details: 'Save details',
      cover_title: 'Cover photo',
      cover_sub: 'Upload a special cover photo — it will appear on the gallery cover instead of the first photo. One photo only, up to 25 MB.',
      font_title: 'Couple names font',
      font_sub: 'Choose the cover title font — each font is shown in its own style.',
      up_too_many: 'You selected {n} photos — the max is {max} at a time, we will upload the first {max} only',
      up_picked: 'Selected {n} of {max}', up_preparing: 'Preparing upload…',
      up_start_fail: 'Could not start the upload: {err}',
      up_progress: 'Uploading {done} / {total}',
      up_done_base: 'Uploaded {n} of {total}', up_done_failed: ' — {n} failed',
      up_done_skipped: ' — skipped {n}', up_failed_more: '…and {n} more photos',
      up_confirm_fail: 'Photos uploaded but confirmation failed: {err}',
      toast_details_saved: 'Gallery details saved', toast_font_changed: 'Cover font changed',
      // favorites + testimonials (owner view)
      fav_title: 'Client picks',
      fav_empty: 'No client has picked photos from this gallery yet — when a client hearts a photo you will see it here.',
      fav_sub: 'The photos clients marked as favorites in this gallery.',
      fav_client: 'Client {i} — picked {n} photos',
      testi_empty: 'No reviews yet — when a client writes a review it will appear here as a story-ready card.',
      testi_sub: 'Story-ready cards — download them as images and post them.',
      testi_copy: 'Copy text', testi_dl: 'Download as image',
      confirm_del_testi: 'Delete this review?', toast_testi_deleted: 'Review deleted',
      toast_testi_copied: 'Review copied', anon_client: 'Client',
      toast_story_fail: 'Could not create the image', toast_story_dl: 'Story card downloaded',
      err_upload_photo: 'Could not upload the photo', err_confirm_photo: 'Could not confirm the photo upload',
      // files + cover section
      files_empty: 'No photos in this gallery yet — upload the first photos above 👆',
      aria_dl_photo: 'Download photo', aria_del_photo: 'Delete photo',
      aria_pick_album: 'Pick for album', aria_fav: 'Favorite',
      confirm_del_photo: 'Delete this photo from the gallery?',
      toast_cloud_fail_photo: 'Could not delete the photo from the cloud — it will be retried automatically',
      toast_photo_deleted: 'Photo deleted',
      cover_now: 'Current cover: {file}',
      cover_none: 'No custom cover photo yet — the cover is currently the first photo in the gallery.',
      cover_pick: 'Choose a cover photo', cover_upload: 'Upload cover photo',
      cover_remove: 'Remove cover', cover_need_file: 'Choose a photo first',
      cover_need_image: 'Choose a photo (JPG, PNG or WebP)',
      cover_too_big: 'Photo is larger than 25 MB',
      cover_uploading: 'Uploading cover photo…',
      cover_uploading_pct: 'Uploading cover photo… {pct}%',
      toast_cover_set: 'Cover photo set',
      confirm_cover_remove: 'Remove the cover photo? The cover will go back to the first photo in the gallery.',
      toast_cover_removed: 'Cover photo removed',
      // gallery detail page (Pixells layout): top bar, toolbar, rail
      gd_back: 'Back to galleries',
      gd_preview: 'Preview',
      gd_status_published: 'Published',
      gd_status_unpublished: 'Unpublished',
      gd_status_hint_unpub: 'The public link is hidden until you publish the gallery again.',
      gd_upload_files: 'Upload files',
      gd_tile_size: 'Change tile size',
      gd_filter: 'Filter',
      gd_filter_all: 'All',
      gd_filter_fav: 'Favorites',
      gd_filter_picks: 'Album picks',
      gd_filter_cover: 'Cover',
      // gallery sections (Pixells "Add section")
      gd_add_section: 'Add section',
      gd_section_name: 'Section name',
      gd_section_name_ph: 'e.g. Getting ready',
      gd_section_create: 'Create section',
      gd_section_rename_title: 'Rename section',
      gd_section_rename: 'Rename',
      gd_section_delete: 'Delete section',
      gd_section_uncategorized: 'Uncategorized',
      gd_section_upload_to: 'Upload to:',
      gd_section_empty: 'No photos in this section yet',
      gd_section_delete_confirm: 'Delete this section? Its photos will move to "Uncategorized" — they will not be deleted.',
      gd_section_created: 'Section created',
      gd_section_renamed: 'Section renamed',
      gd_section_deleted: 'Section deleted — photos moved to Uncategorized',
      gd_section_name_bad: 'Section name must be 1–100 characters',
      gd_section_move: 'Move to section',
      gd_section_moved: 'Photo moved to {section}',
      gd_rail_settings: 'Settings',
      gd_rail_design: 'Design',
      gd_rail_analytics: 'Analytics',
      gd_rail_sharing: 'Sharing & privacy',
      gd_rail_downloads: 'Downloads',
      gd_rail_delete: 'Delete gallery',
      gd_rail_password: 'Client password',
      gd_rail_dl_zip: 'Download all (ZIP)',
      gd_rail_dl_nozip: 'Download without ZIP',
      gd_rail_stats_photos: 'Photos',
      gd_rail_stats_opens: 'Opens',
      gd_rail_stats_opens_month: 'Opens this month',
      gd_rail_stats_downloads: 'Downloads',
      gd_rail_stats_zips: 'Download-all (ZIP)',
      gd_rail_stats_favs: 'Favorites',
      gd_rail_stats_picks: 'Album picks',
      gd_rail_collapse: 'Collapse panel',
      gd_rail_cover_badge: 'Cover',
      gd_rail_no_cover: 'No cover photo',
      // Rail sub-pages (Pixells): menu + sharing / downloads / AI / design / analytics
      gd_menu_gallery: 'Gallery',
      gd_menu_sharing: 'Sharing & privacy',
      gd_menu_downloads: 'Downloads',
      gd_menu_ai: 'AI Search',
      gd_menu_cover: 'Cover style',
      gd_menu_font: 'Display font',
      gd_menu_theme: 'Theme',
      gd_menu_grid: 'Grid style',
      gd_menu_views: 'Views',
      gd_menu_favorites: 'Favorites',
      gd_menu_shares: 'Instant shares',
      sh_title: 'Sharing & privacy',
      sh_link_title: 'Gallery link',
      sh_link_hint: 'Share the link with your clients — they need the password to enter.',
      sh_settings_title: 'Gallery settings',
      sh_show_gallery: 'Gallery visible to clients',
      sh_show_gallery_hint: 'When off, the public link is hidden until you publish it again.',
      sh_show_date: 'Show event date',
      sh_show_date_hint: 'The date shows on the gallery cover for clients.',
      sh_save: 'Save',
      sh_passwords_title: 'Passwords',
      sh_guest_pw: 'Guest password',
      sh_guest_pw_hint: 'For guests: view only, no downloads.',
      sh_client_pw: 'Client password',
      sh_client_pw_hint: 'For the client: full view and downloads.',
      sh_pw_new: 'New password',
      sh_pw_set: 'Set',
      sh_pw_change: 'Change',
      sh_pw_remove: 'Remove',
      sh_pw_saved: 'Password changed',
      sh_pw_removed: 'Password removed',
      sh_pw_short: 'Password must be 4–32 characters',
      sh_snippets_title: 'Preview before entry',
      sh_snippets: 'Show snippets',
      sh_snippets_hint: 'Show a few photos before the password.',
      sh_snippets_pick: 'Pick photos from the gallery',
      sh_snippets_max: 'Up to 6 photos',
      sh_snippets_full: 'Limit reached — remove a photo first',
      sh_saved: 'Saved',
      sh_extend_title: 'Extend gallery expiry', sh_extend_btn: 'Extend expiry',
      dl_title: 'Downloads',
      dl_allow: 'Allow downloads',
      dl_allow_hint: 'When off, nobody can download any photo.',
      dl_what: 'What can visitors download?',
      dl_whole: 'Whole gallery (ZIP)',
      dl_single: 'Individual photos',
      dl_quality: 'Download quality',
      dl_q_original: 'High resolution (original)',
      dl_q_1080: 'Web size — 1080px',
      dl_q_2048: 'Web size — 2048px',
      dl_pin_title: 'Download PIN',
      dl_pin_enable: 'Require a PIN to download',
      dl_pin_value: 'PIN',
      dl_pin_regen: 'Generate a new PIN',
      dl_pin_copy: 'Copy PIN',
      dl_pin_zip: 'PIN required for whole-gallery download',
      dl_pin_single: 'PIN required for single-photo downloads',
      dl_pin_client: 'PIN required from clients too',
      dl_limit_title: 'Download limit',
      dl_limit_enable: 'Limit how many photos can be downloaded',
      dl_limit_label: 'Maximum (photos)',
      dl_saved: 'Download settings saved',
      ai_title: 'AI Search',
      ai_enable: 'Enable AI search',
      ai_enable_hint: 'Clients can find their photos by face.',
      ai_face_login: 'Face-print access',
      ai_face_login_hint: 'A visitor enters with a selfie matching a scanned face.',
      ai_scan_title: 'Scan photos',
      ai_scan_btn: 'Scan photos now',
      ai_scanning: 'Scanning…',
      ai_scan_done: 'Scan complete — faces and colors are ready',
      ai_scan_hint: 'Scanning happens on your device — no photo is uploaded.',
      ai_scan_progress: 'Scanned {done} of {total} photos',
      ai_scan_empty: 'The gallery is empty — upload photos first.',
      ai_faces_title: 'Discovered faces',
      ai_faces_empty: 'No faces discovered yet — scan the photos first.',
      ai_colors_title: 'Discovered colors',
      ai_colors_empty: 'Colors appear after the scan.',
      ai_rep_title: 'Choose the representative photo',
      ai_rep_hint: 'This is the photo clients see for this face.',
      ai_rep_saved: 'Representative photo chosen',
      ai_color_gray: 'Gray',
      ai_color_orange: 'Orange',
      ai_color_yellow: 'Yellow',
      ai_color_green: 'Green',
      ai_color_blue: 'Blue',
      ai_color_bw: 'Black & white',
      ai_color_black: 'Black',
      ai_photos: '{n} photos',
      ds_preview: 'Preview',
      ds_desktop: 'Desktop',
      ds_mobile: 'Mobile',
      ds_cover_title: 'Cover style',
      ds_cover_pick: 'Choose cover photo',
      ds_cover_upload_new: 'Or upload a new cover photo',
      ds_focal: 'Focal point',
      ds_focal_hint: 'Tap the cover photo in the preview to set the focal point.',
      ds_font_title: 'Display font',
      ds_font_hint: 'The font of the couple names on the cover.',
      ds_theme_title: 'Theme',
      ds_theme_hint: 'Colors change the whole gallery instantly.',
      ds_theme_more: 'More',
      ds_grid_title: 'Grid style',
      ds_grid_dir: 'Direction',
      ds_grid_vertical: 'Vertical',
      ds_grid_horizontal: 'Horizontal',
      ds_grid_size: 'Size',
      ds_grid_large: 'Large',
      ds_grid_normal: 'Normal',
      ds_grid_tiny: 'Very small',
      ds_grid_spacing: 'Spacing',
      ds_grid_s: 'Small',
      ds_grid_m: 'Medium',
      ds_grid_l: 'Large',
      ds_grid_xl: 'Very large',
      ds_saved: 'Change applied',
      cs_simple: 'Simple',
      cs_middle: 'Middle',
      cs_classic: 'Classic',
      cs_story: 'Story',
      cs_line: 'Line',
      cs_frame: 'Frame',
      cs_magazine: 'Magazine',
      cs_divider: 'Divider',
      cs_borders: 'Borders',
      cs_print: 'Print',
      cs_nocover: 'No cover',
      cs_classic2: 'Classic 2',
      theme_cream: 'Cream',
      theme_ink: 'Ink',
      theme_sage: 'Sage',
      theme_blush: 'Blush',
      theme_slate: 'Slate',
      theme_sand: 'Sand',
      theme_rose: 'Rose',
      theme_forest: 'Forest',
      theme_ocean: 'Ocean',
      theme_plum: 'Plum',
      theme_amber: 'Amber',
      theme_charcoal: 'Charcoal',
      an_title: 'Reports',
      an_visitors: 'People who visited this gallery',
      an_views: 'Visits',
      an_downloads: 'Downloads',
      an_favorites: 'Favorites',
      an_shares: 'Shares',
      an_csv: 'Download CSV',
      an_empty: 'No data yet.',
      an_days: 'Period',
      an_all: 'All',
      an_col_date: 'Date',
      an_col_what: 'What',
      an_col_file: 'Photo',
      an_col_client: 'Visitor',
      an_col_count: 'Count',
      an_zip: 'Whole gallery',
      an_single: 'Single photo',
      pub_face_search: 'Find me by selfie',
      pub_face_login: 'Enter with your face',
      pub_face_no_face: 'No face found in the photo — try a clearer one',
      pub_face_no_match: 'No photos match your face in this gallery',
      pub_face_results: 'Your photos',
      pub_face_clear: 'Show all',
      pub_guest_note: 'Downloads need the client password',
      pub_pin_title: 'Download PIN',
      pub_pin_hint: 'Enter the download PIN',
      pub_pin_wrong: 'Wrong PIN',
      pub_pin_ok: 'Confirm',
      pub_share: 'Share',
      pub_shared: 'Link copied',
      pub_snippets_title: 'A peek at the gallery',
      pub_dl_disabled: 'Downloads are off for this gallery',
      pub_dl_limit: 'Download limit reached',
      land_me_title: 'Middle East',
      land_me_sub: 'Made for Arab photographers: a full Arabic interface, couple names in Arabic, and links named after them.',
      land_me_1: 'Full Arabic interface',
      land_me_2: 'Couple names on the cover and the link',
      land_me_3: 'Made for photographers in the region',
      land_me_examples: 'See the examples',
      land_timeline_title: 'Workflow evolution',
      land_trusted_title: 'Trusted by photographers',
      land_trusted_prev: 'Previous', land_trusted_next: 'Next',
      land_trusted_galleries: '{n} galleries',
      land_trusted_photos: '{n} photos',
      land_demos_title: 'Demo galleries',
      land_demos_sub: 'Try it yourself — these are real galleries as the client sees them.',
      gd_published_toast: 'Gallery published — the public link works now',
      gd_unpublished_toast: 'Gallery unpublished — the public link is hidden',
      gd_password_changed: 'Client password changed',
      gd_password_bad: 'Password must be 4–32 characters',
      gal_status_unpublished: 'Unpublished',
      // settings
      set_sub: 'Your name and logo — the logo appears on the client download page.',
      set_save_name: 'Save name', set_logo_title: 'Logo',
      set_logo_sub: 'Your logo appears large at the top of the client download page. A JPG, PNG or WebP image up to 2 MB.',
      set_logo_now_alt: 'Current logo',
      set_logo_none: 'No logo yet — upload your logo and it will appear for your clients.',
      set_logo_pick: 'Choose a logo image', set_logo_preview_alt: 'Logo preview',
      set_save_logo: 'Save logo', set_social_title: 'Social links',
      set_social_sub: 'Your links appear under each of your galleries — clients can follow you from them. Write the full link or the account name, and leave blank what you do not want.',
      soc_instagram: 'Instagram', soc_facebook_label: 'Facebook', soc_tiktok: 'TikTok',
      soc_whatsapp: 'WhatsApp', soc_website: 'Website',
      ph_instagram: 'instagram.com/yourname or @yourname', ph_facebook: 'facebook.com/yourname',
      ph_tiktok: 'tiktok.com/@yourname', ph_whatsapp: 'Your number or wa.me/yournumber',
      ph_website: 'https://yoursite.com', set_save_social: 'Save links',
      toast_social_saved: 'Links saved — they will appear under your galleries',
      toast_name_saved: 'Name saved',
      toast_logo_saved: 'Logo saved — it will appear on the client page',
      // public gallery
      pub_not_found: 'Gallery not found', pub_home_link: 'Shotak — Home',
      pub_expired_title: 'This gallery has expired', pub_expired_text: 'This gallery has expired and is no longer available.',
      pub_logo_alt: '{name} logo',
      testi_need_text: 'Write your review first', toast_testi_thanks: 'Thank you for your review! ❤',
      // OAuth return errors
      oauth_not_configured: 'Social sign-in is not enabled yet — use your email and password',
      oauth_no_email: 'This Facebook account has no email — add an email to your account and try again',
      oauth_bad_state: 'Your sign-in attempt expired — try again',
      oauth_bad_origin: 'Social sign-in is not allowed from this address',
      oauth_failed: 'Social sign-in failed — try again or use email',
      // owner admin panel
      nav_admin: 'Admin panel',
      adm_title: 'Admin panel',
      adm_sub: 'All users, galleries, storage and messages in one place.',
      adm_denied: 'This page is for the site owner only.',
      adm_denied_sub: 'If you are the site owner, make sure your account email is the admin email.',
      adm_stat_users: 'Users', adm_stat_galleries: 'Galleries', adm_stat_photos: 'Photos',
      adm_stat_expired: 'Expired galleries', adm_stat_msgs: 'Unread messages',
      adm_storage_title: 'Storage',
      adm_storage_used: 'Used {used} of {total}',
      adm_storage_free: 'Free tier: 10 GB',
      adm_storage_shotak: 'Shotak', adm_storage_mirsal: 'Mirsal',
      adm_storage_refresh: 'Refresh numbers',
      adm_storage_over: 'Over the free tier!',
      adm_storage_db_note: 'Numbers from the database — the bucket could not be read',
      adm_per_user_title: 'Storage per photographer',
      adm_per_user_sub: 'Who is using how much storage.',
      adm_col_name: 'Name', adm_col_email: 'Email', adm_col_galleries: 'Galleries',
      adm_col_photos: 'Photos', adm_col_gb: 'Storage', adm_col_joined: 'Joined',
      adm_users_title: 'Users', adm_galleries_title: 'All galleries',
      adm_msgs_title: 'Contact messages', adm_msgs_empty: 'No messages yet.',
      adm_no_users: 'No users yet.', adm_no_galleries: 'No galleries yet.',
      adm_col_title: 'Title', adm_col_owner: 'Photographer', adm_col_expires: 'Expires',
      adm_col_status: 'Status', adm_col_link: 'Link',
      adm_status_expired: 'Expired', adm_status_active: 'Active',
      adm_confirm_del_gallery: 'Delete this gallery permanently with all its photos?',
      adm_toast_gallery_deleted: 'Gallery deleted',
      adm_msg_mark_read: 'Mark as read', adm_msg_mark_unread: 'Mark as unread',
      adm_confirm_del_msg: 'Delete this message permanently?', adm_toast_msg_deleted: 'Message deleted',
      adm_page_prev: 'Previous', adm_page_next: 'Next',
      adm_page_of: 'Page {page} of {pages}',
      adm_gb_unit: 'GB',
      adm_showing: 'Showing {n} of {total}',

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
    document.title = t('doc_title');
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.setAttribute('content', t('doc_desc'));
    const navToggleBtn = document.getElementById('nav-toggle');
    if (navToggleBtn) navToggleBtn.setAttribute('aria-label', t('nav_menu'));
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
    if (!res.ok) throw new Error(data.error || t('err_http', { status: res.status }));
    return data;
  }

  async function apiForm(path, formData, method) {
    const headers = {};
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(path, { method: method || 'POST', headers, body: formData });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || t('err_http', { status: res.status }));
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
  // Date + time for the analytics visits table.
  function fmtDateTime(iso) {
    try {
      return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-EG', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    } catch { return String(iso || ''); }
  }

  // Event date on the gallery card, Pixells-style: "DEC 09, 2026"
  // (English month abbreviation, uppercase, in both languages).
  function fmtEventDate(isoDate) {
    try {
      return new Intl.DateTimeFormat('en-US', { month: 'short', day: '2-digit', year: 'numeric' }).format(new Date(isoDate + 'T00:00:00')).toUpperCase();
    } catch { return String(isoDate || ''); }
  }

  // Short numeric date under the gallery title, Pixells-style:
  // "09/12/2026" (MM/DD/YYYY in both languages).
  function fmtShortDate(iso) {
    try {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? new Date(iso + 'T00:00:00') : new Date(iso);
      return new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }).format(d);
    } catch { return String(iso || ''); }
  }

  function relTime(iso) {
    const diff = Date.now() - new Date(iso).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1) return t('rel_now');
    if (m < 60) return t('rel_min', { n: m });
    const h = Math.floor(m / 60);
    if (h < 24) return t('rel_hour', { n: h });
    const days = Math.floor(h / 24);
    if (days === 1) return t('rel_yesterday');
    if (days < 7) return t('rel_days', { n: days });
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
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + t('size_mb');
    if (n >= 1024) return Math.round(n / 1024) + t('size_kb');
    return n + t('size_b');
  }

  // Admin storage: the API returns raw GB floats — show 2 decimals.
  function fmtGB(gb) {
    return (Number(gb) || 0).toFixed(2) + ' ' + t('adm_gb_unit');
  }

  // Human size for the dashboard storage pill: megabytes below 1 GB
  // (Pixells shows "236.7 megabytes"), gigabytes above, 1 decimal.
  function fmtSize(gb) {
    const v = Number(gb) || 0;
    if (v < 1) return (Math.round(v * 1024 * 10) / 10).toFixed(1) + ' ' + t('dash_mb_unit');
    return (Math.round(v * 10) / 10).toFixed(1) + ' ' + t('dash_gb_unit');
  }

  function copyText(text, msg) {
    const done = () => toast(msg || t('copied'));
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

  // Language toggle for the signed-in shell (sidebar + mobile bar):
  // the topbar toggle is hidden in shell mode, so the shell carries
  // its own small button with the same label pattern. Distinct ids —
  // the shell rebuilds on language change, so each render binds fresh.
  function dashLangToggleHtml(id) {
    return '<button id="' + id + '" class="dash-lang-toggle" type="button">' + (lang === 'ar' ? 'EN' : 'عربي') + '</button>';
  }
  function bindDashLangToggles() {
    document.querySelectorAll('.dash-lang-toggle').forEach((b) => {
      b.onclick = () => setLang(lang === 'ar' ? 'en' : 'ar');
    });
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
        '<a href="#/galleries">' + esc(t('nav_galleries')) + '</a>' +
        '<a href="#/examples">' + esc(t('nav_examples')) + '</a>' +
        '<a href="#/contact">' + esc(t('nav_contact')) + '</a>' +
        '<a href="#/settings">' + esc(t('nav_settings')) + '</a>' +
        (me.isAdmin ? '<a href="#/admin">' + esc(t('nav_admin')) + '</a>' : '') +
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
        '<button type="button" id="nav-signin">' + esc(t('signin_title')) + '</button>' +
        '<button type="button" class="nav-cta" id="nav-cta">' + esc(t('nav_cta')) + '</button>' +
        langToggleHtml();
      document.getElementById('nav-signin').onclick = () => showAuth('signin');
      document.getElementById('nav-cta').onclick = () => showAuth('signup');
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
    if (p.google) btns.push('<a class="btn-social google" href="/api/auth/google">' + GOOGLE_SVG + '<span>' + esc(t('soc_google')) + '</span></a>');
    if (p.facebook) btns.push('<a class="btn-social facebook" href="/api/auth/facebook">' + FACEBOOK_SVG + '<span>' + esc(t('soc_facebook')) + '</span></a>');
    if (!btns.length) return '';
    return '<div class="social-divider"><span>' + esc(t('soc_or')) + '</span></div><div class="social-btns">' + btns.join('') + '</div>';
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

  // Laptop showcase on the landing page: real wedding session photos
  // (the same verified Unsplash IDs as the examples) inside the laptop
  // screen; they scroll as the visitor scrolls the page.
  const SHOW_PHOTOS = ['photo-1519741497674-611481863552', 'photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf'];

  // ---- landing auth: one card, shown on demand ----
  // The signup and sign-in forms live in a single card that is hidden
  // until the visitor asks for it (topbar, hero or final CTA, or a
  // #/signup / #/signin deep link). Tabs switch the active form in
  // place; both forms keep their ids, fields and submit handlers.
  function setAuthTab(mode) {
    const signup = mode !== 'signin';
    const tabUp = document.getElementById('tab-signup');
    const tabIn = document.getElementById('tab-signin');
    const panelUp = document.getElementById('panel-signup');
    const panelIn = document.getElementById('panel-signin');
    if (!tabUp || !tabIn || !panelUp || !panelIn) return;
    tabUp.classList.toggle('on', signup);
    tabIn.classList.toggle('on', !signup);
    tabUp.setAttribute('aria-selected', signup ? 'true' : 'false');
    tabIn.setAttribute('aria-selected', !signup ? 'true' : 'false');
    panelUp.hidden = !signup;
    panelIn.hidden = signup;
  }
  function showAuth(mode) {
    const auth = document.getElementById('auth');
    if (!auth) { // not on the landing — go there via the hash route
      location.hash = mode === 'signin' ? '#/signin' : '#/signup';
      return;
    }
    auth.hidden = false;
    setAuthTab(mode === 'signin' ? 'signin' : 'signup');
    auth.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Close the auth card. When it was opened by a #/signup or #/signin
  // deep link, clear the hash with replaceState (same pattern as the
  // OAuth return) so Back does not reopen the card: no extra history
  // entry, no reload, the landing stays as rendered.
  function hideAuth() {
    const auth = document.getElementById('auth');
    if (auth) auth.hidden = true;
    if (location.hash === '#/signup' || location.hash === '#/signin') {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    }
  }

  // ---- landing ----
  function renderLanding(authMode) {
    document.body.classList.add('landing');
    view.innerHTML =
      '<section class="hero">' +
        '<h1>' + t('hero_title') + '</h1>' +
        '<p>' + esc(t('hero_sub')) + '</p>' +
        '<div class="hero-photos">' +
          '<div class="polaroid p1">' + sessionImg(SHOW_PHOTOS[0], 600, t('ex_wedding')) + '<span>' + esc(t('ex_wedding')) + '</span></div>' +
          '<div class="polaroid p2">' + sessionImg(SHOW_PHOTOS[1], 600, t('ex_portrait')) + '<span>' + esc(t('ex_portrait')) + '</span></div>' +
          '<div class="polaroid p3">' + sessionImg(SHOW_PHOTOS[2], 600, t('ex_event')) + '<span>' + esc(t('ex_event')) + '</span></div>' +
        '</div>' +
        '<button class="btn hero-cta" type="button" id="hero-cta">' + esc(t('hero_cta')) + '</button>' +
      '</section>' +
      '<div class="stats-bar" id="stats-bar" hidden></div>' +
      '<section class="me-showcase reveal" id="me-showcase">' +
        '<div class="me-photos"><div class="me-photo me-p1">' + sessionImg(SHOW_PHOTOS[4], 500, t('ex_wedding')) + '</div><div class="me-photo me-p2">' + sessionImg(SHOW_PHOTOS[5], 500, t('ex_portrait')) + '</div></div>' +
        '<h2>' + esc(t('land_me_title')) + '</h2>' +
        '<p class="sec-sub">' + esc(t('land_me_sub')) + '</p>' +
        '<ul class="me-list"><li>' + esc(t('land_me_1')) + '</li><li>' + esc(t('land_me_2')) + '</li><li>' + esc(t('land_me_3')) + '</li></ul>' +
        '<div class="me-cta"><button class="btn hero-cta" id="me-cta" type="button">' + esc(t('hero_cta')) + '</button><a class="btn ghost" href="#/examples">' + esc(t('land_me_examples')) + '</a></div>' +
      '</section>' +
      '<section class="timeline reveal" id="timeline">' +
        '<h2>' + esc(t('land_timeline_title')) + '</h2>' +
        '<p class="sec-sub">' + esc(t('why_sub')) + '</p>' +
        '<div class="why-timeline">' +
          '<div class="why-step"><span class="why-year">1995</span><h3>' + esc(t('why_t1_t')) + '</h3><p>' + esc(t('why_t1_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2005</span><h3>' + esc(t('why_t2_t')) + '</h3><p>' + esc(t('why_t2_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2015</span><h3>' + esc(t('why_t3_t')) + '</h3><p>' + esc(t('why_t3_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2020</span><h3>' + esc(t('why_t4_t')) + '</h3><p>' + esc(t('why_t4_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2024</span><h3>' + esc(t('why_t5_t')) + '</h3><p>' + esc(t('why_t5_d')) + '</p></div>' +
          '<div class="why-step now"><span class="why-year">' + esc(t('why_today')) + '</span><h3>' + esc(t('why_t6_t')) + '</h3><p>' + esc(t('why_t6_d')) + '</p></div>' +
        '</div>' +
      '</section>' +
      '<section class="trusted reveal" id="trusted" hidden>' +
        '<h2>' + esc(t('land_trusted_title')) + '</h2>' +
        '<div class="trusted-row" id="trusted-row"></div>' +
        '<div class="trusted-nav"><button class="btn ghost sm" id="trusted-prev" type="button" aria-label="' + esc(t('land_trusted_prev')) + '">‹</button><button class="btn ghost sm" id="trusted-next" type="button" aria-label="' + esc(t('land_trusted_next')) + '">›</button></div>' +
      '</section>' +
      '<section class="showcase reveal" id="showcase">' +
        '<h2>' + esc(t('land_demos_title')) + '</h2><p class="sec-sub">' + esc(t('land_demos_sub')) + '</p>' +
        '<div class="laptop">' +
          '<img class="laptop-photo" src="/api/laptop.png" alt="" width="1000" height="661">' +
          '<div class="laptop-view"><div class="laptop-strip" id="laptop-strip">' +
            '<div class="laptop-strip-head"><span class="ls-names">Sara &amp; Omar</span><span class="ls-count">' + esc(String(SHOW_PHOTOS.length)) + ' ' + esc(t('pub_photos')) + '</span></div>' +
            SHOW_PHOTOS.map((id) => sessionImg(id, 900, 'Sara & Omar')).join('') +
          '</div></div>' +
        '</div>' +
      '</section>' +
      '<div class="deck reveal" id="deck">' +
      '<div class="deck-viewport" id="deck-viewport" tabindex="0">' +
      '<div class="deck-track" id="deck-track">' +
      '<section class="features deck-slide"><h2>' + esc(t('feat_title')) + '</h2>' +
        '<div class="feature"><div class="ic">📸</div><h3>' + esc(t('feat_quality')) + '</h3><p>' + esc(t('feat_quality_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">🔐</div><h3>' + esc(t('feat_lock')) + '</h3><p>' + esc(t('feat_lock_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">🎨</div><h3>' + esc(t('feat_logo')) + '</h3><p>' + esc(t('feat_logo_d')) + '</p></div>' +
        '<div class="feature"><div class="ic">⏳</div><h3>' + esc(t('feat_expiry')) + '</h3><p>' + esc(t('feat_expiry_d')) + '</p></div>' +
      '</section>' +
      '<section class="how deck-slide"><h2>' + esc(t('how_title')) + '</h2><p class="sec-sub">' + esc(t('how_sub')) + '</p>' +
        '<div class="how-steps">' +
          '<div class="how-step"><div class="how-num">1</div><h3>' + esc(t('how_1_t')) + '</h3><p>' + esc(t('how_1_d')) + '</p></div>' +
          '<div class="how-step"><div class="how-num">2</div><h3>' + esc(t('how_2_t')) + '</h3><p>' + esc(t('how_2_d')) + '</p></div>' +
          '<div class="how-step"><div class="how-num">3</div><h3>' + esc(t('how_3_t')) + '</h3><p>' + esc(t('how_3_d')) + '</p></div>' +
        '</div>' +
      '</section>' +
      '<section class="testi deck-slide" id="testi-sec" hidden></section>' +
      '<section class="faq deck-slide"><h2>' + esc(t('faq_title')) + '</h2>' +
        '<div class="faq-list">' +
        '<details><summary>' + esc(t('faq_free_q')) + '</summary><p>' + esc(t('faq_free_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_long_q')) + '</summary><p>' + esc(t('faq_long_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_qual_q')) + '</summary><p>' + esc(t('faq_qual_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_pass_q')) + '</summary><p>' + esc(t('faq_pass_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_up_q')) + '</summary><p>' + esc(t('faq_up_a')) + '</p></details>' +
        '</div>' +
      '</section>' +
      '</div>' +
      '</div>' +
      '<div class="deck-nav">' +
        '<button class="deck-arrow deck-prev" id="deck-prev" type="button" aria-label="' + esc(t('deck_prev')) + '"></button>' +
        '<div class="deck-dots" id="deck-dots"></div>' +
        '<span class="deck-counter" id="deck-counter" dir="ltr">1 / 4</span>' +
        '<button class="deck-arrow deck-next" id="deck-next" type="button" aria-label="' + esc(t('deck_next')) + '"></button>' +
      '</div>' +
      '</div>' +
      '<section class="final-cta reveal"><h2>' + esc(t('cta_title')) + '</h2><p>' + esc(t('cta_sub')) + '</p>' +
        '<button class="btn hero-cta" id="cta-start" type="button">' + esc(t('cta_btn')) + '</button>' +
      '</section>' +
      '<section class="auth-wrap" id="auth" hidden>' +
        '<div class="card auth-card">' +
          '<div class="auth-head">' +
          '<div class="auth-tabs" role="tablist">' +
            '<button type="button" class="auth-tab on" id="tab-signup" role="tab" aria-selected="true">' + esc(t('signup_title')) + '</button>' +
            '<button type="button" class="auth-tab" id="tab-signin" role="tab" aria-selected="false">' + esc(t('signin_title')) + '</button>' +
          '</div>' +
          '<button class="auth-close" id="auth-close" type="button" aria-label="' + esc(t('auth_close')) + '">×</button>' +
          '</div>' +
          '<div class="auth-panel" id="panel-signup">' +
            '<h2>' + esc(t('signup_title')) + '</h2><p class="sub">' + esc(t('signup_sub')) + '</p>' +
            '<form id="f-signup">' +
              '<label>' + esc(t('label_name')) + '<input type="text" name="name" required maxlength="100" placeholder="' + esc(t('label_name')) + '"></label>' +
              '<label>' + esc(t('label_email')) + '<input type="email" name="email" required placeholder="you@example.com"></label>' +
              '<label>' + esc(t('label_password')) + '<input type="password" name="password" required minlength="8" placeholder="' + esc(t('ph_password_min')) + '"></label>' +
              '<p class="err" id="e-signup"></p>' +
              '<button class="btn accent" type="submit">' + esc(t('signup_btn')) + '</button>' +
            '</form><div class="social-slot" id="social-signup"></div>' +
          '</div>' +
          '<div class="auth-panel" id="panel-signin" hidden>' +
            '<h2>' + esc(t('signin_title')) + '</h2><p class="sub">' + esc(t('signin_sub')) + '</p>' +
            '<form id="f-signin">' +
              '<label>' + esc(t('label_email')) + '<input type="email" name="email" required placeholder="you@example.com"></label>' +
              '<label>' + esc(t('label_password')) + '<input type="password" name="password" required placeholder="' + esc(t('label_password')) + '"></label>' +
              '<p class="err" id="e-signin"></p>' +
              '<button class="btn" type="submit">' + esc(t('signin_btn')) + '</button>' +
            '</form><div class="social-slot" id="social-signin"></div>' +
          '</div>' +
        '</div>' +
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
    document.getElementById('hero-cta').onclick = () => showAuth('signup');
    document.getElementById('cta-start').onclick = () => showAuth('signup');
    const meCta = document.getElementById('me-cta');
    if (meCta) meCta.onclick = () => showAuth('signup');
    const tPrev = document.getElementById('trusted-prev');
    if (tPrev) tPrev.onclick = () => { const r = document.getElementById('trusted-row'); if (r) r.scrollBy({ left: (document.documentElement.dir === 'rtl' ? 1 : -1) * 320, behavior: 'smooth' }); };
    const tNext = document.getElementById('trusted-next');
    if (tNext) tNext.onclick = () => { const r = document.getElementById('trusted-row'); if (r) r.scrollBy({ left: (document.documentElement.dir === 'rtl' ? -1 : 1) * 320, behavior: 'smooth' }); };
    document.getElementById('tab-signup').onclick = () => setAuthTab('signup');
    document.getElementById('tab-signin').onclick = () => setAuthTab('signin');
    document.getElementById('auth-close').onclick = () => hideAuth();
    loadSocialButtons();
    initShowcase();
    initReveal();
    initDeck();
    loadLandingExtras();
    if (authMode === 'signup' || authMode === 'signin') showAuth(authMode);
  }

  // Laptop showcase: the photo strip inside the laptop screen scrolls
  // vertically as the visitor scrolls the page (scroll-linked, eased
  // with requestAnimationFrame). The listener is passive; the loop only
  // runs while the section is in view (IntersectionObserver) and stops
  // by itself when the visitor navigates away. Reduced motion shows a
  // static mid-position frame instead of animating.
  function initShowcase() {
    const strip = document.getElementById('laptop-strip');
    const sec = document.getElementById('showcase');
    if (!strip || !sec) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      strip.style.transform = 'translateY(-25%)';
      return;
    }
    let maxShift = 0, target = 0, current = 0, raf = 0, inView = false;
    const measure = () => {
      const view = strip.parentElement;
      maxShift = Math.max(0, strip.scrollHeight - view.clientHeight);
    };
    const update = () => {
      const r = sec.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const p = Math.min(1, Math.max(0, (vh - r.top) / (vh + r.height)));
      target = -p * maxShift;
    };
    const tick = () => {
      raf = 0;
      if (!document.getElementById('laptop-strip')) return; // navigated away
      current += (target - current) * 0.12;
      if (Math.abs(target - current) < 0.5) current = target;
      strip.style.transform = 'translateY(' + current + 'px)';
      if (inView && Math.abs(target - current) > 0.5) raf = requestAnimationFrame(tick);
    };
    const kick = () => {
      if (!document.getElementById('laptop-strip')) return; // navigated away
      update();
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener('scroll', kick, { passive: true });
    window.addEventListener('resize', () => { measure(); kick(); });
    strip.querySelectorAll('img').forEach((im) => {
      im.addEventListener('load', measure);
      im.addEventListener('error', measure);
    });
    // The photo sets the overlay height: re-measure once it loads.
    const photo = document.querySelector('.laptop-photo');
    if (photo) {
      photo.addEventListener('load', () => { measure(); kick(); });
      if (photo.complete) { measure(); kick(); }
    }
    new IntersectionObserver((entries) => {
      inView = entries[0].isIntersecting;
      if (inView) { measure(); kick(); }
    }, { threshold: 0 }).observe(sec);
    measure();
    kick();
  }

  // Scroll reveal: landing sections fade in as they enter the viewport.
  // Reduced motion shows everything immediately, with no transition.
  function initReveal() {
    const els = document.querySelectorAll('.reveal');
    if (!els.length) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      els.forEach((el) => el.classList.add('in-view'));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) { en.target.classList.add('in-view'); io.unobserve(en.target); }
      });
    }, { threshold: 0.12 });
    els.forEach((el) => io.observe(el));
  }

  // Presentation deck: the landing sections below the laptop become
  // slides (one section per slide) with arrows, dots, a counter, swipe
  // and auto-advance. Hidden slides (testimonials at 0 reviews) are
  // skipped; refreshDeck() re-collects slides when testimonials load.
  // RTL: the track moves right for the next slide and the arrow glyphs
  // flip with direction. Reduced motion: no auto-advance, no transition.
  let refreshDeck = null;
  // initDeck runs on every landing render (route() re-renders on hash
  // change), so the previous deck's timer and listeners must be cleaned
  // up first: the old interval kept running, and alive() is true for the
  // NEW deck (same id), so two timers advanced the same deck and the
  // slides ticked faster than 6s after a manual click.
  let deckCleanup = null;
  function initDeck() {
    const deck = document.getElementById('deck');
    const track = document.getElementById('deck-track');
    const viewport = document.getElementById('deck-viewport');
    if (!deck || !track || !viewport) { refreshDeck = null; return; }
    if (deckCleanup) { deckCleanup(); deckCleanup = null; }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rtl = document.documentElement.dir === 'rtl';
    const dotsEl = document.getElementById('deck-dots');
    const counterEl = document.getElementById('deck-counter');
    const prevBtn = document.getElementById('deck-prev');
    const nextBtn = document.getElementById('deck-next');
    let slides = [];
    let idx = 0;
    let timer = 0;
    let touchPause = false;
    const alive = () => !!document.getElementById('deck-track');
    const collect = () => {
      slides = Array.from(track.children).filter((s) => !s.hidden);
      if (idx >= slides.length) idx = Math.max(0, slides.length - 1);
    };
    // The viewport height follows the ACTIVE slide: the flex track
    // stretches every slide to the tallest one's height, so without this
    // the shorter slides show a big empty gap below their content —
    // worst on phones, where the stacked cards make the heights diverge
    // most. The track uses align-items: flex-start so each slide keeps
    // its natural height; the viewport clips to the active one.
    const fitHeight = () => {
      if (!alive() || !slides.length) return;
      const active = slides[idx];
      if (active && active.isConnected) viewport.style.height = active.offsetHeight + 'px';
    };
    const apply = () => {
      track.style.transform = 'translateX(' + ((rtl ? 1 : -1) * idx * 100) + '%)';
      if (counterEl) counterEl.textContent = (idx + 1) + ' / ' + slides.length;
      if (dotsEl) Array.from(dotsEl.children).forEach((d, i) => {
        d.classList.toggle('on', i === idx);
        d.setAttribute('aria-current', i === idx ? 'true' : 'false');
      });
      fitHeight();
    };
    const buildDots = () => {
      if (!dotsEl) return;
      dotsEl.innerHTML = '';
      slides.forEach((s, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'deck-dot';
        b.setAttribute('aria-label', t('deck_slide') + ' ' + (i + 1));
        b.addEventListener('click', () => { go(i); restartAuto(); });
        dotsEl.appendChild(b);
      });
    };
    const render = () => { collect(); buildDots(); apply(); };
    const go = (i) => {
      if (!alive() || !slides.length) return;
      idx = ((i % slides.length) + slides.length) % slides.length;
      apply();
    };
    // Auto-advance runs every 6s whenever the visitor leaves the deck
    // alone. It pauses ONLY while dragging (pointer down), while the page
    // is hidden, or with reduced motion — never on hover or focus: after
    // a click the pointer/focus stay on the deck, and pausing on them
    // stalled the timer forever. Every interaction restarts it.
    const stopAuto = () => { if (timer) { clearInterval(timer); timer = 0; } };
    const startAuto = () => {
      stopAuto();
      if (reduced || !alive() || slides.length < 2 || touchPause || document.hidden) return;
      timer = setInterval(() => go(idx + 1), 6000);
    };
    const restartAuto = () => { startAuto(); };
    refreshDeck = () => { if (!alive()) return; render(); startAuto(); };
    if (prevBtn) prevBtn.addEventListener('click', () => { go(idx - 1); restartAuto(); });
    if (nextBtn) nextBtn.addEventListener('click', () => { go(idx + 1); restartAuto(); });
    // swipe: a horizontal pointer drag moves slides; vertical scrolling
    // is untouched (no preventDefault anywhere here).
    let startX = 0, startY = 0, tracking = false;
    viewport.addEventListener('pointerdown', (e) => { startX = e.clientX; startY = e.clientY; tracking = true; touchPause = true; stopAuto(); });
    viewport.addEventListener('pointerup', (e) => {
      if (!tracking) return;
      tracking = false;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(idx + (dx < 0 ? 1 : -1));
      touchPause = false;
      // A swipe is a manual navigation like the arrows/dots/keys: the
      // full 6s timer restarts from here, so the deck never advances
      // sooner than 6s after the swipe (and the timer cannot stall
      // when the drag did not change slides).
      restartAuto();
    });
    viewport.addEventListener('pointercancel', () => { tracking = false; touchPause = false; startAuto(); });
    // keyboard: arrows move slides (mirrored in RTL), Home/End jump.
    viewport.addEventListener('keydown', (e) => {
      const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      const prevKey = rtl ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === nextKey) { go(idx + 1); restartAuto(); e.preventDefault(); }
      else if (e.key === prevKey) { go(idx - 1); restartAuto(); e.preventDefault(); }
      else if (e.key === 'Home') { go(0); restartAuto(); e.preventDefault(); }
      else if (e.key === 'End') { go(slides.length - 1); restartAuto(); e.preventDefault(); }
    });
    // Refit when the layout changes: window resize, webfont load (heights
    // shift when Cairo/Playfair arrive), and an FAQ answer opening or
    // closing inside its slide (toggle does not bubble, so listen in the
    // capture phase). All listeners are removed by deckCleanup so a
    // re-render cannot leave stale handlers behind.
    const onResize = () => fitHeight();
    window.addEventListener('resize', onResize);
    const onToggle = () => requestAnimationFrame(fitHeight);
    viewport.addEventListener('toggle', onToggle, true);
    const onVis = () => { if (document.hidden) stopAuto(); else startAuto(); };
    document.addEventListener('visibilitychange', onVis);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitHeight());
    deckCleanup = () => {
      stopAuto();
      window.removeEventListener('resize', onResize);
      viewport.removeEventListener('toggle', onToggle, true);
      document.removeEventListener('visibilitychange', onVis);
    };
    render();
    startAuto();
  }

  // Landing extras from public aggregate endpoints: the stats bar (real
  // counts only) and the testimonials section (real client opinions
  // only). Either fetch failing — or returning nothing — leaves its
  // section hidden, so the page never shows invented numbers or quotes.
  async function loadLandingExtras() {
    try {
      const s = await api('/api/stats');
      const bar = document.getElementById('stats-bar');
      if (bar && s && (Number(s.galleries) > 0 || Number(s.photos) > 0)) {
        bar.innerHTML =
          '<div class="stat"><b>' + Number(s.galleries) + '</b><span>' + esc(t('stats_galleries')) + '</span></div>' +
          '<div class="stat"><b>' + Number(s.photos) + '</b><span>' + esc(t('stats_photos')) + '</span></div>';
        bar.hidden = false;
      }
    } catch { /* stats stay hidden */ }
    try {
      const p = await api('/api/photographers');
      const sec = document.getElementById('trusted');
      const row = document.getElementById('trusted-row');
      if (sec && row && p && Array.isArray(p.photographers) && p.photographers.length) {
        row.innerHTML = p.photographers.map((ph) => {
          const initial = String(ph.name || '?').trim().charAt(0).toUpperCase();
          return '<div class="trusted-card"><span class="trusted-avatar">' + esc(initial) + '</span><b>' + esc(ph.name) + '</b><span>' + esc(t('land_trusted_galleries', { n: ph.galleries })) + ' · ' + esc(t('land_trusted_photos', { n: ph.photos })) + '</span></div>';
        }).join('');
        sec.hidden = false;
      }
    } catch { /* trusted stays hidden */ }
    try {
      const d = await api('/api/testimonials');
      const sec = document.getElementById('testi-sec');
      if (sec && d && Array.isArray(d.testimonials) && d.testimonials.length) {
        sec.innerHTML =
          '<h2>' + esc(t('testi_title')) + '</h2><div class="testi-grid">' +
          d.testimonials.map((rv) => {
            const stars = Number.isInteger(rv.rating) && rv.rating >= 1 && rv.rating <= 5
              ? '<div class="testi-stars">' + '★'.repeat(rv.rating) + '☆'.repeat(5 - rv.rating) + '</div>' : '';
            const who = esc(rv.name || t('testi_anon')) + (rv.gallery ? ' · ' + esc(rv.gallery) : '');
            return '<div class="testi-card">' + stars + '<p class="testi-text">' + esc(rv.text) + '</p><div class="testi-who"><b>' + who + '</b></div></div>';
          }).join('') +
          '</div>';
        sec.hidden = false;
        if (typeof refreshDeck === 'function') refreshDeck();
      }
    } catch { /* testimonials stay hidden */ }
  }

  // ---- examples: Pixells-style sample galleries ----
  // Cards look like the Pixells gallery index: a photo strip on top and
  // the couple names in serif below. Clicking a card opens a demo gallery
  // built from built-in sample data — REAL session photos (Unsplash),
  // clearly marked as a demo.
  const EX_DEMOS = [
    { slug: 'elle-matt', bride: 'Elle', groom: 'Matt', kind: 'ex_kind_wedding', font: 'Cormorant Garamond', sections: ['ex_sec_ceremony', 'ex_sec_photoshoot'],
      cover: 'photo-1519741497674-611481863552',
      photos: ['photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf', 'photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954'],
      reviews: [{ name: 'Emma', rating: 5, textKey: 'ex_rev_emma' }, { name: 'James', rating: 5, textKey: 'ex_rev_james' }] },
    { slug: 'sara-omar', bride: 'Sara', groom: 'Omar', kind: 'ex_kind_wedding', font: 'Great Vibes', sections: ['ex_sec_ceremony', 'ex_sec_photoshoot'],
      cover: 'photo-1520854221256-17451cc331bf',
      photos: ['photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954', 'photo-1522098543979-ffc7f79a56c4', 'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac', 'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2'],
      reviews: [{ name: 'Laila', rating: 5, textKey: 'ex_rev_sara_1' }, { name: 'Karim', rating: 4, textKey: 'ex_rev_sara_2' }] },
    { slug: 'layla-karim', bride: 'Layla', groom: 'Karim', kind: 'ex_kind_engagement', font: 'Marcellus', sections: ['ex_sec_engagement', 'ex_sec_photoshoot'],
      cover: 'photo-1595407753234-0882f1e77954',
      photos: ['photo-1522098543979-ffc7f79a56c4', 'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac', 'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2', 'photo-1519741497674-611481863552', 'photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf', 'photo-1522673607200-164d1b6ce486'],
      reviews: [{ name: 'Nour', rating: 5, textKey: 'ex_rev_nour' }] },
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
  // Demo galleries store i18n KEYS (kind / sections / review text) so the
  // text follows the language — resolved here with literal t() calls so
  // the i18n coverage check sees every key.
  function exKindLabel(k) { return k === 'ex_kind_engagement' ? t('ex_kind_engagement') : t('ex_kind_wedding'); }
  function exSecLabel(s) { if (s === 'ex_sec_photoshoot') return t('ex_sec_photoshoot'); if (s === 'ex_sec_engagement') return t('ex_sec_engagement'); return t('ex_sec_ceremony'); }
  function exRevLabel(k) { if (k === 'ex_rev_james') return t('ex_rev_james'); if (k === 'ex_rev_nour') return t('ex_rev_nour'); return t('ex_rev_emma'); }
  function renderExamples() {
    contentEl().innerHTML =
      '<div class="page-head"><div><h1>' + esc(t('ex_title')) + '</h1><p>' + esc(t('ex_sub')) + '</p></div></div>' +
      '<div class="ex-grid">' + EX_DEMOS.map((d, i) =>
        '<a class="ex-demo" href="#/examples/' + d.slug + '">' +
          exStrip(d, i) +
          '<div class="ex-demo-body"><div class="ex-demo-kind">' + esc(exKindLabel(d.kind)) + '</div>' +
          '<div class="ex-demo-title" style="font-family:\'' + esc(d.font) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(d.bride + ' & ' + d.groom) + '</div>' +
          '<div class="ex-demo-sections">' + d.sections.map((s) => esc(exSecLabel(s))).join(' · ') + '</div></div></a>'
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
      tiles += '<div class="file ex-tile t' + ((i % 4) + 1) + '" style="height:' + heights[i % heights.length] + 'px">' + sessionImg(pid, 800, d.bride + ' & ' + d.groom) + '</div>';
    }
    const avg = (d.reviews.reduce((a, r) => a + r.rating, 0) / d.reviews.length).toFixed(1);
    const avgStars = '★'.repeat(Math.round(avg)) + '☆'.repeat(5 - Math.round(avg));
    view.innerHTML =
      '<div class="pub">' +
        '<section class="pub-hero pub-hero-demo">' +
          '<span class="badge ex-demo-badge">' + esc(t('ex_demo_badge')) + '</span>' +
          '<div class="pub-hero-photo"><div class="ex-cover-ph">' + sessionImg(d.cover, 1200, d.bride + ' & ' + d.groom) + '</div></div>' +
          '<div class="pub-hero-panel"><div class="pub-hero-frame">' +
            '<div class="pub-hero-eyebrow latin">SHOTAK</div>' +
            '<h1 class="pub-hero-title pub-hero-title-latin" style="font-family:\'' + esc(d.font) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(d.bride + ' & ' + d.groom) + '</h1>' +
            '<p class="pub-hero-sub">' + esc(exKindLabel(d.kind)) + ' · ' + esc(String(d.photos.length)) + ' ' + esc(t('pub_photos')) + '</p>' +
          '</div></div>' +
          '<button class="pub-hero-scroll" type="button" aria-label="' + esc(t('scroll_photos')) + '">⌄</button>' +
        '</section>' +
        '<div class="pubgrid">' + tiles + '</div>' +
        '<div class="reviews section-card"><h2>' + esc(t('pub_reviews_title')) + '</h2>' +
          '<div class="reviews-avg"><span class="review-stars big">' + avgStars + '</span><span>' + avg + ' · ' + esc(t('pub_reviews_count', { n: d.reviews.length })) + '</span></div>' +
          '<div class="reviews-list">' + d.reviews.map((r) => '<div class="review-card"><div class="review-head"><span class="review-name">' + esc(r.name) + '</span><span class="review-stars">' + '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) + '</span></div><p class="review-text">' + esc(r.textKey ? exRevLabel(r.textKey) : r.text) + '</p></div>').join('') + '</div></div>' +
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
        '<div id="contact-done" hidden><p class="ok" style="color:var(--ok);font-weight:700">' + esc(t('ct_sent')) + '</p><button class="btn ghost" id="contact-again" type="button">' + esc(t('ct_again')) + '</button></div></div>';
    document.getElementById('contact-again').onclick = () => {
      const form = document.getElementById('f-contact');
      if (form) { form.reset(); form.style.display = ''; }
      document.getElementById('contact-done').hidden = true;
    };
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

  // ---- persistent app shell (signed-in photographer pages) ----
  // The sidebar + dashboard top bar render once and survive
  // navigation between the photographer's pages; only the main
  // content swaps. route() enters the shell for signed-in pages
  // (#/dashboard, #/gallery/:id, #/examples, #/settings, #/admin)
  // and exits it for public pages (landing, client gallery, auth,
  // static pages, contact), where the global site nav shows again.
  // The sidebar sits on the inline-start side (right in Arabic,
  // left in English); the top bar holds the search, the activity
  // bell and the profile chip — exactly as the dashboard had them.
  let shellOn = false;
  let shellLang = null;
  let shellMode = null;
  let shellDocBound = false;
  let shellGalleryCount = null;
  let pendingOpenNew = false;
  // Gallery detail page state: which rail tab is open ('settings' by
  // default, like Pixells), the loaded gallery + summaries the rail
  // renders from, and the photo-grid filter / tile size.
  let railTab = 'settings';
  // Which gallery sub-page the main area shows: 'grid' (the photo grid)
  // or one of the rail sub-pages (sharing / downloads / ai / cover /
  // font / theme / gridstyle / analytics-*). Resets when the gallery changes.
  let gdView = 'grid';
  // Design preview: desktop (full width) or mobile (380px frame).
  let gdPreviewMode = 'desktop';
  // Theme page: the "More" card reveals the second row of palettes.
  let gdThemeMore = false;
  // Analytics page: the loaded rows for the current tab + period.
  let gdAnalytics = null;
  let gdAnalyticsDays = 'all';
  // Owner AI scan: one scan at a time.
  let aiScanning = false;
  let gdData = null;
  let gdFilter = 'all';
  let gdCompact = false;
  // Owner no-ZIP queue: 5 photos per tap (see downloadOwnerNozip).
  // Resets whenever the gallery re-renders, so a stale queue never
  // downloads photos that were deleted or filtered out meanwhile.
  let gdNozipQueue = [];
  let gdNozipTotal = 0;
  // Gallery sections: which section new uploads go to (null =
  // uncategorized). Survives re-renders like the filter; resets when
  // switching galleries or when the section no longer exists.
  let gdSection = null;
  let gdSectionGalId = null;

  function shellAvatarHtml() {
    const who = me.name || me.email || '';
    const initial = (who || '?').trim().charAt(0).toUpperCase();
    return me.logo_url
      ? '<img class="dash-avatar-img" src="' + esc(me.logo_url) + '" alt="">'
      : '<span class="dash-avatar">' + esc(initial) + '</span>';
  }

  // Thin line icons (stroke style, like Pixells' sidebar): 24x24,
  // stroke currentColor, used in the sidebar nav, QA cards and stat
  // cards. No text inside, so they need no translation.
  const IC = {
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
    images: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 11.5l2 2 4-4"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="18" x2="14" y2="18"/></svg>',
    sort: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4v16"/><path d="M4 13l3 3 3-3"/><path d="M17 20V4"/><path d="M14 7l3-3 3 3"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22C6.49 22 2 16.97 2 12S6.49 2 12 2s10 4.04 10 9c0 3-2.5 5-5 5h-2.5c-1.1 0-2 .9-2 2 0 1.1.9 2 2 2H17c.55 0 1 .45 1 1 0 1.1-.9 1-2 1z"/><circle cx="7.5" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="11" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1" fill="currentColor" stroke="none"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>',
    chevR: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
    font: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
  };

  // The sidebar is the main nav on most photographer pages — but on
  // the gallery detail page (Pixells) it becomes the gallery's
  // settings rail instead: cover preview, analytics/design/settings
  // tabs, and the user chip at the bottom. Same element, same
  // position, same mobile drawer — only the content swaps. The rail
  // panels are filled by renderRail() once the gallery loads.
  function shellHtml(mode) {
    const who = me.name || me.email || '';
    const mobilebar = '<div class="dash-mobilebar"><button class="dash-side-toggle" id="dash-side-toggle" type="button" aria-label="' + esc(t('nav_menu')) + '">☰</button><a class="dash-brand" href="#/dashboard"><img class="brand-mark" src="/api/site-logo.png" alt="Shotak"><span class="brand-name">Shotak</span></a>' + dashLangToggleHtml('dash-lang-toggle-m') + '</div>';
    const userChip = '<a class="dash-user" href="#/settings">' + shellAvatarHtml() +
      '<span class="dash-user-meta"><b>' + esc(who) + '</b><span>' + esc(me.email || '') + '</span></span><span class="dash-user-chev" aria-hidden="true">‹</span></a>';
    if (mode === 'rail') return '<div class="dash-shell">' +
      '<aside class="dash-side gd-rail" id="dash-side">' +
        '<button class="gd-rail-collapse" id="gd-rail-collapse" type="button" aria-label="' + esc(t('gd_rail_collapse')) + '">' + IC.chevR + '</button>' +
        '<div class="gd-rail-cover" id="gd-rail-cover"></div>' +
        '<div class="gd-rail-tabs" role="tablist">' +
          '<button class="gd-rail-tab" type="button" data-rail-tab="analytics" role="tab" aria-label="' + esc(t('gd_rail_analytics')) + '">' + IC.chart + '</button>' +
          '<button class="gd-rail-tab" type="button" data-rail-tab="design" role="tab" aria-label="' + esc(t('gd_rail_design')) + '">' + IC.palette + '</button>' +
          '<button class="gd-rail-tab on" type="button" data-rail-tab="settings" role="tab" aria-label="' + esc(t('gd_rail_settings')) + '">' + IC.gear + '</button>' +
        '</div>' +
        '<div class="gd-rail-panel" id="gd-rail-panel"></div>' +
        dashLangToggleHtml('dash-lang-toggle') +
        userChip +
      '</aside>' +
      '<div class="dash-main">' + mobilebar + '<div id="app-content"></div></div>' +
    '</div>';
    return '<div class="dash-shell">' +
      '<aside class="dash-side" id="dash-side">' +
        '<a class="dash-brand" href="#/dashboard"><img class="brand-mark" src="/api/site-logo.png" alt="Shotak"><span class="brand-name">Shotak</span></a>' +
        '<nav class="dash-nav">' +
          '<a href="#/dashboard" data-shell-nav="dashboard">' + IC.grid + '<span>' + esc(t('dash_side_dash')) + '</span></a>' +
          '<a href="#/galleries" data-shell-nav="galleries">' + IC.image + '<span>' + esc(t('nav_galleries')) + '</span><span class="dash-nav-count" id="dash-nav-count" hidden></span></a>' +
          '<a href="#/examples" data-shell-nav="examples">' + IC.images + '<span>' + esc(t('nav_examples')) + '</span></a>' +
          '<a href="#/settings" data-shell-nav="settings">' + IC.sliders + '<span>' + esc(t('nav_settings')) + '</span></a>' +
          (me.isAdmin ? '<a href="#/admin" data-shell-nav="admin">' + IC.shield + '<span>' + esc(t('nav_admin')) + '</span></a>' : '') +
        '</nav>' +
        dashLangToggleHtml('dash-lang-toggle') +
        userChip +
      '</aside>' +
      '<div class="dash-main">' + mobilebar + '<div id="app-content"></div></div>' +
    '</div>';
  }

  // Where page content goes: the shell's main area while the shell is
  // up, the plain page container on public pages.
  function contentEl() {
    const app = shellOn && document.getElementById('app-content');
    return app || view;
  }

  function setShellActive(key) {
    document.querySelectorAll('[data-shell-nav]').forEach((a) => {
      a.classList.toggle('active', a.getAttribute('data-shell-nav') === key);
    });
  }

  // Keep the sidebar's user chip in sync with the signed-in
  // photographer (name/logo can change in settings).
  function syncShellUser() {
    if (!me) return;
    const who = me.name || me.email || '';
    const user = document.querySelector('.dash-user');
    if (user) user.innerHTML = shellAvatarHtml() + '<span class="dash-user-meta"><b>' + esc(who) + '</b><span>' + esc(me.email || '') + '</span></span><span class="dash-user-chev" aria-hidden="true">‹</span>';
  }

  function updateNavCountBadge() {
    const navCount = document.getElementById('dash-nav-count');
    if (!navCount) return;
    if (shellGalleryCount > 0) {
      navCount.textContent = String(shellGalleryCount);
      navCount.hidden = false;
    } else {
      navCount.hidden = true;
    }
  }

  // Galleries count for the sidebar badge: the dashboard fills it from
  // the list it already loads; other shell pages fetch it once.
  async function ensureNavCount() {
    if (shellGalleryCount != null) { updateNavCountBadge(); return; }
    try {
      const d = await api('/api/galleries');
      shellGalleryCount = d.galleries.length;
    } catch { shellGalleryCount = 0; }
    updateNavCountBadge();
  }

  function bindShellElements() {
    const side = document.getElementById('dash-side');
    bindDashLangToggles();
    document.getElementById('dash-side-toggle').onclick = (e) => {
      e.stopPropagation();
      side.classList.toggle('open');
    };
    side.querySelectorAll('a').forEach((a) => { a.addEventListener('click', () => side.classList.remove('open')); });
    // Gallery rail: collapse to a slim icon strip (desktop only), and
    // the three tabs switch the panel. Clicking a tab while collapsed
    // expands the rail first.
    const collapseBtn = document.getElementById('gd-rail-collapse');
    if (collapseBtn) collapseBtn.onclick = () => side.classList.toggle('rail-collapsed');
    document.querySelectorAll('[data-rail-tab]').forEach((b) => {
      b.onclick = () => {
        side.classList.remove('rail-collapsed');
        railTab = b.getAttribute('data-rail-tab');
        document.querySelectorAll('[data-rail-tab]').forEach((x) => x.classList.toggle('on', x === b));
        // Switching tabs opens the first sub-page of that tab (the
        // grid stays reachable from the rail menu's Gallery item).
        if (gdData && gdData.g) {
          gdView = firstViewForTab(railTab);
          renderRail();
          renderGdMain();
        } else {
          renderRail();
        }
      };
    });
  }

  // Sidebar drawer on phones: it closes on Escape or on a tap outside
  // it. The document listeners are bound once so repeated shell builds
  // (language switches) do not stack them.
  function bindShellDocumentOnce() {
    if (shellDocBound) return;
    shellDocBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const s = document.getElementById('dash-side');
      if (s) s.classList.remove('open');
    });
    document.addEventListener('click', (e) => {
      const s = document.getElementById('dash-side');
      if (!s || !s.classList.contains('open')) return;
      if (e.target.closest('.dash-side, .dash-side-toggle')) return;
      s.classList.remove('open');
    });
  }

  // Enter the shell for a photographer page: build it once (or rebuild
  // it when the language changed or the mode switched between the main
  // nav and the gallery rail), then only switch the active nav item —
  // the sidebar never re-renders or flickers between shell pages.
  function ensureShell(activeKey, mode = 'nav') {
    if (!shellOn || shellLang !== lang || shellMode !== mode) {
      view.innerHTML = shellHtml(mode);
      shellLang = lang;
      shellMode = mode;
      shellOn = true;
      document.body.classList.add('app-shell');
      bindShellElements();
      bindShellDocumentOnce();
    }
    syncShellUser();
    setShellActive(activeKey);
    if (activeKey !== 'dashboard') ensureNavCount();
  }

  // Leave the shell for a public page: drop the frame and the class
  // that hides the global nav, so the page renders as before.
  function exitShell() {
    if (!shellOn) return;
    shellOn = false;
    shellMode = null;
    document.body.classList.remove('app-shell');
    view.innerHTML = '';
  }

  // ---- dashboard ----
  // Welcome heading, quick-action cards and a performance summary
  // built from data already on the page. Below that, the
  // create-gallery form, the gallery cards and the activity feed work
  // exactly as before. The frame around it (sidebar + top bar) is the
  // persistent app shell above; this function renders content only.
  // ---- dashboard overview (the Pixells screenshot) ----
  // Welcome + storage pill on the top row, quick actions, and a
  // two-card performance summary (active galleries + monthly views —
  // both real numbers). The gallery work (create form, grid,
  // activity) lives on its own #/galleries page below.
  async function renderDashboard() {
    const who = me.name || me.email || '';
    contentEl().innerHTML =
      '<div class="dash-top-row">' +
        '<div class="dash-welcome"><h1>' + esc(t('dash_welcome', { name: who })) + '</h1><p>' + esc(t('dash_welcome_sub')) + '</p></div>' +
        '<div id="dash-storage-pill"></div>' +
      '</div>' +
      '<div id="dash-qa"></div>' +
      '<div id="dash-perf"></div>';
    let data = { galleries: [] };
    let galleriesOk = true;
    try { data = await api('/api/galleries'); } catch { galleriesOk = false; }
    let monthlyViews = 0;
    try { const act = await api('/api/me/activity'); monthlyViews = Number(act.monthlyOpens) || 0; } catch { monthlyViews = 0; }
    // Quick actions: new gallery (opens the galleries page and focuses
    // the create form), copy the newest gallery link (galleries arrive
    // newest first), examples, and settings for photographers / the
    // admin panel for admins.
    const qa = document.getElementById('dash-qa');
    qa.innerHTML =
      '<section class="dash-section"><h2>' + esc(t('dash_qa_title')) + '</h2><div class="dash-qa-row">' +
        '<button class="dash-qa-card" id="qa-new" type="button"><span class="qa-ic">' + IC.plus + '</span><b>' + esc(t('dash_qa_new')) + '</b><span>' + esc(t('dash_qa_new_d')) + '</span></button>' +
        (data.galleries.length ? '<button class="dash-qa-card" id="qa-copy" type="button"><span class="qa-ic">' + IC.link + '</span><b>' + esc(t('dash_qa_copy')) + '</b><span>' + esc(t('dash_qa_copy_d')) + '</span></button>' : '') +
        '<a class="dash-qa-card" href="#/examples"><span class="qa-ic">' + IC.images + '</span><b>' + esc(t('dash_qa_examples')) + '</b><span>' + esc(t('dash_qa_examples_d')) + '</span></a>' +
        (me.isAdmin
          ? '<a class="dash-qa-card" href="#/admin"><span class="qa-ic">' + IC.shield + '</span><b>' + esc(t('dash_qa_admin')) + '</b><span>' + esc(t('dash_qa_admin_d')) + '</span></a>'
          : '<a class="dash-qa-card" href="#/settings"><span class="qa-ic">' + IC.sliders + '</span><b>' + esc(t('dash_qa_settings')) + '</b><span>' + esc(t('dash_qa_settings_d')) + '</span></a>') +
      '</div></section>';
    document.getElementById('qa-new').onclick = () => { pendingOpenNew = true; location.hash = '#/galleries'; };
    const qaCopy = document.getElementById('qa-copy');
    if (qaCopy) qaCopy.onclick = () => copyText(data.galleries[0].link, t('toast_link_copied'));
    // Performance summary: active galleries + monthly views (real
    // numbers). Pixells style: the big number above the label, with a
    // brown icon square at the inline-start side.
    const activeCount = data.galleries.filter((g) => Date.now() <= new Date(g.expires_at).getTime()).length;
    const perf = document.getElementById('dash-perf');
    perf.innerHTML =
      '<section class="dash-section"><h2>' + esc(t('dash_perf_title')) + '</h2><div class="dash-perf-row">' +
        '<div class="dash-stat"><span class="dash-stat-ic">' + IC.image + '</span><span class="dash-stat-tx"><span class="dash-stat-num">' + activeCount + '</span><span class="dash-stat-label">' + esc(t('dash_stat_active')) + '</span></span></div>' +
        '<div class="dash-stat"><span class="dash-stat-ic">' + IC.eye + '</span><span class="dash-stat-tx"><span class="dash-stat-num">' + monthlyViews + '</span><span class="dash-stat-label">' + esc(t('dash_stat_views')) + '</span></span></div>' +
      '</div></section>';
    // Galleries count badge on the sidebar nav (real number, like
    // the count badge on Pixells' Galleries item).
    shellGalleryCount = data.galleries.length;
    updateNavCountBadge();
    // Storage pill: the admin overview's per-photographer GB — real
    // numbers, but only when the call succeeds for the current user
    // (admins only). Anyone else simply sees no pill.
    if (me.isAdmin) loadDashboardStorage();
    if (!galleriesOk) {
      const row = document.querySelector('.dash-top-row');
      if (row) { const p = document.createElement('p'); p.className = 'err'; p.textContent = t('dash_load_err'); row.after(p); }
    }
  }
  // ---- my galleries ----
  // Pixells-style galleries page: title + one real tab, a filter row
  // (search / event date / status / sort), a dashed create card first
  // in the grid, then one card per gallery — big cover photo, event
  // date, title + status dot — and the activity feed below. Creating
  // a gallery opens the "new gallery" modal (name + event date +
  // client password + duration). Reached from the sidebar.
  async function renderGalleries() {
    contentEl().innerHTML =
      '<div class="page-head"><div><h1>' + esc(t('dash_title')) + '</h1></div></div>' +
      '<div class="gal-tabs" role="tablist"><span class="gal-tab on" role="tab" aria-selected="true">' + esc(t('gal_tab')) + '</span></div>' +
      '<div id="dash-body"><p class="hint">' + esc(t('loading')) + '</p></div>';
    const body = document.getElementById('dash-body');
    let data;
    try {
      data = await api('/api/galleries');
    } catch (err) {
      body.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      return;
    }
    // Galleries count badge on the sidebar nav (real number, like
    // the count badge on Pixells' Galleries item).
    shellGalleryCount = data.galleries.length;
    updateNavCountBadge();
    const galData = data.galleries;
    const filters = { q: '', status: 'all', date: '', sort: 'newest' };

    // One gallery card: big cover photo (or a neutral block when the
    // gallery is empty), the event date under it, then the title with
    // a status dot. Corner icon buttons copy the client link / delete
    // the gallery; clicking the card itself opens it.
    function galCardHtml(g) {
      const expired = Date.now() > new Date(g.expires_at).getTime();
      const published = g.published !== false;
      const status = expired ? 'expired' : (published ? 'active' : 'unpublished');
      const photo = g.thumb_file_id
        ? '<img class="gal-photo" loading="lazy" src="' + esc(ownerThumbUrl(g.id, g.thumb_file_id)) + '" alt="" onerror="__shotakImgErr(this)" data-alt-src="' + esc(ownerFileUrl(g.id, g.thumb_file_id, false)) + '">'
        : '<div class="gal-photo gal-photo-empty" aria-hidden="true"></div>';
      return '<article class="gal-card" tabindex="0" role="link" data-title="' + esc(g.title.toLowerCase()) + '" data-status="' + status + '" data-event="' + esc(g.event_date || '') + '" data-id="' + g.id + '">' +
        '<div class="gal-photo-wrap">' + photo +
          '<button class="gal-corner" type="button" data-copy-link="' + esc(g.link) + '" aria-label="' + esc(t('copy_link')) + '">' + IC.link + '</button>' +
          '<button class="gal-corner gal-corner-del" type="button" data-del="' + g.id + '" aria-label="' + esc(t('delete_btn')) + '">' + ICO_TRASH + '</button>' +
        '</div>' +
        (g.event_date ? '<p class="gal-date">' + esc(fmtEventDate(g.event_date)) + '</p>' : '') +
        '<h3 class="gal-title"><span class="gal-dot ' + (status === 'active' ? 'active' : 'expired') + '" title="' + esc(t(status === 'active' ? 'badge_active' : (status === 'expired' ? 'badge_expired' : 'gal_status_unpublished'))) + '"></span>' + esc(g.title) + '</h3>' +
      '</article>';
    }

    function renderGalCards() {
      const grid = document.getElementById('dash-grid');
      if (!grid) return;
      let list = galData.filter((g) => {
        if (filters.q && !g.title.toLowerCase().includes(filters.q)) return false;
        if (filters.status !== 'all') {
          const expired = Date.now() > new Date(g.expires_at).getTime();
          const published = g.published !== false;
          if (filters.status === 'active' && (expired || !published)) return false;
          if (filters.status === 'expired' && !expired) return false;
          if (filters.status === 'unpublished' && (expired || published)) return false;
        }
        if (filters.date && g.event_date !== filters.date) return false;
        return true;
      });
      if (filters.sort === 'oldest') list = list.slice().reverse();
      grid.innerHTML =
        '<button class="gal-create" type="button" id="gal-create-card"><span class="gal-create-plus" aria-hidden="true">+</span><span>' + esc(t('gal_create_card')) + '</span></button>' +
        list.map(galCardHtml).join('');
      const nr = document.getElementById('dash-noresults');
      if (nr) nr.hidden = list.length !== 0;
      const createBtn = document.getElementById('gal-create-card');
      if (createBtn) createBtn.onclick = () => openNewGalleryModal();
    }

    body.innerHTML =
      '<div class="gal-filters">' +
        '<label class="gal-search"><span class="gal-search-ic">' + IC.search + '</span><input id="gal-search" type="search" placeholder="' + esc(t('gal_search_ph')) + '" aria-label="' + esc(t('gal_search_ph')) + '"></label>' +
        '<span class="gal-date-filter gal-filter-btn"><span class="gal-filter-ic">' + IC.calendar + '</span><span id="gal-date-label">' + esc(t('gal_filter_event')) + '</span><input type="date" id="gal-date" aria-label="' + esc(t('gal_filter_event')) + '"></span>' +
        '<button class="gal-clear-date" type="button" id="gal-date-clear" aria-label="' + esc(t('gal_clear_date')) + '" hidden>×</button>' +
        '<label class="gal-filter-btn gal-status-wrap"><span class="gal-filter-ic">' + IC.filter + '</span><span>' + esc(t('gal_filter_status')) + '</span><select id="gal-status" aria-label="' + esc(t('gal_filter_status')) + '">' +
          '<option value="all">' + esc(t('gal_status_all')) + '</option>' +
          '<option value="active">' + esc(t('gal_status_active')) + '</option>' +
          '<option value="expired">' + esc(t('gal_status_expired')) + '</option>' +
          '<option value="unpublished">' + esc(t('gal_status_unpublished')) + '</option>' +
        '</select></label>' +
        '<button class="gal-filter-btn" type="button" id="gal-sort"><span class="gal-filter-ic">' + IC.sort + '</span><span id="gal-sort-label">' + esc(t('gal_sort_newest')) + '</span></button>' +
      '</div>' +
      (galData.length
        ? '<div class="gal-grid" id="dash-grid"></div><div id="dash-noresults" class="empty" hidden>' + esc(t('gal_no_results')) + '</div>'
        : '<div class="gal-grid" id="dash-grid"></div><div class="empty">' + esc(t('dash_empty')) + '</div>') +
      '<div id="activity-wrap" style="margin-top:28px"><p class="hint">' + esc(t('loading')) + '</p></div>' +
      // New-gallery modal (Pixells-style): name + event date +
      // client password + duration, Create / Cancel.
      '<div class="gal-modal-backdrop" id="gal-modal" hidden><div class="gal-modal" role="dialog" aria-modal="true" aria-labelledby="gal-modal-title">' +
        '<h2 id="gal-modal-title">' + esc(t('gal_modal_title')) + '</h2>' +
        '<form id="f-new">' +
          '<div class="gal-field"><label for="gal-new-title">' + esc(t('gal_modal_name')) + '</label><input type="text" id="gal-new-title" name="title" required maxlength="100" placeholder="' + esc(t('gal_modal_name_ph')) + '"></div>' +
          '<div class="gal-field"><label for="gal-new-date">' + esc(t('gal_modal_date')) + ' *</label><input type="date" id="gal-new-date" name="event_date" required></div>' +
          '<div class="gal-field"><label for="gal-new-password">' + esc(t('f_password')) + '</label><input type="text" id="gal-new-password" name="password" required minlength="4" maxlength="32" placeholder="' + esc(t('ph_password_min4')) + '"></div>' +
          '<div class="gal-field"><label for="gal-new-duration">' + esc(t('f_duration')) + '</label><select id="gal-new-duration" name="expiresInDays"><option value="7">' + esc(t('dur_7')) + '</option><option value="30" selected>' + esc(t('dur_30')) + '</option><option value="90">' + esc(t('dur_90')) + '</option></select></div>' +
          '<p class="err" id="e-new"></p>' +
          '<div class="gal-modal-actions"><button class="btn ghost" type="button" id="gal-modal-cancel">' + esc(t('gal_cancel')) + '</button><button class="btn accent" type="submit">' + esc(t('create_gallery')) + '</button></div>' +
        '</form></div></div>';

    renderGalCards();

    // Filters: search by title, event date, status, newest/oldest.
    const search = document.getElementById('gal-search');
    if (search) search.oninput = (e) => { filters.q = e.target.value.trim().toLowerCase(); renderGalCards(); };
    const dateInput = document.getElementById('gal-date');
    const dateLabel = document.getElementById('gal-date-label');
    const dateClear = document.getElementById('gal-date-clear');
    if (dateInput) dateInput.onchange = () => {
      filters.date = dateInput.value;
      if (dateLabel) dateLabel.textContent = filters.date ? fmtEventDate(filters.date) : t('gal_filter_event');
      if (dateClear) dateClear.hidden = !filters.date;
      renderGalCards();
    };
    if (dateClear) dateClear.onclick = () => {
      filters.date = '';
      if (dateInput) dateInput.value = '';
      if (dateLabel) dateLabel.textContent = t('gal_filter_event');
      dateClear.hidden = true;
      renderGalCards();
    };
    const statusSel = document.getElementById('gal-status');
    if (statusSel) statusSel.onchange = () => { filters.status = statusSel.value; renderGalCards(); };
    const sortBtn = document.getElementById('gal-sort');
    const sortLabel = document.getElementById('gal-sort-label');
    if (sortBtn) sortBtn.onclick = () => {
      filters.sort = filters.sort === 'newest' ? 'oldest' : 'newest';
      if (sortLabel) sortLabel.textContent = filters.sort === 'newest' ? t('gal_sort_newest') : t('gal_sort_oldest');
      renderGalCards();
    };

    // Card clicks (delegated, so re-renders keep working): corner
    // buttons copy / delete, anywhere else opens the gallery.
    const grid = document.getElementById('dash-grid');
    if (grid) grid.onclick = async (e) => {
      const copyBtn = e.target.closest('[data-copy-link]');
      if (copyBtn) { e.stopPropagation(); copyText(copyBtn.getAttribute('data-copy-link'), t('toast_link_copied')); return; }
      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        e.stopPropagation();
        if (!confirm(t('confirm_del_gallery'))) return;
        try {
          const del = await api('/api/galleries/' + delBtn.getAttribute('data-del'), { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast(t('toast_cloud_fail_gallery'));
          else toast(t('toast_gallery_deleted'));
          renderGalleries();
        } catch (err) { toast(err.message); }
        return;
      }
      const card = e.target.closest('.gal-card');
      if (card) location.hash = '#/gallery/' + card.getAttribute('data-id');
    };
    // Keyboard: Enter / Space on a card opens it, exactly like a
    // click. The corner copy/delete buttons keep their own keys —
    // a keypress on them never opens the gallery.
    if (grid) grid.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('[data-copy-link],[data-del]')) return;
      const card = e.target.closest('.gal-card');
      if (card) { e.preventDefault(); location.hash = '#/gallery/' + card.getAttribute('data-id'); }
    };

    // New-gallery modal: open / close / submit.
    const modal = document.getElementById('gal-modal');
    const modalForm = document.getElementById('f-new');
    function openNewGalleryModal() {
      if (!modal) return;
      modal.hidden = false;
      const inp = document.getElementById('gal-new-title');
      if (inp) inp.focus({ preventScroll: true });
    }
    function closeNewGalleryModal() { if (modal) modal.hidden = true; }
    if (modal) {
      modal.addEventListener('click', (e) => { if (e.target === modal) closeNewGalleryModal(); });
      modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNewGalleryModal(); });
    }
    const cancelBtn = document.getElementById('gal-modal-cancel');
    if (cancelBtn) cancelBtn.onclick = () => closeNewGalleryModal();
    if (modalForm) modalForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-new');
      errEl.textContent = '';
      const dateVal = String(fd.get('event_date') || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal) || Number.isNaN(new Date(dateVal + 'T00:00:00').getTime())) {
        errEl.textContent = t('gal_modal_date_bad');
        return;
      }
      try {
        const d = await api('/api/galleries', { method: 'POST', body: JSON.stringify({ title: fd.get('title'), event_date: dateVal, password: fd.get('password'), expiresInDays: Number(fd.get('expiresInDays')) }) });
        toast(t('toast_gallery_created'));
        copyText(d.link, t('toast_gallery_created_copied'));
        closeNewGalleryModal();
        renderGalleries();
      } catch (err) { errEl.textContent = err.message; }
    };

    loadActivity();
    // The dashboard's "new gallery" quick action lands here and
    // opens the create modal.
    if (pendingOpenNew) {
      pendingOpenNew = false;
      openNewGalleryModal();
    }
  }

  // ---- dashboard storage (admins only) ----
  // The admin overview already computes per-photographer GB from the
  // bucket (or the DB fallback); the dashboard reuses that real number
  // for the current user only. Any failure (non-admin, no entry)
  // leaves the block empty — no invented number, ever.
  // Storage pill for the dashboard's top row (admins only): the
  // photographer's real usage from the admin overview, in the same
  // pill shape as Pixells' storage indicator. The upgrade button
  // opens the admin panel, where the full storage breakdown lives —
  // there is no paid upgrade product yet. No pill for non-admins:
  // nothing is invented.
  async function loadDashboardStorage() {
    const wrap = document.getElementById('dash-storage-pill');
    if (!wrap) return;
    let ov;
    try { ov = await api('/api/admin/overview'); } catch { return; }
    const mine = (ov.storage?.byUser || []).find((u) => Number(u.userId) === Number(me.id));
    if (!mine) return;
    const usedGB = Number(mine.gb) || 0;
    wrap.innerHTML =
      '<div class="dash-storage-pill"><span class="dash-storage-pill-ic">' + IC.cloud + '</span>' +
      '<span>' + esc(fmtSize(usedGB)) + ' ' + esc(t('dash_storage_of', { total: '10 ' + t('dash_gb_unit') })) + '</span>' +
      '<button class="btn" type="button" onclick="location.hash=\'#/admin\'">' + esc(t('dash_upgrade')) + '</button></div>';
  }

  // ---- activity (in-app notifications: opens / downloads / zips) ----
  async function loadActivity() {
    const wrap = document.getElementById('activity-wrap');
    if (!wrap) return;
    let data = { events: [] };
    try { data = await api('/api/me/activity'); } catch { wrap.innerHTML = ''; return; }
    const events = data.events || [];
    const today = new Date().toDateString();
    const todayCount = events.filter((e) => new Date(e.created_at).toDateString() === today).length;
    if (!events.length) {
      wrap.innerHTML = '<div class="card activity"><h2>' + esc(t('act_title')) + '</h2><p class="sub">' + esc(t('act_empty')) + '</p></div>';
      return;
    }
    const icons = { open: '👁️', download: '⬇️', zip: '📦' };
    const verbs = {
      open: (e) => t('act_open', { title: e.gallery_title }),
      download: (e) => e.filename ? t('act_dl_photo_named', { file: e.filename, title: e.gallery_title }) : t('act_dl_photo', { title: e.gallery_title }),
      zip: (e) => t('act_zip', { title: e.gallery_title }),
    };
    wrap.innerHTML = '<div class="card activity"><h2>' + esc(t('act_title')) + ' <span class="badge act-chip">' + esc(t('act_today', { n: todayCount })) + '</span></h2>' +
      events.map((e) =>
        '<div class="act-row"><span class="ic">' + (icons[e.type] || '•') + '</span>' +
        '<span class="tx">' + esc((verbs[e.type] || (() => ''))(e)) + '</span>' +
        '<span class="tm">' + esc(relTime(e.created_at)) + '</span></div>'
      ).join('') + '</div>';
  }

  // ---- owner admin panel ----
  // Admin-only (#/admin): overview stats + the storage indicator as the
  // hero (real bucket GB vs the 10 GB free tier, Shotak vs Mirsal split)
  // + per-photographer storage + users + all galleries + contact inbox.
  // Non-admins see a 403-style message in the UI (the server also
  // enforces 403, so this is presentation only).
  async function renderAdmin(opts) {
    const o = opts || {};
    const pageU = o.pageU || 1, pageG = o.pageG || 1, pageM = o.pageM || 1;
    const fresh = !!o.fresh;
    if (!me.isAdmin) {
      contentEl().innerHTML = '<div class="page-head"><div><h1>' + esc(t('adm_title')) + '</h1></div></div>' +
        '<div class="card"><p class="err">' + esc(t('adm_denied')) + '</p><p class="sub">' + esc(t('adm_denied_sub')) + '</p></div>';
      return;
    }
    contentEl().innerHTML = '<div class="page-head"><div><h1>' + esc(t('adm_title')) + '</h1><p>' + esc(t('adm_sub')) + '</p></div></div><div id="admin-body"><p class="hint">' + esc(t('loading')) + '</p></div>';
    const body = document.getElementById('admin-body');
    let ov, users, galleries, msgs;
    try {
      ov = await api('/api/admin/overview' + (fresh ? '?fresh=1' : ''));
    } catch (err) {
      body.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      return;
    }
    try { users = await api('/api/admin/users?page=' + pageU + '&limit=20'); } catch { users = { users: [], page: 1, pages: 1, total: 0 }; }
    try { galleries = await api('/api/admin/galleries?page=' + pageG + '&limit=20'); } catch { galleries = { galleries: [], page: 1, pages: 1, total: 0 }; }
    try { msgs = await api('/api/admin/messages?page=' + pageM + '&limit=20'); } catch { msgs = { messages: [], page: 1, pages: 1, total: 0 }; }

    const st = ov.storage || {};
    const totalGB = Number(st.bucketTotalGB) || 0;
    const freeGB = Number(st.freeTierGB) || 10;
    const shotakGB = Number(st.shotakGB) || 0;
    const mirsalGB = st.mirsalGB == null ? null : Number(st.mirsalGB);
    const over = totalGB > freeGB;
    // Bar scale: the free tier, or the real total when over it — so the
    // bar never overflows and the split stays proportional.
    const scale = Math.max(freeGB, totalGB);
    const shotakW = Math.min(100, (shotakGB / scale) * 100);
    const mirsalW = mirsalGB == null ? 0 : Math.min(100 - shotakW, (mirsalGB / scale) * 100);
    const shotakPct = totalGB > 0 ? Math.round((shotakGB / totalGB) * 100) : 0;
    const mirsalPct = totalGB > 0 && mirsalGB != null ? Math.round((mirsalGB / totalGB) * 100) : 0;
    const maxUserGB = Math.max(0.0001, ...((st.byUser || []).map((u) => Number(u.gb) || 0)));

    const statCard = (label, value) =>
      '<div class="stat-card"><div class="stat-num">' + esc(String(value)) + '</div><div class="stat-label">' + esc(label) + '</div></div>';

    const pager = (page, pages, total, section) => {
      if (pages <= 1) return '<p class="hint">' + esc(t('adm_showing', { n: total, total })) + '</p>';
      return '<div class="pager">' +
        '<button class="btn sm ghost" data-pager="prev" data-section="' + section + '" ' + (page <= 1 ? 'disabled' : '') + '>' + esc(t('adm_page_prev')) + '</button>' +
        '<span>' + esc(t('adm_page_of', { page, pages })) + '</span>' +
        '<button class="btn sm ghost" data-pager="next" data-section="' + section + '" ' + (page >= pages ? 'disabled' : '') + '>' + esc(t('adm_page_next')) + '</button></div>';
    };

    body.innerHTML =
      '<div class="admin-stats">' +
        statCard(t('adm_stat_users'), ov.totals.users) +
        statCard(t('adm_stat_galleries'), ov.totals.galleries) +
        statCard(t('adm_stat_photos'), ov.totals.photos) +
        statCard(t('adm_stat_expired'), ov.totals.expiredGalleries) +
        statCard(t('adm_stat_msgs'), ov.unreadMessages) +
      '</div>' +
      '<div class="card admin-storage"><h2>' + esc(t('adm_storage_title')) + '</h2>' +
        '<div class="storage-big">' + esc(fmtGB(totalGB)) + ' <span class="storage-of">/ ' + esc(fmtGB(freeGB)) + '</span></div>' +
        '<p class="sub">' + esc(t('adm_storage_used', { used: fmtGB(totalGB), total: fmtGB(freeGB) })) + ' — ' + esc(t('adm_storage_free')) + '</p>' +
        '<div class="storage-bar" role="img" aria-label="' + esc(t('adm_storage_used', { used: fmtGB(totalGB), total: fmtGB(freeGB) })) + '">' +
          '<div class="seg-shotak" style="width:' + shotakW.toFixed(1) + '%"></div>' +
          '<div class="seg-mirsal" style="width:' + mirsalW.toFixed(1) + '%"></div>' +
        '</div>' +
        '<div class="storage-legend">' +
          '<span><i class="dot dot-shotak"></i>' + esc(t('adm_storage_shotak')) + ' — ' + esc(fmtGB(shotakGB)) + ' (' + shotakPct + '%)</span>' +
          '<span><i class="dot dot-mirsal"></i>' + esc(t('adm_storage_mirsal')) + ' — ' + (mirsalGB == null ? '—' : esc(fmtGB(mirsalGB)) + ' (' + mirsalPct + '%)') + '</span>' +
        '</div>' +
        (over ? '<p class="err">' + esc(t('adm_storage_over')) + '</p>' : '') +
        (st.source === 'database' ? '<p class="hint">' + esc(t('adm_storage_db_note')) + '</p>' : '') +
        '<div style="margin-top:12px"><button class="btn sm ghost" id="adm-refresh">' + esc(t('adm_storage_refresh')) + '</button></div>' +
      '</div>' +
      '<div class="card section-card"><h2>' + esc(t('adm_per_user_title')) + '</h2><p class="sub">' + esc(t('adm_per_user_sub')) + '</p>' +
        ((st.byUser || []).length ? '<div class="table-wrap"><table class="admin-table"><thead><tr><th>' + esc(t('adm_col_name')) + '</th><th>' + esc(t('adm_col_galleries')) + '</th><th>' + esc(t('adm_col_photos')) + '</th><th>' + esc(t('adm_col_gb')) + '</th><th></th></tr></thead><tbody>' +
          st.byUser.map((u) =>
            '<tr><td><strong>' + esc(u.name || u.email || ('#' + u.userId)) + '</strong><br><span class="hint">' + esc(u.email || '') + '</span></td>' +
            '<td>' + esc(String(u.galleries)) + '</td><td>' + esc(String(u.photos)) + '</td><td>' + esc(fmtGB(u.gb)) + '</td>' +
            '<td style="min-width:90px"><div class="mini-bar"><i style="width:' + Math.max(1, Math.round(((Number(u.gb) || 0) / maxUserGB) * 100)) + '%"></i></div></td></tr>'
          ).join('') + '</tbody></table></div>' : '<p class="hint">' + esc(t('adm_no_users')) + '</p>') +
      '</div>' +
      '<div class="card section-card"><h2>' + esc(t('adm_users_title')) + '</h2>' +
        ((users.users || []).length ? '<div class="table-wrap"><table class="admin-table"><thead><tr><th>' + esc(t('adm_col_name')) + '</th><th>' + esc(t('adm_col_email')) + '</th><th>' + esc(t('adm_col_joined')) + '</th><th>' + esc(t('adm_col_galleries')) + '</th><th>' + esc(t('adm_col_photos')) + '</th><th>' + esc(t('adm_col_gb')) + '</th></tr></thead><tbody>' +
          users.users.map((u) =>
            '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.email) + '</td><td>' + esc(fmtDate(u.created_at)) + '</td>' +
            '<td>' + esc(String(u.galleries)) + '</td><td>' + esc(String(u.photos)) + '</td><td>' + esc(fmtGB(u.gb)) + '</td></tr>'
          ).join('') + '</tbody></table></div>' + pager(users.page, users.pages, users.total, 'users') : '<p class="hint">' + esc(t('adm_no_users')) + '</p>') +
      '</div>' +
      '<div class="card section-card"><h2>' + esc(t('adm_galleries_title')) + '</h2>' +
        ((galleries.galleries || []).length ? '<div class="table-wrap"><table class="admin-table"><thead><tr><th>' + esc(t('adm_col_title')) + '</th><th>' + esc(t('adm_col_owner')) + '</th><th>' + esc(t('adm_col_photos')) + '</th><th>' + esc(t('adm_col_gb')) + '</th><th>' + esc(t('adm_col_expires')) + '</th><th>' + esc(t('adm_col_status')) + '</th><th></th></tr></thead><tbody>' +
          galleries.galleries.map((g) => {
            const expired = g.expired || Date.now() > new Date(g.expires_at).getTime();
            return '<tr><td><strong>' + esc(g.title) + '</strong><br><a href="' + esc(g.link) + '">' + esc(t('adm_col_link')) + '</a></td>' +
              '<td>' + esc(g.owner_name || g.owner_email || '') + '<br><span class="hint">' + esc(g.owner_email || '') + '</span></td>' +
              '<td>' + esc(String(g.file_count)) + '</td><td>' + esc(fmtGB(g.gb)) + '</td>' +
              '<td>' + esc(fmtDate(g.expires_at)) + '</td>' +
              '<td>' + (expired ? '<span class="badge expired">' + esc(t('adm_status_expired')) + '</span>' : '<span class="badge">' + esc(t('adm_status_active')) + '</span>') + '</td>' +
              '<td><button class="btn sm danger" data-admin-del="' + g.id + '">' + esc(t('delete_btn')) + '</button></td></tr>';
          }).join('') + '</tbody></table></div>' + pager(galleries.page, galleries.pages, galleries.total, 'galleries') : '<p class="hint">' + esc(t('adm_no_galleries')) + '</p>') +
      '</div>' +
      '<div class="card section-card"><h2>' + esc(t('adm_msgs_title')) + '</h2>' +
        ((msgs.messages || []).length ? msgs.messages.map((m) => {
          const readLabel = m.read ? t('adm_msg_mark_unread') : t('adm_msg_mark_read');
          return '<div class="msg-card' + (m.read ? '' : ' msg-unread') + '"><div class="msg-head"><strong>' + esc(m.name) + '</strong> <span class="hint">' + esc(m.email) + ' · ' + esc(fmtDate(m.created_at)) + '</span><span class="msg-actions"><button class="btn sm ghost" data-admin-msg-read="' + m.id + '" data-read="' + (m.read ? 'false' : 'true') + '">' + esc(readLabel) + '</button><button class="btn sm danger" data-admin-msg-del="' + m.id + '">' + esc(t('delete_btn')) + '</button></span></div><p>' + esc(m.message) + '</p></div>';
        }).join('') + pager(msgs.page, msgs.pages, msgs.total, 'messages') : '<p class="hint">' + esc(t('adm_msgs_empty')) + '</p>') +
      '</div>';

    document.getElementById('adm-refresh').onclick = () => renderAdmin({ pageU, pageG, pageM, fresh: true });
    body.querySelectorAll('[data-pager]').forEach((b) => {
      b.onclick = () => {
        const dir = b.getAttribute('data-pager') === 'next' ? 1 : -1;
        const section = b.getAttribute('data-section');
        if (section === 'users') renderAdmin({ pageU: pageU + dir, pageG, pageM });
        else if (section === 'galleries') renderAdmin({ pageU, pageG: pageG + dir, pageM });
        else renderAdmin({ pageU, pageG, pageM: pageM + dir });
      };
    });
    body.querySelectorAll('[data-admin-del]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(t('adm_confirm_del_gallery'))) return;
        try {
          const del = await api('/api/admin/galleries/' + b.getAttribute('data-admin-del'), { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast(t('toast_cloud_fail_gallery'));
          else toast(t('adm_toast_gallery_deleted'));
          renderAdmin({ pageU, pageG, pageM });
        } catch (err) { toast(err.message); }
      };
    });
    body.querySelectorAll('[data-admin-msg-del]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(t('adm_confirm_del_msg'))) return;
        try {
          await api('/api/admin/contact/' + b.getAttribute('data-admin-msg-del'), { method: 'DELETE' });
          toast(t('adm_toast_msg_deleted'));
          renderAdmin({ pageU, pageG, pageM });
        } catch (err) { toast(err.message); }
      };
    });
    body.querySelectorAll('[data-admin-msg-read]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/admin/contact/' + b.getAttribute('data-admin-msg-read'), { method: 'PATCH', body: JSON.stringify({ read: b.getAttribute('data-read') === 'true' }) });
          renderAdmin({ pageU, pageG, pageM });
        } catch (err) { toast(err.message); }
      };
    });
  }

  // ---- gallery detail ----
  // ---- gallery detail rail (Pixells settings rail) ----
  // The sidebar becomes this rail on #/gallery/:id: cover preview on
  // top, analytics / design / settings tabs, user chip at the bottom.
  // Only real Shotak features appear — no store, no AI search (those
  // do not exist in Shotak). The panels render from gdData, set by
  // renderGalleryDetail; switching tabs re-renders in place.
  // Gallery rail (Pixells): the three icon tabs (settings / design /
  // analytics) now open a MENU of sub-pages in the rail; the sub-page
  // itself renders in the main area (renderGdMain). The cover thumb
  // and user chip stay where they were. The old rail panels (settings
  // form, cover/font form, stats list) moved into the sub-pages.
  const GD_MENU = {
    settings: [
      { view: 'sharing', icon: 'share', label: 'gd_menu_sharing' },
      { view: 'downloads', icon: 'download', label: 'gd_menu_downloads' },
      { view: 'ai', icon: 'search', label: 'gd_menu_ai' },
    ],
    design: [
      { view: 'cover', icon: 'image', label: 'gd_menu_cover' },
      { view: 'font', icon: 'font', label: 'gd_menu_font' },
      { view: 'theme', icon: 'palette', label: 'gd_menu_theme' },
      { view: 'gridstyle', icon: 'grid', label: 'gd_menu_grid' },
    ],
    analytics: [
      { view: 'analytics-views', icon: 'eye', label: 'gd_menu_views' },
      { view: 'analytics-downloads', icon: 'download', label: 'gd_menu_downloads' },
      { view: 'analytics-favorites', icon: 'heart', label: 'gd_menu_favorites' },
      { view: 'analytics-shares', icon: 'share', label: 'gd_menu_shares' },
    ],
  };
  function firstViewForTab(tab) { return ((GD_MENU[tab] || [])[0] || {}).view || 'grid'; }
  function railTabForView(view) {
    if (view === 'grid') return railTab;
    for (const tab of Object.keys(GD_MENU)) {
      if (GD_MENU[tab].some((i) => i.view === view)) return tab;
    }
    return 'settings';
  }
  function renderRail() {
    // On the grid no rail tab is active — the rail menu's Gallery item
    // carries the highlight there. Enforce it on every render so a
    // stale tab highlight never survives a return to the grid (cover
    // click or menu click); on a sub-page the tab for railTab stays on.
    document.querySelectorAll('[data-rail-tab]').forEach((x) => x.classList.toggle('on', gdView !== 'grid' && x.getAttribute('data-rail-tab') === railTab));
    const panel = document.getElementById('gd-rail-panel');
    const coverBox = document.getElementById('gd-rail-cover');
    if (!panel) return;
    const d = gdData;
    if (coverBox) {
      if (d && d.g) {
        const cover = d.g.files.find((f) => f.id === Number(d.g.cover_file_id));
        const first = cover || d.g.files[0];
        coverBox.innerHTML = first
          ? '<img src="' + esc(ownerThumbUrl(d.g.id, first.id)) + '" alt="">'
          : '<div class="gd-rail-cover-empty">' + esc(t('gd_rail_no_cover')) + '</div>';
      } else {
        coverBox.innerHTML = '<div class="gd-rail-cover-empty"></div>';
      }
      coverBox.setAttribute('tabindex', '0');
      coverBox.setAttribute('role', 'button');
      coverBox.setAttribute('aria-label', t('open_gallery'));
      coverBox.onclick = () => { gdView = 'grid'; renderRail(); renderGdMain(); };
      coverBox.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); gdView = 'grid'; renderRail(); renderGdMain(); }
      };
    }
    if (!d || !d.g) { panel.innerHTML = ''; return; }
    const items = GD_MENU[railTab] || [];
    panel.innerHTML =
      '<button class="gd-rail-menu-item' + (gdView === 'grid' ? ' on' : '') + '" data-gd-view="grid" type="button">' + IC.image + '<span>' + esc(t('gd_menu_gallery')) + '</span></button>' +
      items.map((it) => '<button class="gd-rail-menu-item' + (gdView === it.view ? ' on' : '') + '" data-gd-view="' + it.view + '" type="button">' + (IC[it.icon] || '') + '<span>' + esc(t(it.label)) + '</span></button>').join('');
    panel.querySelectorAll('[data-gd-view]').forEach((b) => {
      b.onclick = () => {
        gdView = b.getAttribute('data-gd-view');
        railTab = railTabForView(gdView);
        document.querySelectorAll('[data-rail-tab]').forEach((x) => x.classList.toggle('on', x.getAttribute('data-rail-tab') === railTab));
        renderRail();
        renderGdMain();
      };
    });
  }

  // ---- gallery sub-pages (rail menu) ----
  // The main area shows either the photo grid or one of the rail
  // sub-pages (sharing / downloads / AI / design / analytics). Each
  // sub-page renders its own HTML and binds its own controls.

  // Gallery settings with defaults (same rules as the server).
  function gdSettings() {
    const s = (gdData && gdData.g && gdData.g.settings) || {};
    return {
      show_event_date: s.show_event_date !== false,
      guest_password_set: s.guest_password_set === true,
      show_snippets: s.show_snippets === true,
      allow_downloads: s.allow_downloads !== false,
      allow_zip: s.allow_zip !== false,
      allow_single: s.allow_single !== false,
      download_quality: ['original', 'web1080', 'web2048'].includes(s.download_quality) ? s.download_quality : 'original',
      download_pin_enabled: s.download_pin_enabled === true,
      pin_for_zip: s.pin_for_zip !== false,
      pin_for_single: s.pin_for_single !== false,
      pin_for_client: s.pin_for_client === true,
      download_limit_enabled: s.download_limit_enabled === true,
      download_limit: (typeof s.download_limit === 'number' && s.download_limit >= 1 && s.download_limit <= 500) ? s.download_limit : null,
      ai_search_enabled: s.ai_search_enabled !== false,
      face_login_enabled: s.face_login_enabled === true,
      cover_style: COVER_STYLES.some((x) => x.id === s.cover_style) ? s.cover_style : DEFAULT_COVER_STYLE,
      cover_focal: typeof s.cover_focal === 'string' ? s.cover_focal : null,
      theme: THEMES[s.theme] ? s.theme : DEFAULT_THEME,
      grid_style: cleanGridStyleLocal(s.grid_style),
    };
  }
  // PATCH the gallery and merge the server's answer back into the
  // loaded gallery so the rail + sub-pages stay in sync without a
  // full refetch.
  async function saveGallery(patch, toastKey) {
    const g = gdData.g;
    const d = await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify(patch) });
    for (const k of ['title', 'bride_name', 'groom_name', 'event_date', 'published', 'cover_font', 'album_pick_limit', 'slug', 'settings', 'download_pin', 'ai_index']) {
      if (d[k] !== undefined) gdData.g[k] = d[k];
    }
    if (toastKey) toast(t(toastKey));
    return d;
  }
  // A toggle row (Pixells-style switch). The button toggles its own
  // visual state; the caller decides when to persist.
  function switchRowHtml(id, label, on, hint) {
    return '<label class="gd-switch-row"><span>' + esc(label) + '</span>' +
      '<button class="gd-switch' + (on ? ' on' : '') + '" id="' + id + '" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"><span></span></button></label>' +
      (hint ? '<p class="hint">' + esc(hint) + '</p>' : '');
  }
  function bindSwitchBtn(id, onToggle) {
    const b = document.getElementById(id);
    if (!b) return;
    b.onclick = () => {
      const on = !b.classList.contains('on');
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      if (onToggle) onToggle(on);
    };
  }
  function switchState(id) {
    const b = document.getElementById(id);
    return !!b && b.classList.contains('on');
  }

  // The photo grid (the old renderGalleryDetail body, unchanged apart
  // from reading gdData instead of locals).
  function gdGridHtml() {
    const g = gdData.g;
    const published = gdData.published;
    const expired = gdData.expired;
    const dateShown = gdData.dateShown;
    const sectionOpts = gdData.sectionOpts || '';
    return '<div class="gd-topbar">' +
      '<div class="gd-title-block">' +
        '<a class="gd-back" href="#/galleries" aria-label="' + esc(t('gd_back')) + '">' + IC.chevR + '</a>' +
        '<div class="gd-title-text"><h1 id="gd-title">' + esc(g.title) + '</h1>' +
        '<p class="gd-date">' + esc(fmtShortDate(dateShown)) + (expired ? ' · <span class="badge expired">' + esc(t('badge_expired')) + '</span>' : '') + '</p></div>' +
        '<button class="gd-title-edit" id="gd-title-edit" type="button" aria-label="' + esc(t('f_title')) + '">' + IC.pencil + '</button>' +
      '</div>' +
      '<div class="gd-top-actions">' +
        '<button class="gd-status" id="gd-status" type="button" aria-haspopup="true"><span class="gd-dot ' + (published ? 'on' : 'off') + '"></span><span>' + esc(t(published ? 'gd_status_published' : 'gd_status_unpublished')) + '</span><span class="gd-chev" aria-hidden="true">⌄</span></button>' +
        '<div class="gd-status-menu" id="gd-status-menu" hidden>' +
          '<button type="button" data-pub="true"><span class="gd-dot on"></span>' + esc(t('gd_status_published')) + '</button>' +
          '<button type="button" data-pub="false"><span class="gd-dot off"></span>' + esc(t('gd_status_unpublished')) + '</button>' +
        '</div>' +
        '<button class="gd-icon-btn" id="gd-globe" type="button" aria-label="' + esc(t('copy_client_link')) + '">' + IC.globe + '</button>' +
        '<button class="btn sm" id="gd-preview" type="button">' + esc(t('gd_preview')) + '</button>' +
      '</div>' +
    '</div>' +
    (published ? '' : '<p class="gd-unpub-hint">' + esc(t('gd_status_hint_unpub')) + '</p>') +
    '<div class="gd-toolbar">' +
      '<div class="gd-tools">' +
        '<button class="gd-tool-btn" id="gd-size" type="button" aria-pressed="' + (gdCompact ? 'true' : 'false') + '" aria-label="' + esc(t('gd_tile_size')) + '">' + IC.grid + '</button>' +
        '<label class="gd-filter-wrap"><span class="gd-filter-ic">' + IC.filter + '</span><select id="gd-filter" aria-label="' + esc(t('gd_filter')) + '">' +
          '<option value="all">' + esc(t('gd_filter_all')) + '</option>' +
          '<option value="fav">' + esc(t('gd_filter_fav')) + '</option>' +
          '<option value="picks">' + esc(t('gd_filter_picks')) + '</option>' +
          '<option value="cover">' + esc(t('gd_filter_cover')) + '</option>' +
        '</select></label>' +
        '<button class="gd-upload-btn" id="gd-add-section" type="button">' + IC.plus + '<span>' + esc(t('gd_add_section')) + '</span></button>' +
      '</div>' +
      '<div class="gd-upside">' +
        '<label class="gd-section-select-wrap"><span>' + esc(t('gd_section_upload_to')) + '</span><select id="gd-upload-section" aria-label="' + esc(t('gd_section_upload_to')) + '"' + (expired ? ' disabled' : '') + '>' +
          '<option value="">' + esc(t('gd_section_uncategorized')) + '</option>' + sectionOpts +
        '</select></label>' +
        '<label class="gd-upload-btn up-drop' + (expired ? ' disabled' : '') + '" id="up-drop" for="up-files" aria-label="' + esc(t('up_title')) + '">' + IC.upload + '<span>' + esc(t('gd_upload_files')) + '</span></label>' +
      '</div>' +
      '<input type="file" id="up-files" class="up-input" accept="image/*" multiple' + (expired ? ' disabled' : '') + '>' +
    '</div>' +
    '<p class="hint gd-uphint">' + esc(t('up_sub')) + '</p>' +
    '<div class="gd-upstatus" id="up-status"></div>' +
    '<span class="up-picked" id="up-picked"></span>' +
    '<div id="files-wrap">' + filesHtml(g, gdData.favCounts, g.cover_file_id, gdData.pickedSet) + '</div>' +
    '<div id="fav-section">' + favoritesSectionHtml(gdData.favSum, g) + '</div>' +
    '<div id="album-section">' + albumPicksSectionHtml(gdData.albumSum, g) + '</div>' +
    '<div id="testi-section">' + testimonialsSectionHtml(gdData.testis) + '</div>' +
    '<div class="gal-modal-backdrop" id="gd-sec-modal" hidden><div class="gal-modal" role="dialog" aria-modal="true" aria-labelledby="gd-sec-modal-title">' +
      '<h2 id="gd-sec-modal-title">' + esc(t('gd_section_create')) + '</h2>' +
      '<form id="f-sec">' +
        '<div class="gal-field"><label for="gd-sec-name">' + esc(t('gd_section_name')) + '</label><input type="text" id="gd-sec-name" required maxlength="100" placeholder="' + esc(t('gd_section_name_ph')) + '"></div>' +
        '<p class="err" id="e-sec"></p>' +
        '<div class="gal-modal-actions"><button class="btn ghost" type="button" id="gd-sec-cancel">' + esc(t('gal_cancel')) + '</button><button class="btn accent" type="submit" id="gd-sec-submit">' + esc(t('gd_section_create')) + '</button></div>' +
      '</form></div></div>';
  }

  function renderGdMain() {
    const el = contentEl();
    if (!el) return;
    if (!gdData || !gdData.g) { el.innerHTML = ''; return; }
    // A re-render can change the file list, so drop any half-finished
    // no-ZIP queue (see downloadOwnerNozip).
    gdNozipQueue = [];
    gdNozipTotal = 0;
    if (gdView === 'grid') { el.innerHTML = gdGridHtml(); bindGdGrid(); return; }
    if (gdView === 'sharing') { el.innerHTML = sharingPageHtml(); bindSharingPage(); return; }
    if (gdView === 'downloads') { el.innerHTML = downloadsPageHtml(); bindDownloadsPage(); return; }
    if (gdView === 'ai') { el.innerHTML = aiPageHtml(); bindAiPage(); return; }
    if (gdView === 'cover') { el.innerHTML = coverPageHtml(); bindCoverPage(); return; }
    if (gdView === 'font') { el.innerHTML = fontPageHtml(); bindFontPage(); return; }
    if (gdView === 'theme') { el.innerHTML = themePageHtml(); bindThemePage(); return; }
    if (gdView === 'gridstyle') { el.innerHTML = gridPageHtml(); bindGridPage(); return; }
    if (gdView.startsWith('analytics-')) {
      el.innerHTML = analyticsPageHtml();
      bindAnalyticsPage();
      const tab = gdView.replace('analytics-', '');
      if (!gdAnalytics || gdAnalytics.tab !== tab || gdAnalytics.days !== gdAnalyticsDays) {
        loadAnalytics().then(() => { if (gdView.startsWith('analytics-') && gdData && gdData.g) renderGdMain(); });
      }
      return;
    }
    el.innerHTML = gdGridHtml();
    bindGdGrid();
  }

  // ---- Sharing & Privacy ----
  function sharingPageHtml() {
    const g = gdData.g;
    const s = gdSettings();
    const published = g.published !== false;
    const expired = gdData.expired;
    return '<div class="gd-subpage">' +
      '<h1 class="gd-sub-h">' + esc(t('sh_title')) + '</h1>' +
      '<div class="gd-sub-block"><h2>' + esc(t('sh_link_title')) + '</h2>' +
        '<p class="sub">' + esc(t('sh_link_hint')) + '</p>' +
        '<div class="gd-link-row"><input type="text" readonly value="' + esc(g.link) + '" id="sh-link-input" dir="ltr"><button class="btn sm" id="sh-copy-link" type="button">' + esc(t('copy_link')) + '</button></div></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('sh_settings_title')) + '</h2>' +
        switchRowHtml('sh-pub', t('sh_show_gallery'), published, t('sh_show_gallery_hint')) +
        switchRowHtml('sh-date', t('sh_show_date'), s.show_event_date, t('sh_show_date_hint')) +
        '<label>' + esc(t('pub_album_limit_label')) + '<input type="number" id="sh-limit" min="1" max="500" value="' + (g.album_pick_limit == null ? '' : esc(g.album_pick_limit)) + '" placeholder="' + esc(t('pub_album_no_limit')) + '"></label>' +
        '<p class="hint">' + esc(t('pub_album_limit_hint')) + '</p>' +
        '<div class="gd-rail-actions"><button class="btn sm" id="sh-save" type="button">' + esc(t('sh_save')) + '</button></div>' +
        '<p class="err" id="e-sh"></p>' +
        '<p class="gd-rail-line">' + esc(t('dash_expires', { date: fmtDate(g.expires_at) })) + (expired ? ' · <span class="badge expired">' + esc(t('badge_expired')) + '</span>' : '') + '</p>' +
        '<div class="gd-rail-block"><h4>' + esc(t('sh_extend_title')) + '</h4>' +
        '<div class="form-row"><select id="sh-extend-days" aria-label="' + esc(t('sh_extend_title')) + '"><option value="7">' + esc(t('dur_7')) + '</option><option value="30" selected>' + esc(t('dur_30')) + '</option><option value="90">' + esc(t('dur_90')) + '</option></select>' +
        '<button class="btn sm" id="sh-extend" type="button">' + esc(t('sh_extend_btn')) + '</button></div>' +
        '<p class="err" id="e-sh-extend"></p></div></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('sh_passwords_title')) + '</h2>' +
        '<div class="gd-pw-row"><div class="gd-pw-meta"><b>' + esc(t('sh_client_pw')) + '</b><span class="hint">' + esc(t('sh_client_pw_hint')) + '</span></div>' +
          '<div class="gd-pw-form"><input type="text" id="sh-pw-client" minlength="4" maxlength="32" placeholder="' + esc(t('sh_pw_new')) + '" autocomplete="off"><button class="btn sm" id="sh-pw-client-save" type="button">' + esc(t('sh_pw_change')) + '</button></div></div>' +
        '<div class="gd-pw-row"><div class="gd-pw-meta"><b>' + esc(t('sh_guest_pw')) + '</b><span class="hint">' + esc(t('sh_guest_pw_hint')) + '</span></div>' +
          '<div class="gd-pw-form"><input type="text" id="sh-pw-guest" minlength="4" maxlength="32" placeholder="' + esc(t('sh_pw_new')) + '" autocomplete="off"><button class="btn sm" id="sh-pw-guest-save" type="button">' + esc(t(s.guest_password_set ? 'sh_pw_change' : 'sh_pw_set')) + '</button>' +
          (s.guest_password_set ? '<button class="btn ghost sm" id="sh-pw-guest-remove" type="button">' + esc(t('sh_pw_remove')) + '</button>' : '') + '</div></div>' +
        '<p class="err" id="e-sh-pw"></p></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('sh_snippets_title')) + '</h2>' +
        switchRowHtml('sh-snippets', t('sh_snippets'), s.show_snippets, t('sh_snippets_hint')) +
        '<p class="sub">' + esc(t('sh_snippets_pick')) + ' · ' + esc(t('sh_snippets_max')) + '</p>' +
        '<div class="gd-snip-grid">' + (g.files || []).map((f) =>
          '<button class="gd-snip' + (f.snippet ? ' on' : '') + '" data-snip="' + f.id + '" type="button" aria-pressed="' + (f.snippet ? 'true' : 'false') + '">' +
          '<img loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt="' + esc(f.filename) + '">' +
          '<span class="gd-snip-check">✓</span></button>').join('') + '</div>' +
        '<p class="err" id="e-sh-snip"></p></div>' +
      '<div class="gd-sub-block gd-danger"><button class="btn danger sm" id="sh-delete" type="button">' + esc(t('gd_rail_delete')) + '</button></div>' +
    '</div>';
  }
  function bindSharingPage() {
    const g = gdData.g;
    const copyBtn = document.getElementById('sh-copy-link');
    if (copyBtn) copyBtn.onclick = () => copyText(g.link, t('toast_link_copied'));
    const saveBtn = document.getElementById('sh-save');
    if (saveBtn) saveBtn.onclick = async () => {
      const errEl = document.getElementById('e-sh');
      if (errEl) errEl.textContent = '';
      const limitRaw = String((document.getElementById('sh-limit') || {}).value ?? '').trim();
      const limitVal = limitRaw === '' ? null : Number(limitRaw);
      if (limitRaw !== '' && (!Number.isInteger(limitVal) || limitVal < 1 || limitVal > 500)) {
        if (errEl) errEl.textContent = t('pub_album_limit_bad');
        return;
      }
      try {
        await saveGallery({ published: switchState('sh-pub'), show_event_date: switchState('sh-date'), album_pick_limit: limitVal }, 'sh_saved');
        renderGalleryDetail(g.id);
      } catch (err) { if (errEl) errEl.textContent = err.message; }
    };
    const clientPwBtn = document.getElementById('sh-pw-client-save');
    if (clientPwBtn) clientPwBtn.onclick = async () => {
      const errEl = document.getElementById('e-sh-pw');
      if (errEl) errEl.textContent = '';
      const v = String((document.getElementById('sh-pw-client') || {}).value ?? '').trim();
      if (v.length < 4 || v.length > 32) { if (errEl) errEl.textContent = t('sh_pw_short'); return; }
      try {
        await saveGallery({ password: v }, 'sh_pw_saved');
        const inp = document.getElementById('sh-pw-client');
        if (inp) inp.value = '';
      } catch (err) { if (errEl) errEl.textContent = err.message; }
    };
    const guestPwBtn = document.getElementById('sh-pw-guest-save');
    if (guestPwBtn) guestPwBtn.onclick = async () => {
      const errEl = document.getElementById('e-sh-pw');
      if (errEl) errEl.textContent = '';
      const v = String((document.getElementById('sh-pw-guest') || {}).value ?? '').trim();
      if (v.length < 4 || v.length > 32) { if (errEl) errEl.textContent = t('sh_pw_short'); return; }
      try {
        await saveGallery({ guest_password: v }, 'sh_pw_saved');
        renderGdMain();
      } catch (err) { if (errEl) errEl.textContent = err.message; }
    };
    const guestRemove = document.getElementById('sh-pw-guest-remove');
    if (guestRemove) guestRemove.onclick = async () => {
      try {
        await saveGallery({ guest_password: null }, 'sh_pw_removed');
        renderGdMain();
      } catch (err) { toast(err.message); }
    };
    const extendBtn = document.getElementById('sh-extend');
    if (extendBtn) extendBtn.onclick = async () => {
      const errEl = document.getElementById('e-sh-extend');
      if (errEl) errEl.textContent = '';
      const days = Number((document.getElementById('sh-extend-days') || {}).value || 30);
      try {
        await saveGallery({ expiresInDays: days }, 'sh_saved');
        renderGalleryDetail(g.id);
      } catch (err) { if (errEl) errEl.textContent = err.message; else toast(err.message); }
    };
    bindSwitchBtn('sh-snippets', async (on) => {
      try { await saveGallery({ show_snippets: on }, null); } catch (err) { toast(err.message); renderGdMain(); }
    });
    document.querySelectorAll('[data-snip]').forEach((b) => {
      b.onclick = async () => {
        const fid = Number(b.getAttribute('data-snip'));
        const on = !b.classList.contains('on');
        if (on) {
          const current = (gdData.g.files || []).filter((f) => f.snippet).length;
          if (current >= MAX_SNIPPETS) {
            const errEl = document.getElementById('e-sh-snip');
            if (errEl) errEl.textContent = t('sh_snippets_full');
            return;
          }
        }
        try {
          const d = await api('/api/galleries/' + g.id + '/photos/' + fid + '/snippet', { method: 'PATCH', body: JSON.stringify({ snippet: on }) });
          const f = (gdData.g.files || []).find((x) => x.id === fid);
          if (f) f.snippet = d.snippet;
          b.classList.toggle('on', d.snippet);
          b.setAttribute('aria-pressed', d.snippet ? 'true' : 'false');
        } catch (err) { toast(err.message); }
      };
    });
    const delBtn = document.getElementById('sh-delete');
    if (delBtn) delBtn.onclick = async () => {
      if (!confirm(t('confirm_del_gallery'))) return;
      try {
        const del = await api('/api/galleries/' + g.id, { method: 'DELETE' });
        if (del && del.cloudDeleted === false) toast(t('toast_cloud_fail_gallery'));
        else toast(t('toast_gallery_deleted'));
        location.hash = '#/galleries';
      } catch (err) { toast(err.message); }
    };
  }

  // ---- Downloads ----
  // Every control applies immediately (no Save button — like Pixells):
  // toggling a switch or picking a quality PATCHes at once.
  function downloadsPageHtml() {
    const g = gdData.g;
    const s = gdSettings();
    const pin = g.download_pin || '';
    return '<div class="gd-subpage">' +
      '<h1 class="gd-sub-h">' + esc(t('dl_title')) + '</h1>' +
      '<div class="gd-sub-block">' +
        switchRowHtml('dl-allow', t('dl_allow'), s.allow_downloads, t('dl_allow_hint')) +
        '<h3>' + esc(t('dl_what')) + '</h3>' +
        '<label class="gd-check-row"><input type="checkbox" id="dl-zip"' + (s.allow_zip ? ' checked' : '') + '> ' + esc(t('dl_whole')) + '</label>' +
        '<label class="gd-check-row"><input type="checkbox" id="dl-single"' + (s.allow_single ? ' checked' : '') + '> ' + esc(t('dl_single')) + '</label>' +
        '<h3>' + esc(t('dl_quality')) + '</h3>' +
        '<div class="gd-radio-group">' +
          [['original', 'dl_q_original'], ['web1080', 'dl_q_1080'], ['web2048', 'dl_q_2048']].map(([q, lk]) =>
            '<label class="gd-radio-row"><input type="radio" name="dl-quality" value="' + q + '"' + (s.download_quality === q ? ' checked' : '') + '> ' + esc(t(lk)) + '</label>').join('') +
        '</div></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('dl_pin_title')) + '</h2>' +
        switchRowHtml('dl-pin-enable', t('dl_pin_enable'), s.download_pin_enabled, '') +
        (s.download_pin_enabled ? '<div class="gd-pin-row"><span class="gd-pin-value" id="dl-pin-value" dir="ltr">' + esc(pin) + '</span>' +
          '<button class="btn ghost sm" id="dl-pin-regen" type="button">' + esc(t('dl_pin_regen')) + '</button>' +
          '<button class="btn ghost sm" id="dl-pin-copy" type="button">' + esc(t('dl_pin_copy')) + '</button></div>' +
          '<label class="gd-check-row"><input type="checkbox" id="dl-pin-zip"' + (s.pin_for_zip ? ' checked' : '') + '> ' + esc(t('dl_pin_zip')) + '</label>' +
          '<label class="gd-check-row"><input type="checkbox" id="dl-pin-single"' + (s.pin_for_single ? ' checked' : '') + '> ' + esc(t('dl_pin_single')) + '</label>' +
          '<label class="gd-check-row"><input type="checkbox" id="dl-pin-client"' + (s.pin_for_client ? ' checked' : '') + '> ' + esc(t('dl_pin_client')) + '</label>' : '') +
        '</div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('dl_limit_title')) + '</h2>' +
        switchRowHtml('dl-limit-enable', t('dl_limit_enable'), s.download_limit_enabled, '') +
        (s.download_limit_enabled ? '<label>' + esc(t('dl_limit_label')) + '<input type="number" id="dl-limit" min="1" max="500" value="' + (s.download_limit == null ? '' : esc(s.download_limit)) + '"></label>' : '') +
        '</div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('gd_rail_downloads')) + '</h2>' +
        '<button class="btn sm gd-rail-btn" id="dl-zip-btn" type="button"' + (g.files.length ? '' : ' disabled') + '>' + esc(t('gd_rail_dl_zip')) + '</button> ' +
        '<button class="btn ghost sm gd-rail-btn" id="dl-nozip" type="button"' + (g.files.length ? '' : ' disabled') + '>' + esc(t('gd_rail_dl_nozip')) + '</button>' +
        '<p class="hint" id="dl-status"></p></div>' +
    '</div>';
  }
  // Owner "Download all as ZIP": the same client-side build as the
  // public gallery — the server ZIP cannot stream a big gallery in
  // 10 seconds. Owner files always download as originals; no PIN or
  // gate here (the photographer owns the gallery). If the zip library
  // itself cannot load, the old server ZIP link is used instead.
  async function downloadOwnerZip(btn) {
    const g = gdData.g;
    const files = g.files || [];
    if (!files.length || btn.disabled) return;
    btn.disabled = true;
    const label = btn.textContent;
    const status = document.getElementById('dl-status');
    const setStatus = (msg) => { if (status) status.textContent = msg; };
    const restore = () => { btn.disabled = false; btn.textContent = label; };
    btn.textContent = t('pub_zip_preparing');
    let zipLib = null;
    try { zipLib = await loadZipJs(); }
    catch (err) {
      toast(t('pub_zip_lib_fail'));
      const a = document.createElement('a');
      a.href = '/api/galleries/' + g.id + '/zip?token=' + encodeURIComponent(getToken() || '');
      document.body.appendChild(a);
      a.click();
      a.remove();
      restore();
      return;
    }
    try {
      const blob = await buildZipBlob(zipLib, files, async (f) => {
        const res = await fetch(ownerFileUrl(g.id, f.id, false));
        if (!res.ok) throw new Error(t('pub_zip_fail'));
        return res.blob();
      }, (done, total) => { setStatus(t('pub_zip_progress', { done, total })); });
      triggerBlobDownload(blob, zipFileName(coupleNames(g), g.code || g.slug || ('gallery-' + g.id)));
      setStatus(t('pub_zip_done', { n: files.length }));
    } catch (err) {
      toast(err.message || t('pub_zip_fail'));
      setStatus('');
    } finally {
      setTimeout(restore, 2500);
    }
  }
  // Owner "Download without ZIP": 5 photos per tap, like the public
  // gallery — phones block a long run of automatic downloads.
  async function downloadOwnerNozip(btn) {
    const g = gdData.g;
    if (btn.disabled) return;
    const status = document.getElementById('dl-status');
    const setStatus = (msg) => { if (status) status.textContent = msg; };
    if (!gdNozipQueue.length) {
      const files = g.files || [];
      if (!files.length) return;
      gdNozipQueue = files.slice();
      gdNozipTotal = files.length;
    }
    btn.disabled = true;
    const origLabel = t('gd_rail_dl_nozip');
    const batch = gdNozipQueue.splice(0, NOZIP_BATCH);
    for (let i = 0; i < batch.length; i++) {
      const done = gdNozipTotal - gdNozipQueue.length - batch.length + i + 1;
      setStatus(t('pub_nozip_progress', { done, total: gdNozipTotal }));
      const a = document.createElement('a');
      a.href = ownerFileUrl(g.id, batch[i].id, false);
      a.download = batch[i].filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (i < batch.length - 1) await new Promise((r) => setTimeout(r, 200));
    }
    btn.disabled = false;
    if (gdNozipQueue.length) {
      btn.textContent = t('pub_nozip_more', { n: gdNozipQueue.length });
    } else {
      setStatus(t('pub_nozip_done', { n: gdNozipTotal }));
      gdNozipTotal = 0;
      setTimeout(() => { btn.textContent = origLabel; }, 2500);
    }
  }
  function bindDownloadsPage() {
    const g = gdData.g;
    const apply = async (patch) => {
      try { await saveGallery(patch, null); } catch (err) { toast(err.message); renderGdMain(); }
    };
    bindSwitchBtn('dl-allow', (on) => apply({ allow_downloads: on }));
    const zipBox = document.getElementById('dl-zip');
    if (zipBox) zipBox.onchange = () => apply({ allow_zip: zipBox.checked });
    const singleBox = document.getElementById('dl-single');
    if (singleBox) singleBox.onchange = () => apply({ allow_single: singleBox.checked });
    document.querySelectorAll('input[name="dl-quality"]').forEach((r) => {
      r.onchange = () => { if (r.checked) apply({ download_quality: r.value }); };
    });
    bindSwitchBtn('dl-pin-enable', async (on) => {
      try { await saveGallery({ download_pin_enabled: on }, null); renderGdMain(); }
      catch (err) { toast(err.message); renderGdMain(); }
    });
    const pinZip = document.getElementById('dl-pin-zip');
    if (pinZip) pinZip.onchange = () => apply({ pin_for_zip: pinZip.checked });
    const pinSingle = document.getElementById('dl-pin-single');
    if (pinSingle) pinSingle.onchange = () => apply({ pin_for_single: pinSingle.checked });
    const pinClient = document.getElementById('dl-pin-client');
    if (pinClient) pinClient.onchange = () => apply({ pin_for_client: pinClient.checked });
    const regenBtn = document.getElementById('dl-pin-regen');
    if (regenBtn) regenBtn.onclick = async () => {
      const pin = String(1000 + Math.floor(Math.random() * 9000));
      try { await saveGallery({ download_pin: pin }, null); renderGdMain(); }
      catch (err) { toast(err.message); }
    };
    const copyPinBtn = document.getElementById('dl-pin-copy');
    if (copyPinBtn) copyPinBtn.onclick = () => copyText(gdData.g.download_pin || '', t('toast_link_copied'));
    bindSwitchBtn('dl-limit-enable', async (on) => {
      try { await saveGallery({ download_limit_enabled: on }, null); renderGdMain(); }
      catch (err) { toast(err.message); renderGdMain(); }
    });
    const limitInput = document.getElementById('dl-limit');
    if (limitInput) limitInput.onchange = () => {
      const raw = String(limitInput.value || '').trim();
      const v = raw === '' ? null : Number(raw);
      if (raw !== '' && (!Number.isInteger(v) || v < 1 || v > 500)) { toast(t('pub_album_limit_bad')); renderGdMain(); return; }
      apply({ download_limit: v });
    };
    const zipBtn = document.getElementById('dl-zip-btn');
    if (zipBtn) zipBtn.onclick = () => { downloadOwnerZip(zipBtn); };
    const nozipBtn = document.getElementById('dl-nozip');
    if (nozipBtn) nozipBtn.onclick = () => { downloadOwnerNozip(nozipBtn); };
  }

  // ---- AI Search ----
  function aiPageHtml() {
    const g = gdData.g;
    const s = gdSettings();
    const idx = g.ai_index || null;
    const faces = (idx && idx.faces) || [];
    const colors = (idx && idx.colors) || {};
    const colorCounts = {};
    Object.values(colors).forEach((c) => { colorCounts[c] = (colorCounts[c] || 0) + 1; });
    return '<div class="gd-subpage">' +
      '<h1 class="gd-sub-h">' + esc(t('ai_title')) + '</h1>' +
      '<div class="gd-sub-block">' +
        switchRowHtml('ai-enable', t('ai_enable'), s.ai_search_enabled, t('ai_enable_hint')) +
        switchRowHtml('ai-face-login', t('ai_face_login'), s.face_login_enabled, t('ai_face_login_hint')) +
        '</div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ai_scan_title')) + '</h2>' +
        '<p class="sub">' + esc(t('ai_scan_hint')) + '</p>' +
        '<button class="btn sm" id="ai-scan" type="button"' + (aiScanning || !g.files.length ? ' disabled' : '') + '>' + esc(t(aiScanning ? 'ai_scanning' : 'ai_scan_btn')) + '</button>' +
        '<p class="hint" id="ai-scan-status">' + (idx && idx.scannedAt ? esc(t('ai_scan_done')) : '') + '</p>' +
        '<p class="err" id="e-ai-scan"></p></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ai_faces_title')) + '</h2>' +
        (faces.length ? '<div class="ai-faces">' + faces.map((f) =>
          '<button class="ai-face" data-face="' + esc(f.id) + '" type="button" aria-label="' + esc(t('ai_photos', { n: (f.fileIds || []).length })) + '">' +
          (f.thumb ? '<img src="' + esc(f.thumb) + '" alt="">' : '<span class="ai-face-none">?</span>') +
          '<span>' + esc(t('ai_photos', { n: (f.fileIds || []).length })) + '</span></button>').join('') + '</div>'
        : '<p class="sub">' + esc(t('ai_faces_empty')) + '</p>') + '</div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ai_colors_title')) + '</h2>' +
        (Object.keys(colorCounts).length ? '<div class="ai-colors">' + FACE_COLORS.filter((c) => colorCounts[c]).map((c) =>
          '<span class="ai-color"><i class="ai-dot ai-dot-' + c + '"></i>' + esc(t('ai_color_' + c)) + ' · ' + esc(String(colorCounts[c])) + '</span>').join('') + '</div>'
        : '<p class="sub">' + esc(t('ai_colors_empty')) + '</p>') + '</div>' +
    '</div>';
  }
  function bindAiPage() {
    bindSwitchBtn('ai-enable', async (on) => {
      try { await saveGallery({ ai_search_enabled: on }, null); } catch (err) { toast(err.message); renderGdMain(); }
    });
    bindSwitchBtn('ai-face-login', async (on) => {
      try { await saveGallery({ face_login_enabled: on }, null); } catch (err) { toast(err.message); renderGdMain(); }
    });
    const scanBtn = document.getElementById('ai-scan');
    if (scanBtn) scanBtn.onclick = () => startAiScan();
    document.querySelectorAll('[data-face]').forEach((b) => {
      b.onclick = () => openRepPicker(b.getAttribute('data-face'));
    });
  }
  // SSD is the sharper detector (fewer missed profile/tilted faces);
  // Tiny is the fallback when the SSD weights fail to load.
  let faceSsdReady = false;
  let faceSsdTried = false;
  async function ensureSsdModels(faceapi) {
    if (faceSsdReady || faceSsdTried) return;
    faceSsdTried = true;
    try {
      await faceapi.nets.ssdMobilenetv1.loadFromUri(FACE_MODELS_URL);
      await faceapi.nets.faceLandmark68Net.loadFromUri(FACE_MODELS_URL);
      await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS_URL);
      faceSsdReady = true;
    } catch {
      // SSD weights failed — the Tiny detector below still works.
      await ensureFaceModels(faceapi);
    }
  }
  // Detect faces on one photo (480px canvas). Tiny faces (< 32px on
  // the canvas) are skipped — too small to recognize reliably.
  async function detectFacesSmart(faceapi, canvas) {
    const out = [];
    const collect = (dets) => {
      for (const d of dets) {
        const b = d.detection.box;
        if (b.width < 32 || b.height < 32) continue;
        out.push({ box: { x: b.x, y: b.y, w: b.width, h: b.height }, score: d.detection.score, descriptor: Array.from(d.descriptor) });
      }
    };
    if (faceSsdReady) {
      try {
        collect(await faceapi.detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 })).withFaceLandmarks().withFaceDescriptors());
        return out;
      } catch { /* fall through to Tiny */ }
    }
    collect(await faceapi.detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 })).withFaceLandmarks().withFaceDescriptors());
    return out;
  }
  // Average-linkage clustering: a face joins the group whose MEAN
  // descriptor is closest (< 0.55), then a merge pass joins groups
  // whose means are very close (< 0.5). The representative is the
  // largest, clearest face (box area x score).
  function clusterFacesSmart(items) {
    const dist = (a, b) => {
      let s = 0;
      for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
      return Math.sqrt(s);
    };
    const groups = [];
    for (const it of items) {
      let best = null, bestD = 0.55;
      for (const g of groups) {
        const d = dist(it.descriptor, g.mean);
        if (d < bestD) { bestD = d; best = g; }
      }
      if (best) {
        best.items.push(it);
        const n = best.items.length;
        best.mean = best.mean.map((v, i) => v + (it.descriptor[i] - v) / n);
      } else {
        groups.push({ mean: it.descriptor.slice(), items: [it] });
      }
    }
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < groups.length && !merged; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          if (dist(groups[i].mean, groups[j].mean) < 0.5) {
            groups[i].items.push(...groups[j].items);
            const n = groups[i].items.length;
            groups[i].mean = groups[i].mean.map((v, k) => {
              let s = 0;
              for (const it of groups[i].items) s += it.descriptor[k];
              return s / n;
            });
            groups.splice(j, 1);
            merged = true;
            break;
          }
        }
      }
    }
    for (const g of groups) {
      g.items.sort((a, b) => (b.box.w * b.box.h * b.score) - (a.box.w * a.box.h * a.score));
      g.rep = g.items[0];
    }
    groups.sort((a, b) => b.items.length - a.items.length);
    return groups;
  }
  // Dominant color of one photo (480px canvas): the most common bucket
  // over a sampled pixel grid. A photo that is >80% low-saturation is
  // black-and-white, whatever its hue.
  function dominantColorOf(canvas) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const img = ctx.getImageData(0, 0, w, h).data;
    const counts = { gray: 0, orange: 0, yellow: 0, green: 0, blue: 0, black: 0 };
    let lowSat = 0, total = 0;
    const step = 8;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        const r = img[i], g = img[i + 1], b = img[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const l = (mx + mn) / 2 / 255;
        const s = mx === mn ? 0 : (l < 0.5 ? (mx - mn) / (mx + mn) : (mx - mn) / (510 - mx - mn));
        total++;
        if (s < 0.15) lowSat++;
        if (l < 0.08) { counts.black++; continue; }
        if (l > 0.92) continue; // white pixels do not define a color
        if (s < 0.12) { counts.gray++; continue; }
        let hue;
        if (mx === r) hue = ((g - b) / (mx - mn || 1)) * 60;
        else if (mx === g) hue = (2 + (b - r) / (mx - mn || 1)) * 60;
        else hue = (4 + (r - g) / (mx - mn || 1)) * 60;
        if (hue < 0) hue += 360;
        if (hue < 40 || hue >= 330) counts.orange++;
        else if (hue < 70) counts.yellow++;
        else if (hue < 170) counts.green++;
        else counts.blue++;
      }
    }
    if (total > 0 && lowSat / total > 0.8) return 'bw';
    let best = 'gray', bestN = -1;
    for (const k of Object.keys(counts)) if (counts[k] > bestN) { bestN = counts[k]; best = k; }
    return best;
  }
  function buildAiIndex(groups, colors, photoCount) {
    return {
      v: 1,
      scannedAt: new Date().toISOString(),
      photoCount,
      faces: groups.map((g, i) => {
        const fileIds = [...new Set(g.items.map((x) => x.fileId))];
        const boxes = {};
        for (const it of g.items) boxes[it.fileId] = it.box;
        return {
          id: 'p' + (i + 1),
          repFileId: g.rep.fileId,
          repBox: g.rep.box,
          repThumb: g.rep.thumb,
          descriptor: g.mean.map((n) => Math.round(n * 1000) / 1000),
          fileIds,
          boxes,
        };
      }),
      colors,
    };
  }
  // The owner scan: every photo is read on THIS device (thumbnails
  // only), faces are detected + clustered, colors are computed, and
  // the index is saved — no photo ever leaves the device.
  async function startAiScan() {
    const g = gdData.g;
    if (aiScanning || !g.files.length) return;
    aiScanning = true;
    const setStatus = (txt) => { const el = document.getElementById('ai-scan-status'); if (el) el.textContent = txt; };
    try {
      const faceapi = await loadFaceApi();
      await ensureSsdModels(faceapi);
      const items = [];
      const colors = {};
      for (let i = 0; i < g.files.length; i++) {
        const f = g.files[i];
        setStatus(t('ai_scan_progress', { done: i, total: g.files.length }));
        try {
          const res = await fetch(ownerThumbUrl(g.id, f.id));
          if (!res.ok) continue;
          const img = await loadImageEl(await res.blob());
          const canvas = downscaleImage(img, 480);
          colors[f.id] = dominantColorOf(canvas);
          const dets = await detectFacesSmart(faceapi, canvas);
          for (const d of dets) {
            items.push({ fileId: f.id, box: d.box, score: d.score, descriptor: d.descriptor, thumb: faceThumb(canvas, { x: d.box.x, y: d.box.y, width: d.box.w, height: d.box.h }) });
          }
        } catch { /* one bad photo never stops the scan */ }
        await new Promise((r) => setTimeout(r, 0));
      }
      setStatus(t('ai_scan_progress', { done: g.files.length, total: g.files.length }));
      const groups = clusterFacesSmart(items);
      const aiIndex = buildAiIndex(groups, colors, g.files.length);
      const d = await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify({ ai_index: aiIndex }) });
      gdData.g.ai_index = d.ai_index || aiIndex;
      toast(t('ai_scan_done'));
      renderGdMain();
    } catch (err) {
      const el = document.getElementById('e-ai-scan');
      if (el) el.textContent = err.message;
      toast(err.message);
    } finally {
      aiScanning = false;
      const btn = document.getElementById('ai-scan');
      if (btn) { btn.disabled = false; btn.textContent = t('ai_scan_btn'); }
    }
  }
  // Representative picker: a grid of this person's face circles — the
  // photographer picks which photo represents the face for clients.
  async function openRepPicker(faceId) {
    const g = gdData.g;
    const idx = g.ai_index;
    const face = (idx && idx.faces || []).find((f) => f.id === faceId);
    if (!face) return;
    const modal = document.createElement('div');
    modal.className = 'gal-modal-backdrop';
    modal.innerHTML = '<div class="gal-modal rep-modal" role="dialog" aria-modal="true">' +
      '<h2>' + esc(t('ai_rep_title')) + '</h2><p class="sub">' + esc(t('ai_rep_hint')) + '</p>' +
      '<div class="rep-grid" id="rep-grid"><p class="hint">' + esc(t('loading')) + '</p></div>' +
      '<div class="gal-modal-actions"><button class="btn ghost" type="button" id="rep-cancel">' + esc(t('gal_cancel')) + '</button></div></div>';
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modal.querySelector('#rep-cancel').onclick = close;
    modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    const grid = modal.querySelector('#rep-grid');
    grid.innerHTML = '';
    for (const fid of face.fileIds) {
      const box = (face.boxes || {})[fid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rep-circle' + (Number(face.repFileId) === Number(fid) ? ' on' : '');
      btn.innerHTML = '<span class="rep-circle-ph"></span>';
      btn.onclick = async () => {
        try {
          const res = await fetch(ownerThumbUrl(g.id, fid));
          if (!res.ok) return;
          const img = await loadImageEl(await res.blob());
          const canvas = downscaleImage(img, 480);
          const b = box || { x: 0, y: 0, w: canvas.width, h: canvas.height };
          const thumb = faceThumb(canvas, { x: b.x, y: b.y, width: b.w, height: b.h });
          const faces = idx.faces.map((f) => f.id === faceId
            ? { ...f, repFileId: Number(fid), repBox: b, repThumb: thumb }
            : f);
          const d = await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify({ ai_index: { ...idx, faces } }) });
          gdData.g.ai_index = d.ai_index || { ...idx, faces };
          toast(t('ai_rep_saved'));
          close();
          renderGdMain();
        } catch (err) { toast(err.message); }
      };
      grid.appendChild(btn);
      (async () => {
        try {
          const res = await fetch(ownerThumbUrl(g.id, fid));
          if (!res.ok) return;
          const img = await loadImageEl(await res.blob());
          const canvas = downscaleImage(img, 480);
          const b = box || { x: 0, y: 0, w: canvas.width, h: canvas.height };
          const thumb = faceThumb(canvas, { x: b.x, y: b.y, width: b.w, height: b.h });
          const ph = btn.querySelector('.rep-circle-ph');
          if (ph) ph.outerHTML = '<img src="' + esc(thumb) + '" alt="">';
        } catch { /* leave the placeholder */ }
      })();
    }
  }

  // ---- Design pages ----
  // Live preview: a small public gallery (hero + grid) rendered with
  // the gallery's current settings. Every design choice PATCHes at
  // once and refreshes only this preview.
  function designPreviewHtml() {
    const g = gdData.g;
    const s = gdSettings();
    const cover = g.files.find((f) => f.id === Number(g.cover_file_id)) || g.files[0];
    const coverUrl = cover ? ownerThumbUrl(g.id, cover.id) : null;
    const names = coupleNames({ bride_name: g.bride_name, groom_name: g.groom_name, title: g.title });
    const titleLatin = isLatinTitle(names);
    const titleHtml = heroTitleLines(names).map((line) =>
      '<span class="pub-hero-name' + (line === '&' ? ' pub-hero-amp' : '') + '">' + esc(line) + '</span>').join('');
    const grid = s.grid_style;
    const focal = s.cover_focal ? 'object-position:' + s.cover_focal + ';' : '';
    const thumbs = (g.files || []).slice(0, 6);
    return '<div class="design-preview" data-preview-mode="' + gdPreviewMode + '">' +
      '<div class="dp-bar"><span>' + esc(t('ds_preview')) + '</span>' +
        '<div class="dp-modes">' +
        '<button class="dp-mode' + (gdPreviewMode === 'desktop' ? ' on' : '') + '" data-dp-mode="desktop" type="button">' + esc(t('ds_desktop')) + '</button>' +
        '<button class="dp-mode' + (gdPreviewMode === 'mobile' ? ' on' : '') + '" data-dp-mode="mobile" type="button">' + esc(t('ds_mobile')) + '</button>' +
        '</div></div>' +
      '<div class="dp-frame"><div class="pub" style="' + esc(themeVars(s.theme)) + '">' +
        '<section class="pub-hero pub-hero-bignames" data-cover-style="' + esc(s.cover_style) + '">' +
          '<div class="pub-hero-bg" id="dp-hero-photo">' + (coverUrl && s.cover_style !== 'no-cover' ? '<img src="' + esc(coverUrl) + '" alt="" style="' + esc(focal) + '">' : '') + '</div>' +
          '<div class="pub-hero-content">' +
            '<div class="pub-hero-eyebrow' + (isLatinTitle(me && me.name ? me.name : t('brand')) ? ' latin' : '') + '">' + esc(me && me.name ? me.name : t('brand')) + '</div>' +
            '<h1 class="pub-hero-title' + (titleLatin ? ' pub-hero-title-latin' : '') + '" style="font-family:' + esc(coverFontFamily(g.cover_font)) + '">' + titleHtml + '</h1>' +
            '<p class="pub-hero-label">' + esc(t('pub_cover_label')) + '</p>' +
            (s.show_event_date && g.event_date ? '<p class="pub-hero-date">' + esc(fmtDate(g.event_date)) + '</p>' : '') +
            '<p class="pub-hero-sub">' + esc(t('pub_hero_sub', { n: g.files.length, date: fmtDate(g.expires_at) })) + '</p>' +
          '</div>' +
        '</section>' +
        '<div class="pubgrid" data-grid-dir="' + grid.direction + '" data-grid-size="' + grid.size + '" style="--pub-gap:' + GRID_GAPS[grid.spacing] + ';">' +
          thumbs.map((f) => '<div class="file"><div class="ph"><img loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt=""></div></div>').join('') +
        '</div>' +
      '</div></div></div>';
  }
  // Two columns: controls first, preview second — in RTL the preview
  // lands on the LEFT (the user asked for the example on the left);
  // on phones they stack with the preview on top.
  function designLayoutHtml(controlsHtml, pageClass) {
    return '<div class="gd-subpage ds-page' + (pageClass ? ' ds-page-' + pageClass : '') + '">' +
      '<div class="ds-layout">' +
        '<div class="ds-controls">' + controlsHtml + '</div>' +
        '<div class="ds-preview-col" id="dp-wrap">' + designPreviewHtml() + '</div>' +
      '</div></div>';
  }
  function refreshDesignPreview() {
    const wrap = document.getElementById('dp-wrap');
    if (wrap) wrap.innerHTML = designPreviewHtml();
    bindPreviewModes();
    bindFocalClick();
  }
  function bindPreviewModes() {
    document.querySelectorAll('[data-dp-mode]').forEach((b) => {
      b.onclick = () => { gdPreviewMode = b.getAttribute('data-dp-mode'); refreshDesignPreview(); };
    });
  }
  // Cover page only: tapping the preview's cover photo sets the focal
  // point (where the cover centers).
  function bindFocalClick() {
    if (gdView !== 'cover') return;
    const heroPhoto = document.getElementById('dp-hero-photo');
    if (!heroPhoto) return;
    heroPhoto.onclick = async (e) => {
      const img = heroPhoto.querySelector('img');
      if (!img) return;
      const r = img.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = Math.max(0, Math.min(100, Math.round(((e.clientX - r.left) / r.width) * 100)));
      const y = Math.max(0, Math.min(100, Math.round(((e.clientY - r.top) / r.height) * 100)));
      try {
        await saveGallery({ cover_focal: x + '% ' + y + '%' }, null);
        refreshDesignPreview();
      } catch (err) { toast(err.message); }
    };
  }
  function styleThumbHtml(styleId) {
    const g = gdData.g;
    const cover = g.files.find((f) => f.id === Number(g.cover_file_id)) || g.files[0];
    const coverUrl = cover ? ownerThumbUrl(g.id, cover.id) : null;
    const names = coupleNames({ bride_name: g.bride_name, groom_name: g.groom_name, title: g.title });
    return '<span class="pub-hero pub-hero-bignames ds-thumb-hero" data-cover-style="' + styleId + '">' +
      '<span class="pub-hero-bg">' + (coverUrl && styleId !== 'no-cover' ? '<img src="' + esc(coverUrl) + '" alt="">' : '') + '</span>' +
      '<span class="pub-hero-content"><span class="pub-hero-title" style="font-family:' + esc(coverFontFamily(g.cover_font)) + '">' + esc(names) + '</span></span></span>';
  }
  function coverPageHtml() {
    const g = gdData.g;
    const s = gdSettings();
    const controls =
      '<h1 class="gd-sub-h">' + esc(t('ds_cover_title')) + '</h1>' +
      '<div class="gd-sub-block"><div class="ds-style-grid">' + COVER_STYLES.map((st) =>
        '<button class="ds-style' + (s.cover_style === st.id ? ' on' : '') + '" data-cover-style="' + st.id + '" type="button">' +
        '<span class="ds-style-thumb">' + styleThumbHtml(st.id) + '</span>' +
        '<span>' + esc(t(st.label)) + '</span></button>').join('') + '</div></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ds_cover_pick')) + '</h2>' +
        '<div class="gd-cover-grid">' + (g.files || []).map((f) =>
          '<button class="gd-cover-pick' + (Number(g.cover_file_id) === f.id ? ' on' : '') + '" data-cover-pick="' + f.id + '" type="button">' +
          '<img loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt="' + esc(f.filename) + '"></button>').join('') + '</div></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ds_cover_upload_new')) + '</h2>' + coverSectionHtml(g) + '</div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('ds_focal')) + '</h2><p class="sub">' + esc(t('ds_focal_hint')) + '</p></div>' +
      '<div class="gd-sub-block"><h2>' + esc(t('gd_details')) + '</h2><p class="sub">' + esc(t('gd_details_sub')) + '</p>' +
        '<form id="f-edit-gallery">' +
          '<label>' + esc(t('f_title')) + '<input type="text" name="title" required maxlength="100" value="' + esc(g.title) + '"></label>' +
          '<label>' + esc(t('gal_modal_date')) + '<input type="date" name="event_date" value="' + esc(g.event_date || '') + '"></label>' +
          '<label>' + esc(t('f_groom')) + '<input type="text" name="groom_name" maxlength="100" value="' + esc(g.groom_name || '') + '" placeholder="' + esc(t('ph_optional')) + '"></label>' +
          '<label>' + esc(t('f_bride')) + '<input type="text" name="bride_name" maxlength="100" value="' + esc(g.bride_name || '') + '" placeholder="' + esc(t('ph_optional')) + '"></label>' +
          '<button class="btn sm" type="submit">' + esc(t('save_details')) + '</button>' +
          '<p class="err" id="e-edit-gallery"></p>' +
        '</form></div>';
    return designLayoutHtml(controls, 'cover');
  }
  function bindCoverPage() {
    const g = gdData.g;
    bindPreviewModes();
    bindFocalClick();
    document.querySelectorAll('[data-cover-style]').forEach((b) => {
      b.onclick = async () => {
        const style = b.getAttribute('data-cover-style');
        try {
          await saveGallery({ cover_style: style }, 'ds_saved');
          document.querySelectorAll('[data-cover-style]').forEach((x) => x.classList.toggle('on', x === b));
          refreshDesignPreview();
        } catch (err) { toast(err.message); }
      };
    });
    document.querySelectorAll('[data-cover-pick]').forEach((b) => {
      b.onclick = async () => {
        const fid = Number(b.getAttribute('data-cover-pick'));
        try {
          await api('/api/galleries/' + g.id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_file_id: fid }) });
          gdData.g.cover_file_id = fid;
          document.querySelectorAll('[data-cover-pick]').forEach((x) => x.classList.toggle('on', x === b));
          toast(t('toast_cover_set'));
          refreshDesignPreview();
          renderRail();
        } catch (err) { toast(err.message); }
      };
    });
    bindCoverUpload(g.id);
    const editForm = document.getElementById('f-edit-gallery');
    if (editForm) editForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-edit-gallery');
      errEl.textContent = '';
      const dateRaw = String(fd.get('event_date') ?? '').trim();
      if (dateRaw !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
        errEl.textContent = t('gal_modal_date_bad');
        return;
      }
      try {
        await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify({ title: fd.get('title'), bride_name: fd.get('bride_name'), groom_name: fd.get('groom_name'), event_date: dateRaw === '' ? null : dateRaw }) });
        toast(t('toast_details_saved'));
        renderGalleryDetail(g.id);
      } catch (err) { errEl.textContent = err.message; }
    };
  }
  function fontPageHtml() {
    const g = gdData.g;
    const controls =
      '<h1 class="gd-sub-h">' + esc(t('ds_font_title')) + '</h1>' +
      '<div class="gd-sub-block"><p class="sub">' + esc(t('ds_font_hint')) + '</p>' +
        '<div class="font-pick">' + COVER_FONTS.map((f) => '<button class="font-opt' + (f === (g.cover_font || DEFAULT_COVER_FONT) ? ' on' : '') + '" data-font="' + esc(f) + '" type="button" style="font-family:\'' + esc(f) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(f) + '</button>').join('') + '</div></div>';
    return designLayoutHtml(controls, 'font');
  }
  function bindFontPage() {
    const g = gdData.g;
    bindPreviewModes();
    document.querySelectorAll('[data-font]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/galleries/' + g.id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_font: b.getAttribute('data-font') }) });
          gdData.g.cover_font = b.getAttribute('data-font');
          document.querySelectorAll('[data-font]').forEach((x) => x.classList.toggle('on', x === b));
          toast(t('toast_font_changed'));
          refreshDesignPreview();
        } catch (err) { toast(err.message); }
      };
    });
  }
  function themePageHtml() {
    const s = gdSettings();
    const shown = gdThemeMore ? THEME_ORDER : THEME_ORDER.slice(0, 6);
    const controls =
      '<h1 class="gd-sub-h">' + esc(t('ds_theme_title')) + '</h1>' +
      '<div class="gd-sub-block"><p class="sub">' + esc(t('ds_theme_hint')) + '</p>' +
        '<div class="ds-theme-grid">' +
        shown.map((tid) => {
          const th = THEMES[tid];
          return '<button class="ds-theme' + (s.theme === tid ? ' on' : '') + '" data-theme="' + tid + '" type="button">' +
            '<span class="ds-theme-dots"><i style="background:' + th.bg + '"></i><i style="background:' + th.ink + '"></i><i style="background:' + th.accent + '"></i></span>' +
            '<span>' + esc(t('theme_' + tid)) + '</span></button>';
        }).join('') +
        (gdThemeMore ? '' : '<button class="ds-theme ds-theme-more" id="ds-theme-more" type="button"><span>' + esc(t('ds_theme_more')) + '</span></button>') +
        '</div></div>';
    return designLayoutHtml(controls, 'theme');
  }
  function bindThemePage() {
    bindPreviewModes();
    document.querySelectorAll('[data-theme]').forEach((b) => {
      b.onclick = async () => {
        const theme = b.getAttribute('data-theme');
        try {
          await saveGallery({ theme }, 'ds_saved');
          document.querySelectorAll('[data-theme]').forEach((x) => x.classList.toggle('on', x === b));
          refreshDesignPreview();
        } catch (err) { toast(err.message); }
      };
    });
    const moreBtn = document.getElementById('ds-theme-more');
    if (moreBtn) moreBtn.onclick = () => { gdThemeMore = true; renderGdMain(); };
  }
  function gridPageHtml() {
    const s = gdSettings();
    const grid = s.grid_style;
    const seg = (group, options, current, labelKey) =>
      '<h3>' + esc(t(labelKey)) + '</h3><div class="gd-seg">' + options.map((o) =>
        '<button class="gd-seg-btn' + (current === o.id ? ' on' : '') + '" data-grid-' + group + '="' + o.id + '" type="button">' + esc(t(o.label)) + '</button>').join('') + '</div>';
    const controls =
      '<h1 class="gd-sub-h">' + esc(t('ds_grid_title')) + '</h1>' +
      '<div class="gd-sub-block">' +
      seg('dir', [{ id: 'vertical', label: 'ds_grid_vertical' }, { id: 'horizontal', label: 'ds_grid_horizontal' }], grid.direction, 'ds_grid_dir') +
      seg('size', [{ id: 'large', label: 'ds_grid_large' }, { id: 'normal', label: 'ds_grid_normal' }, { id: 'very-small', label: 'ds_grid_tiny' }], grid.size, 'ds_grid_size') +
      seg('spacing', [{ id: 'small', label: 'ds_grid_s' }, { id: 'medium', label: 'ds_grid_m' }, { id: 'large', label: 'ds_grid_l' }, { id: 'very-large', label: 'ds_grid_xl' }], grid.spacing, 'ds_grid_spacing') +
      '</div>';
    return designLayoutHtml(controls, 'gridstyle');
  }
  function bindGridPage() {
    bindPreviewModes();
    const apply = async (patch) => {
      try {
        const grid = { ...gdSettings().grid_style, ...patch };
        await saveGallery({ grid_style: grid }, 'ds_saved');
        refreshDesignPreview();
      } catch (err) { toast(err.message); }
    };
    document.querySelectorAll('[data-grid-dir]').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('[data-grid-dir]').forEach((x) => x.classList.toggle('on', x === b));
        apply({ direction: b.getAttribute('data-grid-dir') });
      };
    });
    document.querySelectorAll('[data-grid-size]').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('[data-grid-size]').forEach((x) => x.classList.toggle('on', x === b));
        apply({ size: b.getAttribute('data-grid-size') });
      };
    });
    document.querySelectorAll('[data-grid-spacing]').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('[data-grid-spacing]').forEach((x) => x.classList.toggle('on', x === b));
        apply({ spacing: b.getAttribute('data-grid-spacing') });
      };
    });
  }

  // ---- Analytics & reports ----
  async function loadAnalytics() {
    const g = gdData.g;
    const tab = gdView.replace('analytics-', '');
    try {
      gdAnalytics = await api('/api/galleries/' + g.id + '/analytics?tab=' + tab + '&days=' + gdAnalyticsDays);
    } catch (err) {
      gdAnalytics = { tab, days: gdAnalyticsDays, totals: {}, rows: [] };
      toast(err.message);
    }
  }
  function analyticsWhat(r) {
    if (r.type === 'zip') return t('an_zip');
    if (r.type === 'download') return t('an_single') + (r.filename ? ' · ' + r.filename : '');
    return '';
  }
  function analyticsTableHtml(tab, rows) {
    if (!rows.length) return '<p class="hint">' + esc(t('an_empty')) + '</p>';
    if (tab === 'favorites') {
      return '<table class="an-table"><thead><tr><th>' + esc(t('an_col_file')) + '</th><th>' + esc(t('an_col_count')) + '</th></tr></thead><tbody>' +
        rows.map((r) => '<tr><td>' + esc(r.filename || ('#' + r.file_id)) + '</td><td>' + esc(String(r.count)) + '</td></tr>').join('') + '</tbody></table>';
    }
    return '<table class="an-table"><thead><tr><th>' + esc(t('an_col_date')) + '</th><th>' + esc(t('an_col_what')) + '</th><th>' + esc(t('an_col_client')) + '</th></tr></thead><tbody>' +
      rows.map((r) => '<tr><td dir="ltr">' + esc(fmtDateTime(r.at)) + '</td><td>' + esc(analyticsWhat(r)) + '</td><td>' + esc(r.client_ref || '—') + '</td></tr>').join('') + '</tbody></table>';
  }
  function analyticsPageHtml() {
    const tab = gdView.replace('analytics-', '');
    const totals = (gdAnalytics && gdAnalytics.totals) || {};
    const rows = (gdAnalytics && gdAnalytics.rows) || [];
    const days = gdAnalyticsDays;
    const tabs = [['views', 'gd_menu_views'], ['downloads', 'gd_menu_downloads'], ['favorites', 'gd_menu_favorites'], ['shares', 'gd_menu_shares']];
    return '<div class="gd-subpage">' +
      '<h1 class="gd-sub-h">' + esc(t('an_title')) + '</h1>' +
      '<div class="an-cards">' +
        '<div class="an-card"><b>' + esc(String(totals.visitors ?? '—')) + '</b><span>' + esc(t('an_visitors')) + '</span></div>' +
        '<div class="an-card"><b>' + esc(String(totals.views ?? '—')) + '</b><span>' + esc(t('an_views')) + '</span></div>' +
        '<div class="an-card"><b>' + esc(String((totals.downloads ?? 0) + (totals.zips ?? 0))) + '</b><span>' + esc(t('an_downloads')) + '</span></div>' +
        '<div class="an-card"><b>' + esc(String(totals.favorites ?? '—')) + '</b><span>' + esc(t('an_favorites')) + '</span></div>' +
        '<div class="an-card"><b>' + esc(String(totals.shares ?? '—')) + '</b><span>' + esc(t('an_shares')) + '</span></div>' +
      '</div>' +
      '<div class="an-toolbar">' +
        '<div class="gd-seg">' + tabs.map(([tid, lk]) => '<button class="gd-seg-btn' + (tab === tid ? ' on' : '') + '" data-an-tab="' + tid + '" type="button">' + esc(t(lk)) + '</button>').join('') + '</div>' +
        '<label class="an-days"><span>' + esc(t('an_days')) + '</span><select id="an-days">' +
          [['7', '7'], ['30', '30'], ['90', '90'], ['all', 'an_all']].map(([v, lk]) => '<option value="' + v + '"' + (days === v ? ' selected' : '') + '>' + (lk === 'an_all' ? esc(t('an_all')) : esc(v)) + '</option>').join('') +
        '</select></label>' +
        '<button class="btn ghost sm" id="an-csv" type="button"' + (rows.length ? '' : ' disabled') + '>' + esc(t('an_csv')) + '</button>' +
      '</div>' +
      '<div class="an-table-wrap">' + analyticsTableHtml(tab, rows) + '</div>' +
    '</div>';
  }
  function bindAnalyticsPage() {
    document.querySelectorAll('[data-an-tab]').forEach((b) => {
      b.onclick = () => {
        gdView = 'analytics-' + b.getAttribute('data-an-tab');
        gdAnalytics = null;
        renderRail();
        renderGdMain();
      };
    });
    const daysSel = document.getElementById('an-days');
    if (daysSel) daysSel.onchange = () => {
      gdAnalyticsDays = daysSel.value;
      gdAnalytics = null;
      renderGdMain();
    };
    const csvBtn = document.getElementById('an-csv');
    if (csvBtn) csvBtn.onclick = () => analyticsCsv();
  }
  function analyticsCsv() {
    const tab = gdView.replace('analytics-', '');
    const rows = (gdAnalytics && gdAnalytics.rows) || [];
    if (!rows.length) return;
    let csv;
    if (tab === 'favorites') {
      csv = 'file,count\n' + rows.map((r) => '"' + String(r.filename || r.file_id).replace(/"/g, '""') + '",' + r.count).join('\n');
    } else {
      csv = 'date,what,client\n' + rows.map((r) => '"' + String(r.at || '').replace(/"/g, '""') + '","' + String(analyticsWhat(r)).replace(/"/g, '""') + '","' + String(r.client_ref || '').replace(/"/g, '""') + '"').join('\n');
    }
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'shotak-analytics-' + tab + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function renderGalleryDetail(id) {
    contentEl().innerHTML = '<p class="hint">' + esc(t('loading')) + '</p>';
    let g;
    try {
      g = await api('/api/galleries/' + id);
    } catch (err) {
      gdData = null;
      renderRail();
      contentEl().innerHTML = '<p class="err">' + esc(err.message) + '</p><p><a class="back-link" href="#/dashboard">' + esc(t('back_galleries')) + '</a></p>';
      return;
    }
    const expired = Date.now() > new Date(g.expires_at).getTime();
    // Favorites + album picks + testimonials + stats (best-effort —
    // the page works without them).
    let favSum = { byFile: [], byClient: [] };
    let albumSum = { limit: null, byClient: [] };
    let testis = { testimonials: [] };
    let stats = null;
    try { favSum = await api('/api/galleries/' + id + '/favorites'); } catch {}
    try { albumSum = await api('/api/galleries/' + id + '/album-picks'); } catch {}
    try { testis = await api('/api/galleries/' + id + '/testimonials'); } catch {}
    try { stats = await api('/api/galleries/' + id + '/stats'); } catch {}
    const favCounts = {};
    (favSum.byFile || []).forEach((x) => { favCounts[x.file_id] = x.count; });
    const pickedSet = new Set();
    (albumSum.byClient || []).forEach((c) => (c.file_ids || []).forEach((fid) => pickedSet.add(Number(fid))));
    gdData = { g, favSum, albumSum, stats };
    // The upload-section pick survives re-renders (like the filter),
    // but resets when switching galleries or when the section is gone.
    if (gdSectionGalId !== g.id) { gdSectionGalId = g.id; gdSection = null; gdView = 'grid'; gdAnalytics = null; }
    else if (gdSection != null && !(g.sections || []).some((s) => Number(s.id) === Number(gdSection))) gdSection = null;
    const sectionOpts = ((g.sections || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id)))
      .map((s) => '<option value="' + s.id + '">' + esc(s.title) + '</option>').join('');
    // Pixells gallery detail: top bar (back, editable title + event
    // date, publish status, globe, preview), toolbar (tile size,
    // filter, add section, upload + section picker), then the uniform
    // photo grid. The details, cover, fonts and settings live in the
    // right rail (renderRail).
    const published = g.published !== false;
    const dateShown = g.event_date || (g.created_at ? String(g.created_at).slice(0, 10) : '');
    gdData.favCounts = favCounts;
    gdData.pickedSet = pickedSet;
    gdData.testis = testis;
    gdData.expired = expired;
    gdData.sectionOpts = sectionOpts;
    gdData.published = published;
    gdData.dateShown = dateShown;
    renderGdMain();
    renderRail();
    renderRail();
  }

  // Grid bindings (top bar, toolbar, sections, upload, tiles): they
  // live here — not in renderGalleryDetail — so every render of the
  // grid re-binds them. Rail tabs and the rail cover re-render the
  // grid through renderGdMain without re-fetching the gallery, and
  // the old layout left the re-rendered grid with dead controls.
  function bindGdGrid() {
    const g = gdData.g;
    const id = g.id;
    const favCounts = gdData.favCounts;
    const pickedSet = gdData.pickedSet;
    const testis = gdData.testis;
    const published = g.published !== false;
    document.getElementById('gd-globe').onclick = () => copyText(g.link, t('toast_link_copied'));
    document.getElementById('gd-preview').onclick = () => window.open(g.link, '_blank', 'noopener');
    // Inline title edit (pencil): Enter or blur saves, Escape cancels.
    const titleEl = document.getElementById('gd-title');
    document.getElementById('gd-title-edit').onclick = () => {
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 100;
      input.value = g.title;
      input.className = 'gd-title-input';
      input.setAttribute('aria-label', t('f_title'));
      titleEl.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (cancel) => {
        if (done) return;
        done = true;
        const v = input.value.trim();
        if (!cancel && v && v !== g.title) {
          try {
            await api('/api/galleries/' + id, { method: 'PATCH', body: JSON.stringify({ title: v }) });
            toast(t('toast_details_saved'));
          } catch (err) { toast(err.message); }
        }
        renderGalleryDetail(id);
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(false);
        if (e.key === 'Escape') finish(true);
      });
      input.addEventListener('blur', () => finish(false));
    };
    // Publish status pill: a small menu with the two states.
    const statusBtn = document.getElementById('gd-status');
    const statusMenu = document.getElementById('gd-status-menu');
    statusBtn.onclick = (e) => {
      e.stopPropagation();
      statusMenu.hidden = !statusMenu.hidden;
      if (!statusMenu.hidden) {
        const closeOnEsc = (ev) => {
          if (ev.key !== 'Escape') return;
          statusMenu.hidden = true;
          document.removeEventListener('click', closeMenu);
          document.removeEventListener('keydown', closeOnEsc);
          statusBtn.focus();
        };
        const closeMenu = (ev) => {
          if (!statusMenu.contains(ev.target) && ev.target !== statusBtn && !statusBtn.contains(ev.target)) {
            statusMenu.hidden = true;
            document.removeEventListener('click', closeMenu);
            document.removeEventListener('keydown', closeOnEsc);
          }
        };
        document.addEventListener('click', closeMenu);
        document.addEventListener('keydown', closeOnEsc);
      }
    };
    statusMenu.querySelectorAll('[data-pub]').forEach((b) => {
      b.onclick = async () => {
        statusMenu.hidden = true;
        const pub = b.getAttribute('data-pub') === 'true';
        if (pub === published) return;
        try {
          await api('/api/galleries/' + id, { method: 'PATCH', body: JSON.stringify({ published: pub }) });
          if (pub) toast(t('gd_published_toast')); else toast(t('gd_unpublished_toast'));
          renderGalleryDetail(id);
        } catch (err) { toast(err.message); }
      };
    });
    // Tile size toggle + photo filter (favorites / album picks /
    // cover). The filter state survives re-renders (upload refresh).
    // Grouped grids have one .files per section — toggle them all.
    const sizeBtn = document.getElementById('gd-size');
    sizeBtn.onclick = () => {
      gdCompact = !gdCompact;
      sizeBtn.setAttribute('aria-pressed', String(gdCompact));
      document.querySelectorAll('#files-wrap .files').forEach((el) => el.classList.toggle('compact', gdCompact));
    };
    const filterSel = document.getElementById('gd-filter');
    filterSel.value = gdFilter;
    filterSel.onchange = () => { gdFilter = filterSel.value; applyGdFilter(); };

    // Section picker next to the upload button: new uploads land in
    // the selected section ('' = uncategorized).
    const secSel = document.getElementById('gd-upload-section');
    if (secSel) {
      secSel.value = gdSection == null ? '' : String(gdSection);
      secSel.onchange = () => { gdSection = secSel.value ? Number(secSel.value) : null; };
    }

    // Section modal (create / rename): one small modal, same pattern
    // as the new-gallery modal. secModalId null = create, id = rename.
    let secModalId = null;
    let secModalOpener = null;
    const secModal = document.getElementById('gd-sec-modal');
    function openSectionModal(section) {
      // Remember the button that opened the modal so focus can return
      // to it when the modal closes (add-section or a rename button).
      secModalOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      secModalId = section ? Number(section.id) : null;
      const titleEl = document.getElementById('gd-sec-modal-title');
      const submitEl = document.getElementById('gd-sec-submit');
      if (titleEl) titleEl.textContent = section ? t('gd_section_rename_title') : t('gd_section_create');
      if (submitEl) submitEl.textContent = section ? t('gd_section_rename') : t('gd_section_create');
      const inp = document.getElementById('gd-sec-name');
      if (inp) inp.value = section ? section.title : '';
      const errEl = document.getElementById('e-sec');
      if (errEl) errEl.textContent = '';
      if (secModal) { secModal.hidden = false; if (inp) inp.focus({ preventScroll: true }); }
    }
    function closeSectionModal() {
      if (secModal) secModal.hidden = true;
      // Return keyboard focus to the opener, if it is still on the
      // page (a successful submit re-renders the grid right after,
      // so the check must happen here, before that render).
      if (secModalOpener && secModalOpener.isConnected) secModalOpener.focus({ preventScroll: true });
      secModalOpener = null;
    }
    if (secModal) {
      secModal.addEventListener('click', (e) => { if (e.target === secModal) closeSectionModal(); });
      secModal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSectionModal(); });
    }
    const secCancel = document.getElementById('gd-sec-cancel');
    if (secCancel) secCancel.onclick = () => closeSectionModal();
    const secForm = document.getElementById('f-sec');
    if (secForm) secForm.onsubmit = async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('e-sec');
      const name = String(document.getElementById('gd-sec-name').value || '').trim();
      if (name.length < 1 || name.length > 100) { if (errEl) errEl.textContent = t('gd_section_name_bad'); return; }
      try {
        if (secModalId == null) {
          await api('/api/galleries/' + id + '/sections', { method: 'POST', body: JSON.stringify({ title: name }) });
          toast(t('gd_section_created'));
        } else {
          await api('/api/galleries/' + id + '/sections/' + secModalId, { method: 'PATCH', body: JSON.stringify({ title: name }) });
          toast(t('gd_section_renamed'));
        }
        closeSectionModal();
        renderGalleryDetail(id);
      } catch (err) { if (errEl) errEl.textContent = err.message; }
    };
    const addSecBtn = document.getElementById('gd-add-section');
    if (addSecBtn) addSecBtn.onclick = () => openSectionModal(null);

    // Section header controls (rename / delete). The headers live
    // inside #files-wrap, so this re-binds after upload refreshes too.
    function bindSectionHeaders(gg) {
      document.querySelectorAll('#files-wrap [data-sec-rename]').forEach((b) => {
        b.onclick = () => {
          const s = (gg.sections || []).find((x) => Number(x.id) === Number(b.getAttribute('data-sec-rename')));
          if (s) openSectionModal(s);
        };
      });
      document.querySelectorAll('#files-wrap [data-sec-delete]').forEach((b) => {
        b.onclick = async () => {
          if (!confirm(t('gd_section_delete_confirm'))) return;
          try {
            await api('/api/galleries/' + gg.id + '/sections/' + b.getAttribute('data-sec-delete'), { method: 'DELETE' });
            if (gdSection === Number(b.getAttribute('data-sec-delete'))) gdSection = null;
            toast(t('gd_section_deleted'));
            renderGalleryDetail(gg.id);
          } catch (err) { toast(err.message); }
        };
      });
    }
    bindSectionHeaders(g);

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
      // Dropping straight onto the photo grid works too.
      const gridWrap = document.getElementById('files-wrap');
      if (gridWrap) {
        ['dragover', 'dragenter'].forEach((ev) => gridWrap.addEventListener(ev, (e) => { e.preventDefault(); }));
        gridWrap.addEventListener('drop', (e) => {
          e.preventDefault();
          const dt = e.dataTransfer;
          if (dt && dt.files && dt.files.length) { input.files = dt.files; input.dispatchEvent(new Event('change')); }
        });
      }
    }
    input.onchange = async () => {
      const selected = Array.from(input.files || []);
      if (!selected.length) return;
      // One selection holds at most 200 photos — anything beyond that is
      // trimmed with a clear message, never silently sent as one request.
      let files = selected;
      if (files.length > MAX_SELECT_FILES) {
        toast(t('up_too_many', { n: files.length, max: MAX_SELECT_FILES }));
        files = files.slice(0, MAX_SELECT_FILES);
      }
      const status = document.getElementById('up-status');
      if (picked) picked.textContent = t('up_picked', { n: files.length, max: MAX_SELECT_FILES });
      status.innerHTML =
        '<div class="up-progress"><div class="up-progress-bar" id="up-bar" style="width:0%"></div></div>' +
        '<div class="up-progress-text" id="up-progress-text">' + esc(t('up_preparing')) + '</div>' +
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
        if (progText) progText.textContent = t('up_start_fail', { err: err.message });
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
        if (progText) progText.textContent = t('up_progress', { done: done + failed, total: files.length });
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
          const res = await api('/api/galleries/' + id + '/upload-confirm', { method: 'POST', body: JSON.stringify({ keys: succeededKeys, section_id: gdSection }) });
          confirmed = (res.added || []).length;
          skipped = res.skipped || [];
        } catch (err) {
          toast(t('up_confirm_fail', { err: err.message }));
        }
      }
      if (progText) progText.textContent = t('up_done_base', { n: confirmed, total: files.length }) + (failed ? t('up_done_failed', { n: failed }) : '') + (skipped.length ? t('up_done_skipped', { n: skipped.length }) : '');
      if (activeEl) activeEl.innerHTML = '';
      if (failedNames.length) {
        status.innerHTML += '<div class="up-failed">' + failedNames.slice(0, 10).map((n) => '<div class="bad">✕ ' + esc(n) + '</div>').join('') +
          (failedNames.length > 10 ? '<div class="bad">' + esc(t('up_failed_more', { n: failedNames.length - 10 })) + '</div>' : '') + '</div>';
      }
      toast(t('up_done_base', { n: confirmed, total: files.length }) + (failed ? t('up_done_failed', { n: failed }) : ''));
      input.value = '';
      if (picked) picked.textContent = '';
      try {
        const fresh = await api('/api/galleries/' + id);
        document.getElementById('files-wrap').innerHTML = filesHtml(fresh, favCounts, fresh.cover_file_id, pickedSet);
        bindFileDeletes(fresh);
        bindFileMoves(fresh);
        bindSectionHeaders(fresh);
        // The rail shows the live photo count + cover: refresh it too.
        if (gdData) { gdData.g = fresh; renderRail(); }
      } catch { /* keep current list */ }
    };
    bindFileDeletes(g);
    bindFileMoves(g);
    bindStoryActions(id, testis);
  }

  // ---- favorites + testimonials (owner view) ----
  function favoritesSectionHtml(favSum, g) {
    const byClient = favSum.byClient || [];
    if (!byClient.length) return '<div class="card section-card"><h2>' + esc(t('fav_title')) + '</h2><p class="sub">' + esc(t('fav_empty')) + '</p></div>';
    const rows = byClient.map((c, i) => {
      const thumbs = c.file_ids.map((fid) => {
        const f = g.files.find((x) => x.id === fid);
        return f ? '<img class="fav-thumb" loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '">' : '';
      }).join('');
      return '<div class="fav-client"><div class="fav-client-name">' + esc(t('fav_client', { i: i + 1, n: c.file_ids.length })) + '</div><div class="fav-thumbs">' + thumbs + '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>' + esc(t('fav_title')) + ' ❤</h2><p class="sub">' + esc(t('fav_sub')) + '</p>' + rows + '</div>';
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
        return f ? '<img class="fav-thumb" loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt="' + esc(f.filename) + '" title="' + esc(f.filename) + '">' : '';
      }).join('');
      return '<div class="fav-client"><div class="fav-client-name">' + esc(t('pub_album_client', { i: i + 1, n: c.file_ids.length })) + '</div><div class="fav-thumbs">' + thumbs + '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>' + esc(t('pub_album_title')) + ' ✓</h2><p class="sub">' + esc(t('pub_album_limit_label')) + ': ' + esc(limitText) + '</p>' + rows + '</div>';
  }

  function testimonialsSectionHtml(testis) {
    const list = testis.testimonials || [];
    if (!list.length) return '<div class="card section-card"><h2>' + esc(t('pub_reviews_title')) + '</h2><p class="sub">' + esc(t('testi_empty')) + '</p></div>';
    const cards = list.map((rv) => {
      const stars = '★'.repeat(rv.rating || 0) + '☆'.repeat(5 - (rv.rating || 0));
      return '<div class="story-wrap">' +
        '<div class="story-card">' +
          '<div class="story-top">' + (me?.logo_url ? '<img src="' + esc(me.logo_url) + '" alt="">' : '') + '<span>' + esc(me?.name || t('brand')) + '</span></div>' +
          '<div class="story-text">“' + esc(rv.text) + '”</div>' +
          (rv.rating ? '<div class="story-stars">' + stars + '</div>' : '') +
          '<div class="story-name">— ' + esc(rv.client_name || t('anon_client')) + '</div>' +
          '<div class="story-foot">' + esc(t('brand')) + '</div>' +
        '</div>' +
        '<div class="story-actions">' +
          '<button class="btn ghost sm" data-copy-t="' + rv.id + '" type="button">' + esc(t('testi_copy')) + '</button>' +
          '<button class="btn sm" data-dl-t="' + rv.id + '" type="button">' + esc(t('testi_dl')) + '</button>' +
          '<button class="btn danger sm" data-del-t="' + rv.id + '" type="button">' + esc(t('delete_btn')) + '</button>' +
        '</div></div>';
    }).join('');
    return '<div class="card section-card"><h2>' + esc(t('pub_reviews_title')) + '</h2><p class="sub">' + esc(t('testi_sub')) + '</p><div class="story-grid">' + cards + '</div></div>';
  }

  function bindStoryActions(id, testis) {
    document.querySelectorAll('[data-copy-t]').forEach((b) => {
      b.onclick = () => {
        const rv = (testis.testimonials || []).find((x) => x.id === Number(b.getAttribute('data-copy-t')));
        if (rv) copyText(rv.text, t('toast_testi_copied'));
      };
    });
    document.querySelectorAll('[data-dl-t]').forEach((b) => {
      b.onclick = () => {
        const rv = (testis.testimonials || []).find((x) => x.id === Number(b.getAttribute('data-dl-t')));
        if (rv) downloadStoryCard(rv);
      };
    });
    document.querySelectorAll('[data-del-t]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(t('confirm_del_testi'))) return;
        try {
          await api('/api/galleries/' + id + '/testimonials/' + b.getAttribute('data-del-t'), { method: 'DELETE' });
          toast(t('toast_testi_deleted'));
          renderGalleryDetail(id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  // Story card → 1080×1920 PNG, drawn on a plain canvas (no deps):
  // brown background + thin double bronze frame, photographer logo + name
  // in bronze serif, bronze stars, the client's words big in bronze serif,
  // and a "Shotak" footer.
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
  async function downloadStoryCard(rv) {
    const W = 1080, H = 1920;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    // Light cream background + thin double bronze frame.
    ctx.fillStyle = '#f7f2ea'; ctx.fillRect(0, 0, W, H);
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
    // Photographer logo in a cream circle with a bronze ring — skipped if it
    // cannot load cross-origin, because a tainted canvas cannot be downloaded.
    let nameY = 300;
    if (me?.logo_url) {
      try {
        const img = await loadImageAnon(me.logo_url);
        ctx.save();
        ctx.beginPath(); ctx.arc(W / 2, 260, 110, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = '#efe7d8'; ctx.fillRect(W / 2 - 110, 150, 220, 220);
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
    ctx.fillText(me?.name || t('brand'), W / 2, nameY);
    if (rv.rating) {
      ctx.fillStyle = '#b08d57';
      ctx.font = '64px Cairo, "Segoe UI", sans-serif';
      ctx.fillText('★'.repeat(rv.rating) + '☆'.repeat(5 - rv.rating), W / 2, nameY + 100);
    }
    // The client's words — shrink the font until the text fits the band.
    let fontSize = 76;
    let lines = [];
    while (fontSize >= 40) {
      ctx.font = '700 ' + fontSize + 'px "Playfair Display", "Amiri", serif';
      lines = wrapLines(ctx, '“' + rv.text + '”', W - 160);
      if (lines.length * fontSize * 1.5 <= 780) break;
      fontSize -= 6;
    }
    ctx.fillStyle = '#2b2118';
    const lineH = fontSize * 1.5;
    let y = 1080 - ((lines.length - 1) * lineH) / 2;
    for (const ln of lines) { ctx.fillText(ln, W / 2, y); y += lineH; }
    ctx.font = '700 48px "Playfair Display", "Amiri", serif';
    ctx.fillStyle = 'rgba(43, 33, 24, 0.85)';
    ctx.fillText('— ' + (rv.client_name || t('anon_client')), W / 2, H - 300);
    ctx.font = '900 60px "Playfair Display", "Amiri", serif';
    ctx.fillStyle = bronzeGrad;
    ctx.fillText(t('brand'), W / 2, H - 160);
    cv.toBlob((blob) => {
      if (!blob) { toast(t('toast_story_fail')); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'shotak-story-' + rv.id + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(t('toast_story_dl'));
    }, 'image/png');
  }

  // Owner photo grid (Pixells-style): every photo in an identical
  // square tile on a light background — NOT the public masonry grid.
  // Nothing under the photos: no filename/size caption. The only
  // actions are two corner circles on the photo itself — download
  // top-right, delete bottom-left (physical sides, same in RTL/LTR)
  // — plus a small "Cover" badge on the cover photo. Tiles carry
  // data-fav / data-pick / data-cover so the toolbar filter can hide
  // the ones that do not match; the filter state survives re-renders.
  // One tile (same markup everywhere): uniform square, cover badge,
  // download + delete corner buttons, filter data attributes.
  function fileTileHtml(f, g, favCounts, coverFileId, pickedSet) {
    const isCover = Number(f.id) === Number(coverFileId);
    const isFav = (favCounts[f.id] || 0) > 0;
    const isPick = pickedSet.has(Number(f.id));
    const show = gdFilter === 'all'
      || (gdFilter === 'fav' && isFav)
      || (gdFilter === 'picks' && isPick)
      || (gdFilter === 'cover' && isCover);
    // Per-photo "move to section": a third corner circle (bottom-right,
    // next to download + delete) that opens a small menu with
    // "Uncategorized" + the gallery's sections, the photo's current
    // one checked. With zero sections there is nothing to move to, so
    // the button and menu are omitted entirely and the tile is exactly
    // the old markup.
    const sections = (g.sections || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
    const moveMenu = !sections.length ? '' :
      '<button class="corner-btn br" data-movebtn="' + f.id + '" type="button" aria-label="' + esc(t('gd_section_move')) + '" aria-haspopup="true" aria-expanded="false">' + ICO_MOVE + '</button>' +
      '<div class="gd-move-menu" data-movemenu="' + f.id + '" hidden>' +
        '<button type="button" data-move-to="" data-movefile="' + f.id + '"' + (f.section_id == null ? ' class="on" aria-current="true"' : '') + '><span class="gd-move-check">✓</span>' + esc(t('gd_section_uncategorized')) + '</button>' +
        sections.map((s) => '<button type="button" data-move-to="' + s.id + '" data-movefile="' + f.id + '"' + (Number(f.section_id) === Number(s.id) ? ' class="on" aria-current="true"' : '') + '><span class="gd-move-check">✓</span>' + esc(s.title) + '</button>').join('') +
      '</div>';
    return '<div class="file" data-fav="' + (isFav ? '1' : '0') + '" data-pick="' + (isPick ? '1' : '0') + '" data-cover="' + (isCover ? '1' : '0') + '"' + (show ? '' : ' hidden') + '><div class="ph">' +
      '<img loading="lazy" src="' + esc(ownerThumbUrl(g.id, f.id)) + '" alt="' + esc(f.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(ownerFileUrl(g.id, f.id, false)) + '">' +
      (isCover ? '<span class="cover-badge">' + esc(t('gd_rail_cover_badge')) + '</span>' : '') +
      '<a class="corner-btn tr" href="' + esc(ownerFileUrl(g.id, f.id, false)) + '" download="' + esc(f.filename) + '" aria-label="' + esc(t('aria_dl_photo')) + '">' + ICO_DOWN + '</a>' +
      '<button class="corner-btn bl danger" data-delfile="' + f.id + '" type="button" aria-label="' + esc(t('aria_del_photo')) + '">' + ICO_TRASH + '</button>' +
      moveMenu +
      '</div></div>';
  }

  function fileTilesHtml(files, g, favCounts, coverFileId, pickedSet) {
    return '<div class="files' + (gdCompact ? ' compact' : '') + '">' + files.map((f) => fileTileHtml(f, g, favCounts, coverFileId, pickedSet)).join('') + '</div>';
  }

  // Owner grid: flat when there are no sections (exactly the old
  // markup), grouped under section headers once sections exist —
  // uncategorized first, then sections in order. An empty section
  // still shows its header (so it can be renamed / deleted); an
  // empty gallery with no sections shows the plain empty state.
  function filesHtml(g, favCounts, coverFileId, pickedSet) {
    const picks = pickedSet || new Set();
    const sections = (g.sections || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
    if (!sections.length) {
      if (!g.files.length) return '<div class="empty">' + esc(t('files_empty')) + '</div>';
      return fileTilesHtml(g.files, g, favCounts, coverFileId, picks);
    }
    const inSection = (f, sid) => Number(f.section_id) === Number(sid);
    const uncat = g.files.filter((f) => f.section_id == null || !sections.some((s) => inSection(f, s.id)));
    const groups = [];
    if (uncat.length) groups.push({ id: null, title: t('gd_section_uncategorized'), files: uncat });
    for (const s of sections) groups.push({ id: s.id, title: s.title, files: g.files.filter((f) => inSection(f, s.id)) });
    return groups.map((gr) =>
      '<div class="gd-group" data-section="' + (gr.id == null ? '' : gr.id) + '">' +
      '<div class="gd-group-head"><h3>' + esc(gr.title) + ' <span class="gd-group-count">' + gr.files.length + '</span></h3>' +
      (gr.id == null ? '' : '<span class="gd-group-actions">' +
        '<button class="gd-group-btn" data-sec-rename="' + gr.id + '" type="button">' + esc(t('gd_section_rename')) + '</button>' +
        '<button class="gd-group-btn danger" data-sec-delete="' + gr.id + '" type="button">' + esc(t('gd_section_delete')) + '</button></span>') +
      '</div>' +
      (gr.files.length ? fileTilesHtml(gr.files, g, favCounts, coverFileId, picks) : '<p class="hint gd-group-empty">' + esc(t('gd_section_empty')) + '</p>') +
      '</div>').join('');
  }

  // Re-apply the toolbar filter to the tiles already on the page.
  // A group with no visible tile hides too (an empty section keeps
  // its header only while no filter is active).
  function applyGdFilter() {
    document.querySelectorAll('#files-wrap .file').forEach((el) => {
      const show = gdFilter === 'all'
        || (gdFilter === 'fav' && el.getAttribute('data-fav') === '1')
        || (gdFilter === 'picks' && el.getAttribute('data-pick') === '1')
        || (gdFilter === 'cover' && el.getAttribute('data-cover') === '1');
      el.hidden = !show;
    });
    document.querySelectorAll('#files-wrap .gd-group').forEach((gr) => {
      gr.hidden = gdFilter !== 'all' && !gr.querySelector('.file:not([hidden])');
    });
  }

  function bindFileDeletes(g) {
    document.querySelectorAll('[data-delfile]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(t('confirm_del_photo'))) return;
        try {
          const del = await api('/api/galleries/' + g.id + '/photos/' + b.getAttribute('data-delfile'), { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast(t('toast_cloud_fail_photo'));
          else toast(t('toast_photo_deleted'));
          renderGalleryDetail(g.id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  // Move one photo into a section from its tile: the bottom-right
  // corner button toggles the tile's menu; picking an item PATCHes
  // the photo's section (null = uncategorized) and the page
  // re-renders, so the photo lands under its new section header with
  // fresh counts. Favorite / pick / cover state is untouched by the
  // move (it comes from the server data, not the section). The menu
  // closes on an outside click or Escape — a tap, not a hover, so it
  // works on touch. Nothing is bound when the gallery has no
  // sections (the tiles have no move button at all then).
  function bindFileMoves(g) {
    const sections = (g.sections || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
    if (!sections.length) return;
    function closeAllMenus() {
      document.querySelectorAll('#files-wrap .gd-move-menu:not([hidden])').forEach((m) => { m.hidden = true; });
      document.querySelectorAll('#files-wrap [data-movebtn][aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    }
    document.querySelectorAll('#files-wrap [data-movebtn]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const menu = document.querySelector('#files-wrap [data-movemenu="' + btn.getAttribute('data-movebtn') + '"]');
        if (!menu) return;
        const willOpen = menu.hidden;
        closeAllMenus();
        if (!willOpen) return;
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        const closeOnDoc = (ev) => {
          if (!menu.contains(ev.target) && ev.target !== btn && !btn.contains(ev.target)) {
            menu.hidden = true;
            btn.setAttribute('aria-expanded', 'false');
            document.removeEventListener('click', closeOnDoc);
            document.removeEventListener('keydown', closeOnKey);
          }
        };
        const closeOnKey = (ev) => {
          if (ev.key === 'Escape') {
            menu.hidden = true;
            btn.setAttribute('aria-expanded', 'false');
            document.removeEventListener('click', closeOnDoc);
            document.removeEventListener('keydown', closeOnKey);
          }
        };
        document.addEventListener('click', closeOnDoc);
        document.addEventListener('keydown', closeOnKey);
      };
    });
    document.querySelectorAll('#files-wrap [data-move-to]').forEach((item) => {
      item.onclick = async (e) => {
        e.stopPropagation();
        const fileId = item.getAttribute('data-movefile');
        const raw = item.getAttribute('data-move-to');
        const dest = raw === '' ? null : Number(raw);
        const destTitle = raw === '' ? t('gd_section_uncategorized') : (sections.find((s) => Number(s.id) === dest) || {}).title || '';
        try {
          await api('/api/galleries/' + g.id + '/photos/' + fileId + '/section', { method: 'PATCH', body: JSON.stringify({ section_id: dest }) });
          toast(t('gd_section_moved', { section: destTitle }));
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
      ? '<div class="cover-now"><img src="' + esc(ownerFileUrl(g.id, cover.id, true)) + '" alt="' + esc(cover.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(ownerFileUrl(g.id, cover.id, false)) + '"><span class="cover-name">' + esc(t('cover_now', { file: cover.filename })) + '</span></div>'
      : '<p class="hint">' + esc(t('cover_none')) + '</p>';
    return now +
      '<label class="cover-pick">' + esc(t('cover_pick')) + '<input type="file" id="cover-file" accept="image/*"></label>' +
      '<div class="cover-actions">' +
        '<button class="btn accent" id="cover-save" type="button">' + esc(t('cover_upload')) + '</button>' +
        (cover ? '<button class="btn ghost" id="cover-remove" type="button">' + esc(t('cover_remove')) + '</button>' : '') +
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
    if (!ok) throw new Error(t('err_upload_photo'));
    const res = await api('/api/galleries/' + gid + '/upload-confirm', { method: 'POST', body: JSON.stringify({ keys: [u.key] }) });
    const added = (res.added || [])[0];
    if (!added) throw new Error(t('err_confirm_photo'));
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
      if (!file) { if (errEl) errEl.textContent = t('cover_need_file'); return; }
      if (!file.type || !file.type.startsWith('image/')) { if (errEl) errEl.textContent = t('cover_need_image'); return; }
      if (file.size > MAX_COVER_BYTES) { if (errEl) errEl.textContent = t('cover_too_big'); return; }
      saveBtn.disabled = true;
      if (barWrap) barWrap.hidden = false;
      if (bar) bar.style.width = '0%';
      if (statusEl) statusEl.textContent = t('cover_uploading');
      try {
        const added = await uploadOnePhoto(id, file, (p) => {
          if (bar) bar.style.width = Math.round(p * 100) + '%';
          if (statusEl) statusEl.textContent = t('cover_uploading_pct', { pct: Math.round(p * 100) });
        });
        await api('/api/galleries/' + id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_file_id: added.id }) });
        toast(t('toast_cover_set'));
        renderGalleryDetail(id);
      } catch (err) {
        if (errEl) errEl.textContent = err.message;
        toast(err.message);
      } finally { saveBtn.disabled = false; }
    };
    if (removeBtn) removeBtn.onclick = async () => {
      if (!confirm(t('confirm_cover_remove'))) return;
      try {
        await api('/api/galleries/' + id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_file_id: null }) });
        toast(t('toast_cover_removed'));
        renderGalleryDetail(id);
      } catch (err) { toast(err.message); }
    };
  }

  // ---- settings ----
  function renderSettings() {
    contentEl().innerHTML =
      '<div class="page-head"><div><h1>' + esc(t('nav_settings')) + '</h1><p>' + esc(t('set_sub')) + '</p></div></div>' +
      '<div class="card" style="max-width:640px;margin-bottom:16px"><h2>' + esc(t('label_name')) + '</h2>' +
        '<form id="f-name"><label>' + esc(t('label_name')) + '<input type="text" name="name" required maxlength="100" value="' + esc(me?.name || '') + '"></label>' +
        '<p class="err" id="e-name"></p><button class="btn" type="submit">' + esc(t('set_save_name')) + '</button></form></div>' +
      '<div class="card" style="max-width:640px"><h2>' + esc(t('set_logo_title')) + '</h2><p class="sub">' + esc(t('set_logo_sub')) + '</p>' +
        (me?.logo_url ? '<div class="logo-preview"><img id="logo-now" src="' + esc(me.logo_url) + '" alt="' + esc(t('set_logo_now_alt')) + '"></div>' : '<p class="hint">' + esc(t('set_logo_none')) + '</p>') +
        '<label>' + esc(t('set_logo_pick')) + '<input type="file" id="logo-file" accept="image/jpeg,image/png,image/webp,image/gif"></label>' +
        '<div class="logo-preview" id="logo-preview" hidden><img id="logo-img" alt="' + esc(t('set_logo_preview_alt')) + '"></div>' +
        '<p class="err" id="e-logo"></p>' +
        '<button class="btn accent" id="logo-save" type="button" disabled">' + esc(t('set_save_logo')) + '</button></div>' +
      '<div class="card" style="max-width:640px;margin-top:16px"><h2>' + esc(t('set_social_title')) + '</h2><p class="sub">' + esc(t('set_social_sub')) + '</p>' +
        '<form id="f-social">' +
        ['instagram', 'facebook', 'tiktok', 'whatsapp', 'website'].map((f) => {
          const labels = { instagram: t('soc_instagram'), facebook: t('soc_facebook_label'), tiktok: t('soc_tiktok'), whatsapp: t('soc_whatsapp'), website: t('soc_website') };
          const ph = { instagram: t('ph_instagram'), facebook: t('ph_facebook'), tiktok: t('ph_tiktok'), whatsapp: t('ph_whatsapp'), website: t('ph_website') };
          return '<label>' + labels[f] + '<input type="text" name="' + f + '" maxlength="200" placeholder="' + ph[f] + '" value="' + esc((me?.social_links || {})[f] || '') + '"></label>';
        }).join('') +
        '<p class="err" id="e-social"></p><button class="btn" type="submit">' + esc(t('set_save_social')) + '</button></form></div>';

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
        toast(t('toast_social_saved'));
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
        toast(t('toast_name_saved'));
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
        toast(t('toast_logo_saved'));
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
    view.innerHTML = '<p class="hint" style="text-align:center">' + esc(t('loading')) + '</p>';
    let meta;
    try {
      meta = await api('/api/g/' + code);
    } catch (err) {
      // Expired galleries answer 410 + error 'expired' (see the
      // server's loadPublicGallery); anything else is not-found.
      const msg = err.message || '';
      const isExpired = msg === 'expired' || msg.indexOf('410') !== -1;
      view.innerHTML = '<div class="pub"><h1>' + esc(isExpired ? t('pub_expired_title') : t('pub_not_found')) + '</h1><p class="by">' + esc(isExpired ? t('pub_expired_text') : msg) + '</p><p><a href="#/">' + esc(t('pub_home_link')) + '</a></p></div>';
      return;
    }
    const coupleTitle = coupleNames(meta);
    const heroSub = t('pub_hero_sub', { n: meta.fileCount, date: fmtDate(meta.expires_at) });
    const titleLatin = isLatinTitle(coupleTitle);
    const eyebrowLatin = isLatinTitle(meta.photographer_name || t('brand'));
    const coverLabel = t('pub_cover_label');
    const titleHtml = heroTitleLines(coupleTitle).map((line) =>
      '<span class="pub-hero-name' + (line === '&' ? ' pub-hero-amp' : '') + '">' + esc(line) + '</span>').join('');
    const pubSettings = meta.settings || {};
    const pubCoverStyle = COVER_STYLES.some((x) => x.id === pubSettings.cover_style) ? pubSettings.cover_style : DEFAULT_COVER_STYLE;
    const pubTheme = THEMES[pubSettings.theme] ? pubSettings.theme : DEFAULT_THEME;
    const pubFocal = typeof pubSettings.cover_focal === 'string' ? 'object-position:' + pubSettings.cover_focal + ';' : '';
    const pubShowDate = pubSettings.show_event_date !== false && meta.event_date;
    const pubFaceLogin = pubSettings.face_login_enabled === true && meta.ai_index && meta.ai_index.faces && meta.ai_index.faces.length;
    view.innerHTML =
      '<div class="pub" style="' + esc(themeVars(pubTheme)) + '">' +
        '<section class="pub-hero pub-hero-bignames" data-cover-style="' + esc(pubCoverStyle) + '">' +
          '<div class="pub-hero-bg" id="pub-hero-photo">' +
            (meta.cover_url && pubCoverStyle !== 'no-cover' ? '<img src="' + esc(meta.cover_url) + '" alt="" onerror="this.remove()" style="' + esc(pubFocal) + '">' : '') +
          '</div>' +
          '<div class="pub-hero-content">' +
            '<div class="pub-hero-eyebrow' + (eyebrowLatin ? ' latin' : '') + '">' + esc(meta.photographer_name || t('brand')) + '</div>' +
            '<h1 class="pub-hero-title' + (titleLatin ? ' pub-hero-title-latin' : '') + '" style="font-family:' + esc(coverFontFamily(meta.cover_font)) + '">' + titleHtml + '</h1>' +
            '<p class="pub-hero-label' + (isLatinTitle(coverLabel) ? ' latin' : '') + '">' + esc(coverLabel) + '</p>' +
            (pubShowDate ? '<p class="pub-hero-date">' + esc(fmtDate(meta.event_date)) + '</p>' : '') +
            '<p class="pub-hero-sub">' + esc(heroSub) + '</p>' +
          '</div>' +
          '<button class="pub-hero-cta" type="button">' + esc(t('pub_cover_cta')) + '</button>' +
        '</section>' +
        '<div class="card lock" id="pub-lock"><h2>' + esc(t('pub_unlock_title')) + '</h2><p class="sub">' + esc(t('pub_unlock_sub')) + '</p>' +
          '<form id="f-unlock"><label>' + esc(t('pub_unlock_label')) + '<input type="password" name="password" required></label>' +
          '<p class="err" id="e-unlock"></p><button class="btn accent" type="submit">' + esc(t('pub_unlock_btn')) + '</button></form>' +
          (pubFaceLogin ? '<button class="btn ghost" id="pub-face-login" type="button">' + esc(t('pub_face_login')) + '</button><input type="file" id="pub-face-input" accept="image/*" hidden>' : '') +
          '<div id="pub-snippets"></div></div>' +
        '<div id="pub-files"></div>' +
        '<div id="reviews-wrap"></div>' +
        '<div id="testi-wrap"></div>' +
        '<div id="pub-social">' + pubSocialHtml(meta) + '</div>' +
      '</div>';

    // Cover button scrolls down to the password form (or the photos once unlocked).
    const coverBtn = document.querySelector('.pub-hero-cta');
    if (coverBtn) coverBtn.onclick = () => {
      const lock = document.getElementById('pub-lock');
      const el = (lock && lock.style.display !== 'none') ? lock : document.getElementById('pub-files');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    };

    // An unlocked session survives a language switch (route re-render).
    if (pub && pub.code === code) showUnlockedPub();

    // Snippets: the teaser photos shown before the password (when the
    // photographer turned them on).
    if (pubSettings.show_snippets) loadSnippets(code);

    document.getElementById('f-unlock').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('e-unlock');
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + code + '/unlock', { method: 'POST', body: JSON.stringify({ password: fd.get('password'), client_ref: getClientRef() }) });
        await unlockWith(d, code, meta);
      } catch (err) { errEl.textContent = err.message; }
    };
    // Face login: a selfie whose descriptor matches a scanned person
    // unlocks as a guest (view + favorites, no downloads).
    const faceLoginBtn = document.getElementById('pub-face-login');
    if (faceLoginBtn) faceLoginBtn.onclick = () => {
      const input = document.getElementById('pub-face-input');
      if (input) input.click();
    };
    const faceInput = document.getElementById('pub-face-input');
    if (faceInput) faceInput.onchange = async () => {
      const file = (faceInput.files || [])[0];
      if (!file) return;
      const errEl = document.getElementById('e-unlock');
      errEl.textContent = '';
      faceLoginBtn.disabled = true;
      try {
        const descriptor = await descriptorFromFile(file);
        if (!descriptor) { errEl.textContent = t('pub_face_no_face'); return; }
        const d = await api('/api/g/' + code + '/unlock', { method: 'POST', body: JSON.stringify({ face_descriptor: descriptor, client_ref: getClientRef() }) });
        await unlockWith(d, code, meta);
      } catch (err) { errEl.textContent = err.message; }
      finally { faceLoginBtn.disabled = false; faceInput.value = ''; }
    };
  }

  // Shared unlock (password or face login): build the session, load
  // the client's favorites + album picks, then show the gallery.
  async function unlockWith(d, code, meta) {
    pub = {
      code, token: d.token, level: d.level || 'client',
      settings: d.settings || (meta && meta.settings) || {},
      aiIndex: d.ai_index || (meta && meta.ai_index) || null,
      pin: null,
      files: d.files || [], favs: new Set(), favOnly: false,
      picks: new Set(), pickOnly: false, albumLimit: d.album_pick_limit ?? null,
      myTesti: null, testiEdit: false, testiRating: 0, coverId: d.cover_file_id ?? null, meta,
      faceGroups: null, faceStatus: 'idle', faceProgress: null, faceSelected: null, faceCancel: false, faceColor: null,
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
  }

  // Snippet photos before the password: thumbnails only, never the
  // originals. A teaser — it never blocks the lock form.
  async function loadSnippets(code) {
    const wrap = document.getElementById('pub-snippets');
    if (!wrap) return;
    try {
      const d = await api('/api/g/' + code + '/snippets');
      const list = d.snippets || [];
      if (!list.length) { wrap.innerHTML = ''; return; }
      wrap.innerHTML = '<h3>' + esc(t('pub_snippets_title')) + '</h3><div class="pub-snip-grid">' +
        list.map((s) => '<img loading="lazy" src="' + esc(s.url) + '" alt="">').join('') + '</div>';
    } catch { /* snippets are a teaser — never block the lock form */ }
  }

  // One face descriptor from a photo file (selfie): Tiny detector,
  // fast — used for face login and for "find me by selfie".
  async function descriptorFromFile(file) {
    const faceapi = await loadFaceApi();
    await ensureFaceModels(faceapi);
    const img = await loadImageEl(file);
    const canvas = downscaleImage(img, 480);
    const dets = await faceapi.detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors();
    if (!dets.length) return null;
    dets.sort((a, b) => (b.detection.box.width * b.detection.box.height) - (a.detection.box.width * a.detection.box.height));
    return Array.from(dets[0].descriptor);
  }

  // The unlocked public view: cover hero photo, masonry grid, reviews,
  // opinion box. Reads the module-level `pub` session.
  function showUnlockedPub() {
    if (!pub) return;
    const lock = document.getElementById('pub-lock');
    if (lock) lock.style.display = 'none';
    // The hero button stops being a password button the moment the
    // gallery unlocks: it becomes a down-arrow that scrolls to the
    // photos, so no password wording remains in the cover.
    const coverBtn = document.querySelector('.pub-hero-cta');
    if (coverBtn) {
      coverBtn.textContent = '⌄';
      coverBtn.setAttribute('aria-label', t('scroll_photos'));
      coverBtn.classList.add('is-arrow');
    }
    // Cover hero: the photo the photographer picked, else the first one.
    const hero = document.getElementById('pub-hero-photo');
    if (hero) {
      const cover = pub.files.find((f) => f.id === Number(pub.coverId)) || pub.files[0];
      const focal = (pub.settings && pub.settings.cover_focal) ? ' style="object-position:' + esc(pub.settings.cover_focal) + '"' : '';
      if (cover) hero.innerHTML = '<img src="' + esc(cover.url) + '" alt="' + esc(cover.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(cover.url + '&direct=1') + '"' + focal + '>';
    }
    // The owner's scanned index (if any) gives the faces bar instantly —
    // no on-device scan needed. Otherwise the client scans live.
    if (pub.faceStatus === 'idle' && pub.aiIndex && pub.aiIndex.faces && pub.aiIndex.faces.length) {
      pub.faceGroups = pub.aiIndex.faces.map((f) => ({ id: f.id, thumb: f.thumb, fileIds: (f.fileIds || []).map(Number) }));
      pub.faceStatus = 'ready';
    }
    renderPubFiles();
    loadTestimonialBox();
    loadReviews();
  }

  // ---- faces filter (public gallery) ----
  // The client taps "Faces": the browser finds the faces in the album,
  // groups them per person, and shows a circle per person — tapping a
  // circle shows only that person's photos. Everything runs on the
  // device (face-api.js is served from this site; the model weights load
  // from the jsDelivr CDN); no photo or face data is ever uploaded.
  // Grouping is a best match, not perfect: the same person can split
  // into two circles, and lookalikes can merge.
  let faceApiPromise = null;
  function loadFaceApi() {
    if (window.faceapi) return Promise.resolve(window.faceapi);
    if (faceApiPromise) return faceApiPromise;
    faceApiPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/face-api.min.js';
      s.onload = () => resolve(window.faceapi);
      s.onerror = () => { faceApiPromise = null; reject(new Error('face lib failed to load')); };
      document.head.appendChild(s);
    });
    return faceApiPromise;
  }
  const FACE_MODELS_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model';
  let faceModelsReady = false;
  async function ensureFaceModels(faceapi) {
    if (faceModelsReady) return;
    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODELS_URL);
    await faceapi.nets.faceLandmark68Net.loadFromUri(FACE_MODELS_URL);
    await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS_URL);
    faceModelsReady = true;
  }
  function loadImageEl(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
  function downscaleImage(img, maxW) {
    const scale = Math.min(1, maxW / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  function faceThumb(canvas, box) {
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    let side = Math.max(box.width, box.height) * 1.6;
    side = Math.min(side, canvas.width, canvas.height);
    const sx = Math.max(0, Math.min(canvas.width - side, cx - side / 2));
    const sy = Math.max(0, Math.min(canvas.height - side, cy - side / 2));
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    c.getContext('2d').drawImage(canvas, sx, sy, side, side, 0, 0, 96, 96);
    return c.toDataURL('image/jpeg', 0.85);
  }
  // Pure grouping: items carry a 128-d descriptor; two faces belong to
  // the same person when their Euclidean distance is under 0.6
  // (face-api's standard match threshold). `dist` is injected so the
  // logic is unit-testable without the models.
  function groupFaceItems(items, dist) {
    const groups = [];
    for (const it of items) {
      let best = null, bestD = 0.6;
      for (const g of groups) {
        const d = dist(it.descriptor, g.rep);
        if (d < bestD) { bestD = d; best = g; }
      }
      if (best) best.items.push(it);
      else groups.push({ rep: it.descriptor, items: [it], thumb: it.thumb });
    }
    return groups;
  }
  async function startFaceAnalysis() {
    if (!pub || pub.faceStatus === 'analyzing') return;
    pub.faceStatus = 'analyzing'; pub.faceCancel = false; pub.faceSelected = null;
    pub.faceProgress = { done: 0, total: pub.files.length };
    renderPubFiles();
    const code = pub.code;
    try {
      const faceapi = await loadFaceApi();
      await ensureFaceModels(faceapi);
      const items = [];
      for (let i = 0; i < pub.files.length; i++) {
        if (!pub || pub.code !== code || pub.faceCancel) return;
        const f = pub.files[i];
        try {
          const res = await fetch(f.url + '&thumb=1');
          if (!res.ok) continue;
          const img = await loadImageEl(await res.blob());
          const canvas = downscaleImage(img, 480);
          const dets = await faceapi.detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors();
          for (const d of dets) {
            items.push({ fileId: f.id, descriptor: d.descriptor, thumb: faceThumb(canvas, d.detection.box) });
          }
        } catch { /* one bad photo never stops the analysis */ }
        if (!pub || pub.code !== code) return;
        pub.faceProgress = { done: i + 1, total: pub.files.length };
        const el = document.getElementById('face-progress-text');
        if (el) el.textContent = t('face_progress', { done: i + 1, total: pub.files.length });
      }
      if (!pub || pub.code !== code || pub.faceCancel) return;
      const groups = groupFaceItems(items, (a, b) => faceapi.euclideanDistance(a, b));
      groups.sort((a, b) => b.items.length - a.items.length);
      pub.faceGroups = groups.map((g, i) => ({ id: i, thumb: g.thumb, fileIds: g.items.map((x) => x.fileId) }));
      pub.faceStatus = pub.faceGroups.length ? 'ready' : 'none';
    } catch (err) {
      if (!pub || pub.code !== code || pub.faceCancel) return;
      pub.faceStatus = 'error';
    }
    if (pub && pub.code === code) renderPubFiles();
  }

  function faceBarHtml() {
    if (!pub) return '';
    // The photographer can switch AI search off for a gallery — then
    // the whole faces bar (scan, selfie, colors) disappears.
    if (pub.settings && pub.settings.ai_search_enabled === false) return '';
    const idx = pub.aiIndex;
    const hasIndex = !!(idx && idx.faces && idx.faces.length);
    const colorCounts = {};
    if (idx && idx.colors) Object.values(idx.colors).forEach((c) => { colorCounts[c] = (colorCounts[c] || 0) + 1; });
    let html = '';
    if (pub.faceStatus === 'analyzing') {
      const p = pub.faceProgress || { done: 0, total: pub.files.length };
      html = '<span id="face-progress-text">' + esc(t('face_progress', { done: p.done, total: p.total })) + '</span>' +
        '<button class="btn ghost sm" id="face-cancel" type="button">' + esc(t('face_cancel')) + '</button>';
    } else if (pub.faceStatus === 'ready' && pub.faceGroups) {
      html = '<div class="face-panel">' +
        '<button class="btn ghost sm face-all' + (pub.faceSelected == null && !pub.faceColor ? ' active' : '') + '" id="face-all" type="button">' + esc(t('face_all')) + '</button>' +
        pub.faceGroups.map((g) => '<button class="face-circle' + (pub.faceSelected && String(pub.faceSelected.id) === String(g.id) ? ' on' : '') + '" data-face="' + esc(String(g.id)) + '" type="button" aria-label="' + esc(t('face_photos', { n: g.fileIds.length })) + '">' +
          '<img src="' + esc(g.thumb) + '" alt="">' +
          '<span>' + esc(t('face_photos', { n: g.fileIds.length })) + '</span></button>').join('') +
        '</div>';
    } else if (pub.faceStatus === 'none') {
      html = '<span class="hint">' + esc(t('face_none')) + '</span>';
    } else if (pub.faceStatus === 'error') {
      html = '<span class="err">' + esc(t('face_fail')) + '</span>' +
        '<button class="btn ghost sm" id="face-start" type="button">' + esc(t('face_btn')) + '</button>';
    } else {
      html = '<button class="btn ghost sm" id="face-start" type="button">' + esc(t('face_btn')) + '</button>' +
        '<span class="hint">' + esc(t('face_note')) + '</span>';
    }
    // Selfie search: "find my photos" from the scanned index or the
    // live scan — the descriptor is computed on the device.
    if (hasIndex || pub.faceStatus === 'ready') {
      html += '<button class="btn ghost sm" id="face-selfie" type="button">' + esc(t('pub_face_search')) + '</button>' +
        '<input type="file" id="pub-selfie-input" accept="image/*" hidden>';
    }
    if (pub.faceSelected && pub.faceSelected.id === 'selfie') {
      html += '<span class="hint">' + esc(t('pub_face_results')) + ' · ' + esc(String(pub.faceSelected.fileIds.length)) + '</span>';
    }
    if (Object.keys(colorCounts).length) {
      html += '<div class="face-colors">' + FACE_COLORS.filter((c) => colorCounts[c]).map((c) =>
        '<button class="face-color-chip' + (pub.faceColor === c ? ' on' : '') + '" data-color="' + c + '" type="button"><i class="ai-dot ai-dot-' + c + '"></i>' + esc(t('ai_color_' + c)) + ' · ' + esc(String(colorCounts[c])) + '</button>').join('') + '</div>';
    }
    return html;
  }

  // The photos currently shown in the grid. The no-ZIP download uses
  // the same list, so an active filter (face / color / album picks /
  // favorites) downloads only the filtered photos.
  function pubShownFiles() {
    if (!pub) return [];
    // Album-pick filter takes precedence over the favorites filter; the
    // two chips are mutually exclusive (toggling one turns the other off).
    // The face filter takes precedence over both; the color filter over
    // the pick/favorite filters.
    if (pub.faceSelected != null) return pub.files.filter((f) => pub.faceSelected.fileIds.includes(f.id));
    if (pub.faceColor) {
      const colors = (pub.aiIndex && pub.aiIndex.colors) || {};
      return pub.files.filter((f) => colors[f.id] === pub.faceColor);
    }
    return pub.pickOnly ? pub.files.filter((f) => pub.picks.has(f.id))
      : pub.favOnly ? pub.files.filter((f) => pub.favs.has(f.id)) : pub.files;
  }

  // Whether this download kind needs the PIN (downloads tab): guests
  // need it whenever it is on for that kind; clients only when
  // pin_for_client is on.
  function downloadPinNeeded(kind) {
    const s = pub.settings || {};
    if (!s.download_pin_enabled) return false;
    if (kind === 'zip' && !s.pin_for_zip) return false;
    if (kind === 'single' && !s.pin_for_single) return false;
    if (pub.level === 'guest') return true;
    return s.pin_for_client === true;
  }
  // Run `proceed(pin)` with the download PIN (null when none is
  // needed, the stored PIN when already entered, or the PIN the
  // visitor just typed in the modal).
  function withDownloadPin(kind, proceed, onCancel) {
    if (!downloadPinNeeded(kind)) { proceed(null); return; }
    if (pub.pin) { proceed(pub.pin); return; }
    openPinModal(kind, (pin) => { pub.pin = pin; proceed(pin); }, onCancel);
  }
  // PIN modal: a 4-digit input. The PIN is verified by the download
  // itself (download-check) — a wrong PIN shows a friendly error.
  // `onCancel` runs when the visitor dismisses the modal (cancel
  // button, backdrop, Escape) so the caller can restore its button.
  function openPinModal(kind, onOk, onCancel) {
    const modal = document.createElement('div');
    modal.className = 'gal-modal-backdrop';
    modal.innerHTML = '<div class="gal-modal" role="dialog" aria-modal="true">' +
      '<h2>' + esc(t('pub_pin_title')) + '</h2><p class="sub">' + esc(t('pub_pin_hint')) + '</p>' +
      '<form id="f-pin"><div class="gal-field"><input type="text" id="pin-input" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" dir="ltr"></div>' +
      '<p class="err" id="e-pin"></p>' +
      '<div class="gal-modal-actions"><button class="btn ghost" type="button" id="pin-cancel">' + esc(t('gal_cancel')) + '</button><button class="btn accent" type="submit">' + esc(t('pub_pin_ok')) + '</button></div></form></div>';
    document.body.appendChild(modal);
    const close = (cancelled) => { modal.remove(); if (cancelled && onCancel) onCancel(); };
    modal.addEventListener('click', (e) => { if (e.target === modal) close(true); });
    modal.querySelector('#pin-cancel').onclick = () => close(true);
    modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(true); });
    const input = modal.querySelector('#pin-input');
    if (input) input.focus();
    modal.querySelector('#f-pin').onsubmit = (e) => {
      e.preventDefault();
      const pin = String(input.value || '').trim();
      if (!/^\d{4}$/.test(pin)) { modal.querySelector('#e-pin').textContent = t('pub_pin_wrong'); return; }
      close(false);
      onOk(pin);
    };
  }
  // Verify a download (PIN + limit) without starting it.
  async function checkDownload(kind, pin) {
    const d = await api('/api/g/' + pub.code + '/download-check?token=' + encodeURIComponent(pub.token) + '&kind=' + kind + '&ref=' + encodeURIComponent(getClientRef()) + (pin ? '&pin=' + encodeURIComponent(pin) : ''));
    return d;
  }

  // ---- client-side ZIP (one file, one tap) ----
  // The server ZIP endpoint cannot stream a big gallery: the hosting
  // plan kills the function after 10 seconds, so a ZIP of dozens of
  // photos dies mid-stream. The ZIP is built here instead, in the
  // browser, from the per-photo download URLs (each fetch runs the
  // server single-photo gate, so PIN / limit / activity logging keep
  // working). Entries are stored uncompressed (level 0 — JPEGs are
  // already compressed), fetched in parallel batches of 5, and the zip
  // bytes stream through a TransformStream: only the current batch and
  // the finished blob are held, never all photos at once. The finished
  // blob is saved with ONE anchor click — a single automatic download
  // is allowed by phone browsers; only many-in-a-row get blocked.
  const ZIP_FETCH_BATCH = 5;
  const NOZIP_BATCH = 5;
  // Split an array into chunks of `size` (last chunk may be smaller).
  function chunkFiles(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }
  // ZIP entry name: two photos can share a filename, and extracting a
  // zip with duplicate names drops all but one — suffix repeats.
  function uniqueZipName(name, seen) {
    if (!seen.has(name)) { seen.add(name); return name; }
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let i = 2;
    while (seen.has(base + ' (' + i + ')' + ext)) i++;
    const out = base + ' (' + i + ')' + ext;
    seen.add(out);
    return out;
  }
  // One-file ZIP name for a gallery: the couple's names when set
  // ("Sara & Omar.zip"), else the gallery title, else shotak-<code>.zip.
  // Illegal filename characters are stripped so the name is safe on phones.
  function zipFileName(displayName, code) {
    const clean = String(displayName || '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (clean) return clean + '.zip';
    return 'shotak-' + code + '.zip';
  }
  // Lazy-load the vendored zip.js (UMD, defines the `zip` global) the
  // same way face-api.js is loaded — only when a ZIP is requested, so
  // the library is never downloaded for visitors who only browse.
  let zipJsPromise = null;
  function loadZipJs() {
    if (window.zip) return Promise.resolve(window.zip);
    if (zipJsPromise) return zipJsPromise;
    zipJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/zip.min.js';
      s.onload = () => {
        if (window.zip) {
          try { window.zip.configure({ useWebWorkers: false }); } catch {}
          resolve(window.zip);
        } else { zipJsPromise = null; reject(new Error('zip lib failed to load')); }
      };
      s.onerror = () => { zipJsPromise = null; reject(new Error('zip lib failed to load')); };
      document.head.appendChild(s);
    });
    return zipJsPromise;
  }
  // Save a Blob as one download (one programmatic click).
  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // Build ONE zip Blob from `files`: `fetchOne(file)` returns a Blob
  // for one photo. `onProgress(done, total)` fires after each entry.
  // Throws on the first failed fetch or write; the partial stream is
  // closed so nothing hangs.
  async function buildZipBlob(zipLib, files, fetchOne, onProgress) {
    const stream = new TransformStream();
    const blobPromise = new Response(stream.readable, { headers: { 'Content-Type': 'application/zip' } }).blob();
    blobPromise.catch(() => {}); // the abort path below may reject it; never unhandled
    const writer = new zipLib.ZipWriter(stream.writable);
    const seen = new Set();
    let done = 0;
    try {
      for (const batch of chunkFiles(files, ZIP_FETCH_BATCH)) {
        const blobs = await Promise.all(batch.map((f) => fetchOne(f)));
        for (let j = 0; j < batch.length; j++) {
          await writer.add(uniqueZipName(batch[j].filename, seen), new zipLib.BlobReader(blobs[j]), { level: 0 });
          done++;
          if (onProgress) onProgress(done, files.length);
        }
      }
      await writer.close();
    } catch (err) {
      try { await writer.close(); } catch {}
      try { await stream.writable.abort(); } catch {}
      throw err;
    }
    return blobPromise;
  }

  // Download the shown photos one by one as plain JPEGs — no ZIP, so it
  // works on phones that cannot open ZIP files. Phones block a long run
  // of automatic downloads, so only 5 go per tap: the button then turns
  // into "download the rest", and every tap is a fresh gesture the
  // browser allows. Uses the same per-photo download URL as the corner
  // download button (the server answers with Content-Disposition:
  // attachment). Live progress on the button itself. The queue resets
  // whenever the gallery re-renders (a filter change changes the shown
  // photos, so a stale queue would download the wrong set).
  let pubNozipQueue = [];
  let pubNozipTotal = 0;
  async function downloadShownPhotos(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    // Canonical label (not the button's current text: after a batch it
    // shows the "download the rest" text, which would go stale).
    const origLabel = t('pub_nozip', { n: pubShownFiles().length });
    let finished = false;
    try {
      if (!pubNozipQueue.length) {
        // Fresh run: PIN once, gate once, then cap by the limit.
        let files = pubShownFiles();
        if (!files.length) return;
        let pin = null;
        let cancelled = false;
        await new Promise((resolve) => {
          withDownloadPin('single', (p) => { pin = p; resolve(); }, () => { cancelled = true; resolve(); });
        });
        if (cancelled) return;
        try {
          const check = await checkDownload('single', pin);
          if (!check.ok) { toast(check.message || check.error || t('pub_dl_limit')); return; }
          if (check.remaining != null && files.length > check.remaining) {
            files = files.slice(0, check.remaining);
            if (!files.length) { toast(t('pub_dl_limit')); return; }
            toast(t('pub_dl_limit'));
          }
        } catch (err) { toast(err.message); return; }
        pubNozipQueue = files.map((f) => ({ file: f, pin }));
        pubNozipTotal = files.length;
      }
      const batch = pubNozipQueue.splice(0, NOZIP_BATCH);
      for (let i = 0; i < batch.length; i++) {
        const done = pubNozipTotal - pubNozipQueue.length - batch.length + i + 1;
        btn.textContent = t('pub_nozip_progress', { done, total: pubNozipTotal });
        const a = document.createElement('a');
        a.href = batch[i].file.url + '&ref=' + encodeURIComponent(getClientRef()) + (batch[i].pin ? '&pin=' + encodeURIComponent(batch[i].pin) : '');
        a.download = batch[i].file.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (i < batch.length - 1) await new Promise((r) => setTimeout(r, 200));
      }
      if (pubNozipQueue.length) {
        btn.textContent = t('pub_nozip_more', { n: pubNozipQueue.length });
      } else {
        btn.textContent = t('pub_nozip_done', { n: pubNozipTotal });
        pubNozipTotal = 0;
        finished = true;
      }
    } finally {
      // Re-enable right away; the label restores only when the whole
      // run is done (or aborted) — while photos remain, the button
      // keeps its "download the rest" label for the next tap.
      btn.disabled = false;
      if (finished || !pubNozipQueue.length) {
        setTimeout(() => { btn.textContent = origLabel; }, 2500);
      }
    }
  }

  // One photo download (corner button): same PIN + limit gate as the
  // ZIP, verified before the browser navigates.
  function downloadSinglePhoto(fid, filename) {
    const f = (pub.files || []).find((x) => x.id === fid);
    if (!f) return;
    withDownloadPin('single', async (pin) => {
      if (pin) {
        try {
          const check = await checkDownload('single', pin);
          if (!check.ok) { toast(check.message || check.error || t('pub_dl_limit')); return; }
        } catch (err) { toast(err.message); return; }
      }
      const a = document.createElement('a');
      a.href = f.url + '&ref=' + encodeURIComponent(getClientRef()) + (pin ? '&pin=' + encodeURIComponent(pin) : '');
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  }

  // Whole-gallery ZIP, built in the browser as ONE file: the server ZIP
  // endpoint cannot stream a big gallery (the hosting plan kills the
  // function after 10 seconds), so the shown photos are fetched here in
  // batches of 5 and stored into a single zip file, saved with one tap.
  // The PIN + limit gate runs once up front, and every photo fetch runs
  // the server single-photo gate, so limits and activity logging keep
  // working. If the zip library itself cannot load, the old server ZIP
  // link is used instead (fine for small galleries).
  function startZipDownload(btn) {
    if (btn.getAttribute('aria-disabled') === 'true') return;
    const label = btn.textContent;
    const restoreBtn = () => {
      btn.textContent = label;
      btn.removeAttribute('aria-disabled');
      btn.style.pointerEvents = '';
    };
    const serverZipUrl = '/api/g/' + pub.code + '/zip?token=' + encodeURIComponent(pub.token) + '&ref=' + encodeURIComponent(getClientRef());
    const fallbackToServerZip = (pin) => {
      toast(t('pub_zip_lib_fail'));
      const a = document.createElement('a');
      a.href = serverZipUrl + (pin ? '&pin=' + encodeURIComponent(pin) : '');
      document.body.appendChild(a);
      a.click();
      a.remove();
      restoreBtn();
    };
    withDownloadPin('zip', async (pin) => {
      const files = pubShownFiles();
      if (!files.length) return;
      try {
        const check = await checkDownload('zip', pin);
        if (!check.ok) { toast(check.message || check.error || t('pub_dl_limit')); restoreBtn(); return; }
        if (check.remaining != null && files.length > check.remaining) { toast(t('pub_dl_limit')); restoreBtn(); return; }
      } catch (err) { toast(err.message); restoreBtn(); return; }
      btn.textContent = t('pub_zip_preparing');
      btn.setAttribute('aria-disabled', 'true');
      btn.style.pointerEvents = 'none';
      let zipLib = null;
      try { zipLib = await loadZipJs(); }
      catch (err) { fallbackToServerZip(pin); return; }
      try {
        const blob = await buildZipBlob(zipLib, files, async (f) => {
          const res = await fetch(f.url + '&ref=' + encodeURIComponent(getClientRef()) + (pin ? '&pin=' + encodeURIComponent(pin) : ''));
          if (!res.ok) {
            let msg = t('pub_zip_fail');
            try { const d = await res.json(); if (d && d.error) msg = d.error; } catch {}
            throw new Error(msg);
          }
          return res.blob();
        }, (done, total) => { btn.textContent = t('pub_zip_progress', { done, total }); });
        triggerBlobDownload(blob, zipFileName(coupleNames(pub.meta || {}), pub.code));
        btn.textContent = t('pub_zip_done', { n: files.length });
      } catch (err) {
        toast(err.message || t('pub_zip_fail'));
        restoreBtn();
        return;
      }
      setTimeout(restoreBtn, 2500);
    }, () => { restoreBtn(); });
  }

  function pubFilesHtml() {
    const shown = pubShownFiles();
    const s = pub.settings || {};
    const isGuest = pub.level === 'guest';
    // Guests download only with the PIN (when the photographer set one
    // for that kind); clients download freely unless pin_for_client is on.
    const canZip = s.allow_downloads !== false && s.allow_zip !== false && (!isGuest || (s.download_pin_enabled && s.pin_for_zip));
    const canSingle = s.allow_downloads !== false && s.allow_single !== false && (!isGuest || (s.download_pin_enabled && s.pin_for_single));
    const grid = cleanGridStyleLocal(s.grid_style);
    const gridAttrs = 'data-grid-dir="' + grid.direction + '" data-grid-size="' + grid.size + '" style="--pub-gap:' + (GRID_GAPS[grid.spacing] || '8px') + ';"';
    // Empty-grid message, resolved with literal t() calls so the i18n
    // coverage check sees every key.
    const emptyText = pub.files.length === 0 ? t('pub_no_photos')
      : pub.pickOnly ? t('pub_no_picks')
      : pub.favOnly ? t('pub_no_favs')
      : (pub.faceSelected != null || pub.faceColor) ? t('pub_no_match')
      : t('pub_no_favs');
    const gridHtml = shown.length
      ? '<div class="pubgrid" ' + gridAttrs + '>' + shown.map((f) => {
          const on = pub.favs.has(f.id);
          const picked = pub.picks.has(f.id);
          const directUrl = f.url + '&direct=1';
          return '<div class="file"><div class="ph">' +
            '<img loading="lazy" src="' + esc(f.url) + '&thumb=1" alt="' + esc(f.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(directUrl) + '">' +
            (canSingle ? '<a class="corner-btn tr" href="' + esc(f.url) + '" download="' + esc(f.filename) + '" data-dl="' + f.id + '" aria-label="' + esc(t('aria_dl_photo')) + '">' + ICO_DOWN + '</a>' : '') +
            '<button class="corner-btn tl pick-btn' + (picked ? ' on' : '') + '" data-pick="' + f.id + '" type="button" aria-label="' + esc(t('aria_pick_album')) + '">✓</button>' +
            '<button class="corner-btn bl fav-btn' + (on ? ' on' : '') + '" data-fav="' + f.id + '" type="button" aria-label="' + esc(t('aria_fav')) + '">' + (on ? '❤️' : '🤍') + '</button>' +
            '</div></div>';
        }).join('') + '</div>'
      : '<div class="empty">' + esc(emptyText) + '</div>';
    const zipbar = (canZip || canSingle)
      ? '<div class="zipbar">' +
        (canZip && pub.files.length ? '<a class="btn accent" id="zip-dl" href="/api/g/' + esc(pub.code) + '/zip?token=' + encodeURIComponent(pub.token) + '">' + esc(t('pub_zip', { n: pub.files.length })) + '</a>' : '') +
        (canSingle ? '<button class="btn ghost" id="nozip-dl" type="button"' + (shown.length ? '' : ' disabled') + '>' + esc(t('pub_nozip', { n: shown.length })) + '</button>' : '') +
        '<button class="btn ghost" id="share-btn" type="button">' + esc(t('pub_share')) + '</button></div>'
      : '<div class="zipbar"><span class="hint">' + esc(isGuest ? t('pub_guest_note') : t('pub_dl_disabled')) + '</span>' +
        '<button class="btn ghost" id="share-btn" type="button">' + esc(t('pub_share')) + '</button></div>';
    return zipbar +
      '<div class="favbar"><button class="btn ghost sm fav-chip' + (pub.favOnly ? ' active' : '') + '" id="fav-filter" type="button">' + esc(t('pub_favs', { n: pub.favs.size })) + '</button>' +
      '<button class="btn ghost sm fav-chip' + (pub.pickOnly ? ' active' : '') + '" id="pick-filter" type="button">' + esc(t('pub_album_filter', { n: pub.picks.size })) + '</button>' +
      '<span class="album-counter">' + esc(t('pub_album_counter', { n: pub.picks.size, limit: pub.albumLimit == null ? '∞' : pub.albumLimit })) + '</span></div>' +
      '<div class="facebar" id="face-bar">' + faceBarHtml() + '</div>' +
      gridHtml;
  }

  function renderPubFiles() {
    const wrap = document.getElementById('pub-files');
    if (!wrap || !pub) return;
    // A re-render changes the shown photos (filter/fav/pick/face), so
    // a half-finished no-ZIP queue would download the wrong set.
    pubNozipQueue = [];
    pubNozipTotal = 0;
    wrap.innerHTML = pubFilesHtml();
    document.getElementById('fav-filter').onclick = () => { pub.favOnly = !pub.favOnly; pub.pickOnly = false; pub.faceSelected = null; pub.faceColor = null; renderPubFiles(); };
    const zipDl = document.getElementById('zip-dl');
    if (zipDl) zipDl.onclick = (e) => { e.preventDefault(); startZipDownload(zipDl); };
    const nozipDl = document.getElementById('nozip-dl');
    if (nozipDl) nozipDl.onclick = () => { downloadShownPhotos(nozipDl); };
    const shareBtn = document.getElementById('share-btn');
    if (shareBtn) shareBtn.onclick = async () => {
      const link = location.origin + '/g/' + pub.code;
      try { await api('/api/g/' + pub.code + '/share?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ client_ref: getClientRef() }) }); } catch { /* sharing is logged best-effort */ }
      copyText(link, t('pub_shared'));
    };
    wrap.querySelectorAll('a[data-dl]').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        downloadSinglePhoto(Number(a.getAttribute('data-dl')), a.getAttribute('download') || '');
      };
    });
    document.getElementById('pick-filter').onclick = () => { pub.pickOnly = !pub.pickOnly; pub.favOnly = false; pub.faceSelected = null; pub.faceColor = null; renderPubFiles(); };
    const faceStart = document.getElementById('face-start');
    if (faceStart) faceStart.onclick = () => { startFaceAnalysis(); };
    const faceCancel = document.getElementById('face-cancel');
    if (faceCancel) faceCancel.onclick = () => { pub.faceCancel = true; pub.faceStatus = 'idle'; renderPubFiles(); };
    const faceAll = document.getElementById('face-all');
    if (faceAll) faceAll.onclick = () => { pub.faceSelected = null; pub.faceColor = null; renderPubFiles(); };
    wrap.querySelectorAll('[data-face]').forEach((b) => {
      b.onclick = () => {
        const id = b.getAttribute('data-face');
        const g = (pub.faceGroups || []).find((x) => String(x.id) === id);
        if (!g) return;
        pub.faceSelected = pub.faceSelected && String(pub.faceSelected.id) === id ? null : g;
        pub.faceColor = null;
        pub.favOnly = false; pub.pickOnly = false;
        renderPubFiles();
      };
    });
    wrap.querySelectorAll('[data-color]').forEach((b) => {
      b.onclick = () => {
        const c = b.getAttribute('data-color');
        pub.faceColor = pub.faceColor === c ? null : c;
        pub.faceSelected = null;
        pub.favOnly = false; pub.pickOnly = false;
        renderPubFiles();
      };
    });
    const selfieBtn = document.getElementById('face-selfie');
    if (selfieBtn) selfieBtn.onclick = () => {
      const input = document.getElementById('pub-selfie-input');
      if (input) input.click();
    };
    const selfieInput = document.getElementById('pub-selfie-input');
    if (selfieInput) selfieInput.onchange = async () => {
      const file = (selfieInput.files || [])[0];
      if (!file) return;
      selfieBtn.disabled = true;
      try {
        const descriptor = await descriptorFromFile(file);
        if (!descriptor) { toast(t('pub_face_no_face')); return; }
        const d = await api('/api/g/' + pub.code + '/face-search?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ descriptor }) });
        const ids = (d.fileIds || []).map(Number);
        if (!ids.length) { toast(t('pub_face_no_match')); return; }
        pub.faceSelected = { id: 'selfie', fileIds: ids };
        pub.faceColor = null;
        pub.favOnly = false; pub.pickOnly = false;
        renderPubFiles();
      } catch (err) { toast(err.message); }
      finally { selfieBtn.disabled = false; selfieInput.value = ''; }
    };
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
      '<div class="stars-pick" id="testi-stars">' +
        [1, 2, 3, 4, 5].map((n) => '<button type="button" data-star="' + n + '" aria-label="' + esc(t('testi_star', { n: n })) + '" class="' + (n <= pub.testiRating ? 'on' : '') + '">★</button>').join('') + '</div>' +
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
      if (!text) { errEl.textContent = t('testi_need_text'); return; }
      errEl.textContent = '';
      try {
        const d = await api('/api/g/' + pub.code + '/testimonials?token=' + encodeURIComponent(pub.token), { method: 'POST', body: JSON.stringify({ name: document.getElementById('testi-name').value.trim(), rating: pub.testiRating || null, text, client_ref: getClientRef() }) });
        pub.myTesti = d.testimonial; pub.testiEdit = false;
        renderTestiBox();
        loadReviews();
        toast(t('toast_testi_thanks'));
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
        '<div class="review-head"><span class="review-name">' + esc(x.client_name || t('anon_client')) + '</span>' +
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
    // The app shell (sidebar) lives on signed-in
    // photographer pages only; every public page leaves it and shows
    // the global site nav again. The demo gallery stays public even
    // when signed in — it is a client preview.
    const hash = location.hash || '#/';
    const parts = hash.replace(/^#\/?/, '').split('/');
    renderNav();
    document.body.classList.remove('landing');
    // Real-path gallery links (/g/<code>) open the public gallery too:
    // the server normally answers them with share-preview HTML, but if
    // index.html is ever served at that path directly, the gallery still
    // opens instead of the landing page. Only when no hash route is set —
    // once the user navigates inside the app, the hash always wins.
    const pathGal = location.pathname.match(/^\/g\/([^/]+)$/);
    if (pathGal && parts[0] === '') {
      exitShell();
      await renderPublicGallery(decodeURIComponent(pathGal[1]));
      return;
    }
    if (parts[0] === 'g' && parts[1]) {
      exitShell();
      await renderPublicGallery(parts[1]);
      return;
    }
    if (parts[0] === 'examples') {
      if (parts[1]) { exitShell(); renderExampleDemo(parts[1]); }
      else if (me) { ensureShell('examples'); renderExamples(); }
      else { exitShell(); renderExamples(); }
      return;
    }
    if (parts[0] === 'contact') {
      exitShell();
      renderContact();
      return;
    }
    if (parts[0] === 'signup' || parts[0] === 'signin') {
      // Signed in already: the auth form is not for you — go to the
      // dashboard instead of rendering the signup/sign-in card.
      if (me) { location.hash = '#/dashboard'; return; }
      exitShell();
      renderLanding(parts[0]);
      return;
    }
    if (!me) {
      exitShell();
      renderLanding();
      return;
    }
    if (parts[0] === 'dashboard' || parts[0] === '') {
      ensureShell('dashboard');
      await renderDashboard();
    } else if (parts[0] === 'galleries') {
      ensureShell('galleries');
      await renderGalleries();
    } else if (parts[0] === 'gallery' && parts[1]) {
      ensureShell('galleries', 'rail');
      await renderGalleryDetail(parts[1]);
    } else if (parts[0] === 'settings') {
      ensureShell('settings');
      renderSettings();
    } else if (parts[0] === 'admin') {
      ensureShell('admin');
      await renderAdmin();
    } else {
      ensureShell('dashboard');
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
        'not-configured': t('oauth_not_configured'),
        'no-email': t('oauth_no_email'),
        'bad-state': t('oauth_bad_state'),
        'bad-origin': t('oauth_bad_origin'),
        'failed': t('oauth_failed'),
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
