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
      signin_title: 'تسجيل الدخول', signin_sub: 'عندك حساب؟ ادخل على معارضك.',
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
      pub_favs: 'المفضلة ❤ ({n})', pub_no_favs: 'مفيش صور مفضلة لسه — دوس على القلب 🤍 على أي صورة تعجبك.',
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
      pub_reviews_title: 'آراء العملاء', pub_reviews_empty: 'لسه مفيش آراء — كون أول واحد يكتب رأيه.',
      pub_reviews_count: '{n} رأي', pub_reviews_none: 'لسه مفيش تقييم',
      pub_social_title: 'تابع المصور', pub_follow: 'تابع {name}',
      pub_join_title: 'انضم إلى أفضل المصورين الذين يبنون معارض مذهلة',
      pub_join_sub: 'ابدأ مجانًا وإلى الأبد — رقّ فقط عندما تحتاج المزيد',
      pub_join_btn: 'ابدأ الآن',
      pub_hero_sub: '{n} صورة · متاح لحد {date}',
      pub_cover_label: 'معرض الزفاف', pub_cover_cta: 'ادخل الباسوورد',
      ex_title: 'أمثلة', ex_sub: 'شوف شكل معرض Shotak عند العميل — غلاف، شبكة صور، مفضلة، وآراء.',
      ex_wedding: 'فرح', ex_wedding_d: 'معرض فرح كامل: غلاف بصورة العرسان، شبكة صور متعرجة، والضيوف يعلّموا على صورهم المفضلة بالقلب.',
      ex_portrait: 'بورتريه', ex_portrait_d: 'جلسة بورتريه: صور بجودتها الكاملة، تحميل فردي أو ZIP، ورأي العميل بيظهر تحت المعرض.',
      ex_event: 'مناسبة', ex_event_d: 'حفلة أو مناسبة: مئات الصور في معرض واحد، والعميل يلاقي صوره بسرعة من غير ما يدوّر.',
      ct_title: 'تواصل معانا', ct_sub: 'عندك سؤال أو اقتراح؟ ابعتلنا رسالة وهنرد عليك.',
      ct_name: 'الاسم', ct_email: 'الإيميل', ct_msg: 'رسالتك', ct_send: 'إرسال الرسالة',
      ct_sent: 'وصلت رسالتك! شكراً — هنرد عليك قريب.',
      ft_tag: 'Shotak — تسليم الصور للمصورين',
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
      dash_upgrade: 'ترقية',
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
      signin_title: 'Sign in', signin_sub: 'Already have an account? Go to your galleries.',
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
      pub_favs: 'Favorites ❤ ({n})', pub_no_favs: 'No favorites yet — tap the 🤍 on any photo you like.',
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
      pub_reviews_title: 'Client reviews', pub_reviews_empty: 'No reviews yet — be the first to write one.',
      pub_reviews_count: '{n} reviews', pub_reviews_none: 'No rating yet',
      pub_social_title: 'Follow the photographer', pub_follow: 'Follow {name}',
      pub_join_title: 'Join the best photographers building stunning galleries',
      pub_join_sub: 'Start free, forever — upgrade only when you need more.',
      pub_join_btn: 'Start now',
      pub_hero_sub: '{n} photos · available until {date}',
      pub_cover_label: 'Wedding Gallery', pub_cover_cta: 'Enter password',
      ex_title: 'Examples', ex_sub: 'See what a Shotak gallery looks like for the client — cover, photo grid, favorites and reviews.',
      ex_wedding: 'Wedding', ex_wedding_d: 'A full wedding gallery: a cover with the couple, a masonry photo grid, and guests hearting their favorite photos.',
      ex_portrait: 'Portrait', ex_portrait_d: 'A portrait session: full-quality photos, single or ZIP download, and the client review right under the gallery.',
      ex_event: 'Event', ex_event_d: 'A party or event: hundreds of photos in one gallery, and clients find their photos fast.',
      ct_title: 'Contact us', ct_sub: 'Have a question or a suggestion? Send us a message and we will get back to you.',
      ct_name: 'Name', ct_email: 'Email', ct_msg: 'Your message', ct_send: 'Send message',
      ct_sent: 'Message received! Thank you — we will reply soon.',
      ft_tag: 'Shotak — photo delivery for photographers',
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
      dash_upgrade: 'Upgrade',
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

  // ---- landing ----
  function renderLanding(authMode) {
    view.innerHTML =
      '<section class="hero">' +
        '<h1>' + t('hero_title') + '</h1>' +
        '<p>' + esc(t('hero_sub')) + '</p>' +
        '<div class="hero-cards">' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2e2418"/><stop offset="1" stop-color="#8a6a3e"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk1)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_wedding')) + '</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2e2823"/><stop offset="1" stop-color="#b08d57"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk2)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_portrait')) + '</span></div>' +
          '<div class="mini-card"><svg viewBox="0 0 150 120"><defs><linearGradient id="sk3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#262019"/><stop offset="1" stop-color="#c9a86f"/></linearGradient></defs><rect width="150" height="120" fill="url(#sk3)"/><circle cx="118" cy="26" r="12" fill="#c9a86f"/><polygon points="0,120 45,55 90,120" fill="#171310"/><polygon points="60,120 105,70 150,120" fill="#2e2823"/></svg><span>' + esc(t('ex_event')) + '</span></div>' +
        '</div>' +
        '<button class="btn hero-cta" type="button" id="hero-cta">' + esc(t('hero_cta')) + '</button>' +
      '</section>' +
      '<div class="stats-bar" id="stats-bar" hidden></div>' +
      '<section class="showcase reveal" id="showcase">' +
        '<h2>' + esc(t('show_title')) + '</h2>' +
        '<div class="laptop">' +
          '<img class="laptop-photo" src="/api/laptop.png" alt="" width="1000" height="661">' +
          '<div class="laptop-view"><div class="laptop-strip" id="laptop-strip">' +
            '<div class="laptop-strip-head"><span class="ls-names">Sara &amp; Omar</span><span class="ls-count">12 ' + esc(t('pub_photos')) + '</span></div>' +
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
      '<section class="why deck-slide"><h2>' + esc(t('why_title')) + '</h2><p class="sec-sub">' + esc(t('why_sub')) + '</p>' +
        '<div class="why-timeline">' +
          '<div class="why-step"><span class="why-year">1995</span><h3>' + esc(t('why_t1_t')) + '</h3><p>' + esc(t('why_t1_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2000</span><h3>' + esc(t('why_t2_t')) + '</h3><p>' + esc(t('why_t2_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2007</span><h3>' + esc(t('why_t3_t')) + '</h3><p>' + esc(t('why_t3_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2009</span><h3>' + esc(t('why_t4_t')) + '</h3><p>' + esc(t('why_t4_d')) + '</p></div>' +
          '<div class="why-step"><span class="why-year">2011</span><h3>' + esc(t('why_t5_t')) + '</h3><p>' + esc(t('why_t5_d')) + '</p></div>' +
          '<div class="why-step now"><span class="why-year">' + esc(t('why_today')) + '</span><h3>' + esc(t('why_t6_t')) + '</h3><p>' + esc(t('why_t6_d')) + '</p></div>' +
        '</div>' +
      '</section>' +
      '<section class="testi deck-slide" id="testi-sec" hidden></section>' +
      '<section class="faq deck-slide"><h2>' + esc(t('faq_title')) + '</h2>' +
        '<details><summary>' + esc(t('faq_free_q')) + '</summary><p>' + esc(t('faq_free_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_long_q')) + '</summary><p>' + esc(t('faq_long_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_qual_q')) + '</summary><p>' + esc(t('faq_qual_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_pass_q')) + '</summary><p>' + esc(t('faq_pass_a')) + '</p></details>' +
        '<details><summary>' + esc(t('faq_up_q')) + '</summary><p>' + esc(t('faq_up_a')) + '</p></details>' +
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
          '<div class="auth-tabs" role="tablist">' +
            '<button type="button" class="auth-tab on" id="tab-signup" role="tab" aria-selected="true">' + esc(t('signup_title')) + '</button>' +
            '<button type="button" class="auth-tab" id="tab-signin" role="tab" aria-selected="false">' + esc(t('signin_title')) + '</button>' +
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
    document.getElementById('tab-signup').onclick = () => setAuthTab('signup');
    document.getElementById('tab-signin').onclick = () => setAuthTab('signin');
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
      setTimeout(startAuto, 3000);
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
    { slug: 'elle-matt', bride: 'Elle', groom: 'Matt', kind: 'Wedding', font: 'Cormorant Garamond', sections: ['Ceremony', 'Photoshoot'],
      cover: 'photo-1519741497674-611481863552',
      photos: ['photo-1511285560929-80b456fea0bc', 'photo-1606216794074-735e91aa2c92', 'photo-1583939003579-730e3918a45a', 'photo-1591604466107-ec97de577aff', 'photo-1520854221256-17451cc331bf', 'photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954'],
      reviews: [{ name: 'Emma', rating: 5, text: 'The photos are beyond beautiful — we relive our day every time we open the gallery.' }, { name: 'James', rating: 5, text: 'So easy to download and share with the whole family.' }] },
    { slug: 'sara-omar', bride: 'Sara', groom: 'Omar', kind: 'Wedding', font: 'Great Vibes', sections: ['Ceremony', 'Photoshoot'],
      cover: 'photo-1520854221256-17451cc331bf',
      photos: ['photo-1522673607200-164d1b6ce486', 'photo-1532712938310-34cb3982ef74', 'photo-1465495976277-4387d4b0b4c6', 'photo-1523438885200-e635ba2c371e', 'photo-1494774157365-9e04c6720e47', 'photo-1606800052052-a08af7148866', 'photo-1595407753234-0882f1e77954', 'photo-1522098543979-ffc7f79a56c4', 'photo-1516589178581-6cd7833ae3b2', 'photo-1529634806980-85c3dd6d34ac', 'photo-1537633552985-df8429e8048b', 'photo-1544005313-94ddf0286df2'],
      reviews: [{ name: 'Laila', rating: 5, textKey: 'ex_rev_sara_1' }, { name: 'Karim', rating: 4, textKey: 'ex_rev_sara_2' }] },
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
    contentEl().innerHTML =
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
            '<p class="pub-hero-sub">' + esc(d.kind) + ' · 12 ' + esc(t('pub_photos')) + '</p>' +
          '</div></div>' +
          '<button class="pub-hero-scroll" type="button" aria-label="' + esc(t('scroll_photos')) + '">⌄</button>' +
        '</section>' +
        '<div class="pubgrid">' + tiles + '</div>' +
        '<div class="reviews section-card"><h2>' + esc(t('pub_reviews_title')) + '</h2>' +
          '<div class="reviews-avg"><span class="review-stars big">' + avgStars + '</span><span>' + avg + ' · ' + esc(t('pub_reviews_count', { n: d.reviews.length })) + '</span></div>' +
          '<div class="reviews-list">' + d.reviews.map((r) => '<div class="review-card"><div class="review-head"><span class="review-name">' + esc(r.name) + '</span><span class="review-stars">' + '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) + '</span></div><p class="review-text">' + esc(r.textKey ? t(r.textKey) : r.text) + '</p></div>').join('') + '</div></div>' +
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
  let gdData = null;
  let gdFilter = 'all';
  let gdCompact = false;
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
  };

  // The sidebar is the main nav on most photographer pages — but on
  // the gallery detail page (Pixells) it becomes the gallery's
  // settings rail instead: cover preview, analytics/design/settings
  // tabs, and the user chip at the bottom. Same element, same
  // position, same mobile drawer — only the content swaps. The rail
  // panels are filled by renderRail() once the gallery loads.
  function shellHtml(mode) {
    const who = me.name || me.email || '';
    const mobilebar = '<div class="dash-mobilebar"><button class="dash-side-toggle" id="dash-side-toggle" type="button" aria-label="' + esc(t('nav_menu')) + '">☰</button><a class="dash-brand" href="#/dashboard"><img class="brand-mark" src="/api/site-logo.png" alt="Shotak"><span class="brand-name">Shotak</span></a></div>';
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
        renderRail();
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
      return '<article class="gal-card" data-title="' + esc(g.title.toLowerCase()) + '" data-status="' + status + '" data-event="' + esc(g.event_date || '') + '" data-id="' + g.id + '">' +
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
        ((msgs.messages || []).length ? msgs.messages.map((m) =>
          '<div class="msg-card"><div class="msg-head"><strong>' + esc(m.name) + '</strong> <span class="hint">' + esc(m.email) + ' · ' + esc(fmtDate(m.created_at)) + '</span></div><p>' + esc(m.message) + '</p></div>'
        ).join('') + pager(msgs.page, msgs.pages, msgs.total, 'messages') : '<p class="hint">' + esc(t('adm_msgs_empty')) + '</p>') +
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
  }

  // ---- gallery detail ----
  // ---- gallery detail rail (Pixells settings rail) ----
  // The sidebar becomes this rail on #/gallery/:id: cover preview on
  // top, analytics / design / settings tabs, user chip at the bottom.
  // Only real Shotak features appear — no store, no AI search (those
  // do not exist in Shotak). The panels render from gdData, set by
  // renderGalleryDetail; switching tabs re-renders in place.
  function renderRail() {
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
    }
    if (!d || !d.g) { panel.innerHTML = ''; return; }
    if (railTab === 'design') panel.innerHTML = railDesignHtml(d);
    else if (railTab === 'analytics') panel.innerHTML = railAnalyticsHtml(d);
    else panel.innerHTML = railSettingsHtml(d);
    bindRailPanel(d);
  }

  function railSettingsHtml(d) {
    const g = d.g;
    const published = g.published !== false;
    const expired = Date.now() > new Date(g.expires_at).getTime();
    return '<h3 class="gd-rail-h">' + esc(t('gd_rail_settings')) + '</h3>' +
      '<div class="gd-rail-block"><div class="gd-rail-row"><span class="gd-rail-ic">' + IC.share + '</span><span>' + esc(t('gd_rail_sharing')) + '</span></div>' +
      '<button class="btn sm gd-rail-btn" id="gd-rail-copy-link" type="button">' + esc(t('copy_client_link')) + '</button>' +
      '<label class="gd-switch-row"><span>' + esc(t(published ? 'gd_status_published' : 'gd_status_unpublished')) + '</span>' +
      '<button class="gd-switch' + (published ? ' on' : '') + '" id="gd-rail-pub" type="button" role="switch" aria-checked="' + (published ? 'true' : 'false') + '" aria-label="' + esc(t('gd_status_published')) + '"><span></span></button></label>' +
      (published ? '' : '<p class="hint">' + esc(t('gd_status_hint_unpub')) + '</p>') +
      '<p class="gd-rail-line">' + esc(t('dash_expires', { date: fmtDate(g.expires_at) })) + (expired ? ' · <span class="badge expired">' + esc(t('badge_expired')) + '</span>' : '') + '</p>' +
      '<label>' + esc(t('pub_album_limit_label')) + '<input type="number" id="gd-rail-limit" min="1" max="500" value="' + (g.album_pick_limit == null ? '' : esc(g.album_pick_limit)) + '" placeholder="' + esc(t('pub_album_no_limit')) + '"></label>' +
      '<p class="hint">' + esc(t('pub_album_limit_hint')) + '</p>' +
      '<label>' + esc(t('gd_rail_password')) + '<input type="text" id="gd-rail-password" minlength="4" maxlength="32" placeholder="' + esc(t('ph_password_min4')) + '" autocomplete="off"></label>' +
      '<div class="gd-rail-actions"><button class="btn sm" id="gd-rail-save-privacy" type="button">' + esc(t('save_details')) + '</button></div>' +
      '<p class="err" id="e-rail-privacy"></p></div>' +
      '<div class="gd-rail-block"><div class="gd-rail-row"><span class="gd-rail-ic">' + IC.download + '</span><span>' + esc(t('gd_rail_downloads')) + '</span></div>' +
      '<button class="btn sm gd-rail-btn" id="gd-rail-zip" type="button"' + (g.files.length ? '' : ' disabled') + '>' + esc(t('gd_rail_dl_zip')) + '</button>' +
      '<button class="btn ghost sm gd-rail-btn" id="gd-rail-nozip" type="button"' + (g.files.length ? '' : ' disabled') + '>' + esc(t('gd_rail_dl_nozip')) + '</button>' +
      '<p class="hint" id="gd-rail-dl-status"></p></div>' +
      '<div class="gd-rail-block"><button class="btn danger sm gd-rail-btn" id="gd-rail-delete" type="button">' + esc(t('gd_rail_delete')) + '</button></div>';
  }

  function railDesignHtml(d) {
    const g = d.g;
    return '<h3 class="gd-rail-h">' + esc(t('gd_rail_design')) + '</h3>' +
      '<div class="gd-rail-block"><h4>' + esc(t('cover_title')) + '</h4><p class="sub">' + esc(t('cover_sub')) + '</p>' + coverSectionHtml(g) + '</div>' +
      '<div class="gd-rail-block"><h4>' + esc(t('font_title')) + '</h4><p class="sub">' + esc(t('font_sub')) + '</p>' +
        '<div class="font-pick">' + COVER_FONTS.map((f) => '<button class="font-opt' + (f === (g.cover_font || DEFAULT_COVER_FONT) ? ' on' : '') + '" data-font="' + esc(f) + '" type="button" style="font-family:\'' + esc(f) + '\', \'Playfair Display\', \'Amiri\', serif">' + esc(f) + '</button>').join('') + '</div></div>' +
      '<div class="gd-rail-block"><h4>' + esc(t('gd_details')) + '</h4><p class="sub">' + esc(t('gd_details_sub')) + '</p>' +
        '<form id="f-edit-gallery">' +
          '<label>' + esc(t('f_title')) + '<input type="text" name="title" required maxlength="100" value="' + esc(g.title) + '"></label>' +
          '<label>' + esc(t('gal_modal_date')) + '<input type="date" name="event_date" value="' + esc(g.event_date || '') + '"></label>' +
          '<label>' + esc(t('f_groom')) + '<input type="text" name="groom_name" maxlength="100" value="' + esc(g.groom_name || '') + '" placeholder="' + esc(t('ph_optional')) + '"></label>' +
          '<label>' + esc(t('f_bride')) + '<input type="text" name="bride_name" maxlength="100" value="' + esc(g.bride_name || '') + '" placeholder="' + esc(t('ph_optional')) + '"></label>' +
          '<button class="btn sm" type="submit">' + esc(t('save_details')) + '</button>' +
          '<p class="err" id="e-edit-gallery"></p>' +
        '</form></div>';
  }

  function railAnalyticsHtml(d) {
    const g = d.g;
    const s = d.stats || {};
    const favTotal = (d.favSum.byFile || []).reduce((n, x) => n + (x.count || 0), 0);
    const pickTotal = (d.albumSum.byClient || []).reduce((n, c) => n + (c.file_ids || []).length, 0);
    const row = (label, value) => '<div class="gd-stat-row"><span>' + esc(label) + '</span><b>' + esc(String(value)) + '</b></div>';
    return '<h3 class="gd-rail-h">' + esc(t('gd_rail_analytics')) + '</h3>' +
      row(t('gd_rail_stats_photos'), g.files.length) +
      row(t('gd_rail_stats_opens'), s.opens ?? '—') +
      row(t('gd_rail_stats_opens_month'), s.opensMonth ?? '—') +
      row(t('gd_rail_stats_downloads'), s.downloads ?? '—') +
      row(t('gd_rail_stats_zips'), s.zips ?? '—') +
      row(t('gd_rail_stats_favs'), favTotal) +
      row(t('gd_rail_stats_picks'), pickTotal);
  }

  // Bind the controls of whichever rail panel is showing.
  function bindRailPanel(d) {
    const g = d.g;
    if (railTab === 'settings') {
      const copyBtn = document.getElementById('gd-rail-copy-link');
      if (copyBtn) copyBtn.onclick = () => copyText(g.link, t('toast_link_copied'));
      const pubBtn = document.getElementById('gd-rail-pub');
      if (pubBtn) pubBtn.onclick = async () => {
        const pub = !(g.published !== false);
        try {
          await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify({ published: pub }) });
          if (pub) toast(t('gd_published_toast')); else toast(t('gd_unpublished_toast'));
          renderGalleryDetail(g.id);
        } catch (err) { toast(err.message); }
      };
      const saveBtn = document.getElementById('gd-rail-save-privacy');
      if (saveBtn) saveBtn.onclick = async () => {
        const errEl = document.getElementById('e-rail-privacy');
        if (errEl) errEl.textContent = '';
        const limitRaw = String((document.getElementById('gd-rail-limit') || {}).value ?? '').trim();
        const limitVal = limitRaw === '' ? null : Number(limitRaw);
        if (limitRaw !== '' && (!Number.isInteger(limitVal) || limitVal < 1 || limitVal > 500)) {
          if (errEl) errEl.textContent = t('pub_album_limit_bad');
          return;
        }
        const pwRaw = String((document.getElementById('gd-rail-password') || {}).value ?? '').trim();
        if (pwRaw !== '' && (pwRaw.length < 4 || pwRaw.length > 32)) {
          if (errEl) errEl.textContent = t('gd_password_bad');
          return;
        }
        const patch = { album_pick_limit: limitVal };
        if (pwRaw !== '') patch.password = pwRaw;
        try {
          await api('/api/galleries/' + g.id, { method: 'PATCH', body: JSON.stringify(patch) });
          if (pwRaw !== '') toast(t('gd_password_changed')); else toast(t('toast_details_saved'));
          renderGalleryDetail(g.id);
        } catch (err) { if (errEl) errEl.textContent = err.message; }
      };
      const zipBtn = document.getElementById('gd-rail-zip');
      if (zipBtn) zipBtn.onclick = () => {
        const a = document.createElement('a');
        a.href = '/api/galleries/' + g.id + '/zip?token=' + encodeURIComponent(getToken() || '');
        document.body.appendChild(a);
        a.click();
        a.remove();
      };
      const nozipBtn = document.getElementById('gd-rail-nozip');
      if (nozipBtn) nozipBtn.onclick = async () => {
        const files = g.files;
        if (!files.length || nozipBtn.disabled) return;
        nozipBtn.disabled = true;
        const label = nozipBtn.textContent;
        const status = document.getElementById('gd-rail-dl-status');
        try {
          for (let i = 0; i < files.length; i++) {
            if (status) status.textContent = t('pub_nozip_progress', { done: i + 1, total: files.length });
            const a = document.createElement('a');
            a.href = ownerFileUrl(g.id, files[i].id, false);
            a.download = files[i].filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
          }
          if (status) status.textContent = t('pub_nozip_done', { n: files.length });
        } finally {
          setTimeout(() => { nozipBtn.disabled = false; nozipBtn.textContent = label; }, 2500);
        }
      };
      const delBtn = document.getElementById('gd-rail-delete');
      if (delBtn) delBtn.onclick = async () => {
        if (!confirm(t('confirm_del_gallery'))) return;
        try {
          const del = await api('/api/galleries/' + g.id, { method: 'DELETE' });
          if (del && del.cloudDeleted === false) toast(t('toast_cloud_fail_gallery'));
          else toast(t('toast_gallery_deleted'));
          location.hash = '#/galleries';
        } catch (err) { toast(err.message); }
      };
      return;
    }
    if (railTab === 'design') {
      bindCoverUpload(g.id);
      document.querySelectorAll('[data-font]').forEach((b) => {
        b.onclick = async () => {
          try {
            await api('/api/galleries/' + g.id + '/cover', { method: 'PATCH', body: JSON.stringify({ cover_font: b.getAttribute('data-font') }) });
            document.querySelectorAll('[data-font]').forEach((x) => x.classList.toggle('on', x === b));
            toast(t('toast_font_changed'));
          } catch (err) { toast(err.message); }
        };
      });
      const editForm = document.getElementById('f-edit-gallery');
      if (editForm) editForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errEl = document.getElementById('e-edit-gallery');
        errEl.textContent = '';
        // Event date: empty clears it; otherwise it must be YYYY-MM-DD.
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
    // Analytics tab: static numbers, nothing to bind.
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
    if (gdSectionGalId !== g.id) { gdSectionGalId = g.id; gdSection = null; }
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
    contentEl().innerHTML =
      '<div class="gd-topbar">' +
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
      '<div id="files-wrap">' + filesHtml(g, favCounts, g.cover_file_id, pickedSet) + '</div>' +
      '<div id="fav-section">' + favoritesSectionHtml(favSum, g) + '</div>' +
      '<div id="album-section">' + albumPicksSectionHtml(albumSum, g) + '</div>' +
      '<div id="testi-section">' + testimonialsSectionHtml(testis) + '</div>' +
      // Section modal (create / rename): one small modal, same pattern
      // as the new-gallery modal.
      '<div class="gal-modal-backdrop" id="gd-sec-modal" hidden><div class="gal-modal" role="dialog" aria-modal="true" aria-labelledby="gd-sec-modal-title">' +
        '<h2 id="gd-sec-modal-title">' + esc(t('gd_section_create')) + '</h2>' +
        '<form id="f-sec">' +
          '<div class="gal-field"><label for="gd-sec-name">' + esc(t('gd_section_name')) + '</label><input type="text" id="gd-sec-name" required maxlength="100" placeholder="' + esc(t('gd_section_name_ph')) + '"></div>' +
          '<p class="err" id="e-sec"></p>' +
          '<div class="gal-modal-actions"><button class="btn ghost" type="button" id="gd-sec-cancel">' + esc(t('gal_cancel')) + '</button><button class="btn accent" type="submit" id="gd-sec-submit">' + esc(t('gd_section_create')) + '</button></div>' +
        '</form></div></div>';
    renderRail();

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
        const closeMenu = (ev) => {
          if (!statusMenu.contains(ev.target) && ev.target !== statusBtn && !statusBtn.contains(ev.target)) {
            statusMenu.hidden = true;
            document.removeEventListener('click', closeMenu);
          }
        };
        document.addEventListener('click', closeMenu);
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
    const secModal = document.getElementById('gd-sec-modal');
    function openSectionModal(section) {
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
    function closeSectionModal() { if (secModal) secModal.hidden = true; }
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
    // The details form, cover upload and font picker live in the
    // rail's Design tab now — bound by bindRailPanel via renderRail.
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
          '<button class="btn ghost sm" data-copy-t="' + rv.id + '" type="button"">' + esc(t('testi_copy')) + '</button>' +
          '<button class="btn sm" data-dl-t="' + rv.id + '" type="button"">' + esc(t('testi_dl')) + '</button>' +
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
        '<p class="err" id="e-name"></p><button class="btn" type="submit"">' + esc(t('set_save_name')) + '</button></form></div>' +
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
        '<p class="err" id="e-social"></p><button class="btn" type="submit"">' + esc(t('set_save_social')) + '</button></form></div>';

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
      view.innerHTML = '<div class="pub"><h1>' + esc(t('pub_not_found')) + '</h1><p class="by">' + esc(err.message) + '</p><p><a href="#/">' + esc(t('pub_home_link')) + '</a></p></div>';
      return;
    }
    const coupleTitle = coupleNames(meta);
    const heroSub = t('pub_hero_sub', { n: meta.fileCount, date: fmtDate(meta.expires_at) });
    const titleLatin = isLatinTitle(coupleTitle);
    const eyebrowLatin = isLatinTitle(meta.photographer_name || t('brand'));
    const coverLabel = t('pub_cover_label');
    const titleHtml = heroTitleLines(coupleTitle).map((line) =>
      '<span class="pub-hero-name' + (line === '&' ? ' pub-hero-amp' : '') + '">' + esc(line) + '</span>').join('');
    view.innerHTML =
      '<div class="pub">' +
        '<section class="pub-hero pub-hero-bignames">' +
          '<div class="pub-hero-bg" id="pub-hero-photo">' +
            (meta.cover_url ? '<img src="' + esc(meta.cover_url) + '" alt="" onerror="this.remove()">' : '') +
          '</div>' +
          '<div class="pub-hero-content">' +
            '<div class="pub-hero-eyebrow' + (eyebrowLatin ? ' latin' : '') + '">' + esc(meta.photographer_name || t('brand')) + '</div>' +
            '<h1 class="pub-hero-title' + (titleLatin ? ' pub-hero-title-latin' : '') + '" style="font-family:' + esc(coverFontFamily(meta.cover_font)) + '">' + titleHtml + '</h1>' +
            '<p class="pub-hero-label' + (isLatinTitle(coverLabel) ? ' latin' : '') + '">' + esc(coverLabel) + '</p>' +
            '<p class="pub-hero-sub">' + esc(heroSub) + '</p>' +
          '</div>' +
          '<button class="pub-hero-cta" type="button">' + esc(t('pub_cover_cta')) + '</button>' +
        '</section>' +
        '<div class="card lock" id="pub-lock"><h2>' + esc(t('pub_unlock_title')) + '</h2><p class="sub">' + esc(t('pub_unlock_sub')) + '</p>' +
          '<form id="f-unlock"><label>' + esc(t('pub_unlock_label')) + '<input type="password" name="password" required></label>' +
          '<p class="err" id="e-unlock"></p><button class="btn accent" type="submit">' + esc(t('pub_unlock_btn')) + '</button></form></div>' +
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
          faceGroups: null, faceStatus: 'idle', faceProgress: null, faceSelected: null, faceCancel: false,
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
      if (cover) hero.innerHTML = '<img src="' + esc(cover.url) + '" alt="' + esc(cover.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(cover.url + '&direct=1') + '">';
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
    if (pub.faceStatus === 'analyzing') {
      const p = pub.faceProgress || { done: 0, total: pub.files.length };
      return '<span id="face-progress-text">' + esc(t('face_progress', { done: p.done, total: p.total })) + '</span>' +
        '<button class="btn ghost sm" id="face-cancel" type="button">' + esc(t('face_cancel')) + '</button>';
    }
    if (pub.faceStatus === 'ready' && pub.faceGroups) {
      return '<div class="face-panel">' +
        '<button class="btn ghost sm face-all' + (pub.faceSelected == null ? ' active' : '') + '" id="face-all" type="button">' + esc(t('face_all')) + '</button>' +
        pub.faceGroups.map((g) => '<button class="face-circle' + (pub.faceSelected && pub.faceSelected.id === g.id ? ' on' : '') + '" data-face="' + g.id + '" type="button" aria-label="' + esc(t('face_photos', { n: g.fileIds.length })) + '">' +
          '<img src="' + esc(g.thumb) + '" alt="">' +
          '<span>' + esc(t('face_photos', { n: g.fileIds.length })) + '</span></button>').join('') +
        '</div>';
    }
    if (pub.faceStatus === 'none') return '<span class="hint">' + esc(t('face_none')) + '</span>';
    if (pub.faceStatus === 'error') {
      return '<span class="err">' + esc(t('face_fail')) + '</span>' +
        '<button class="btn ghost sm" id="face-start" type="button">' + esc(t('face_btn')) + '</button>';
    }
    return '<button class="btn ghost sm" id="face-start" type="button">' + esc(t('face_btn')) + '</button>' +
      '<span class="hint">' + esc(t('face_note')) + '</span>';
  }

  // The photos currently shown in the grid. The no-ZIP download uses
  // the same list, so an active filter (face / album picks / favorites)
  // downloads only the filtered photos.
  function pubShownFiles() {
    if (!pub) return [];
    // Album-pick filter takes precedence over the favorites filter; the
    // two chips are mutually exclusive (toggling one turns the other off).
    // The face filter takes precedence over both.
    return pub.faceSelected != null ? pub.files.filter((f) => pub.faceSelected.fileIds.includes(f.id))
      : pub.pickOnly ? pub.files.filter((f) => pub.picks.has(f.id))
      : pub.favOnly ? pub.files.filter((f) => pub.favs.has(f.id)) : pub.files;
  }

  // Download the shown photos one by one as plain JPEGs — no ZIP, so it
  // works on phones that cannot open ZIP files. Uses the same per-photo
  // download URL as the corner download button (the server answers with
  // Content-Disposition: attachment). Sequential with a short pause so
  // the browser does not block the burst, with live progress on the
  // button itself.
  async function downloadShownPhotos(btn) {
    const files = pubShownFiles();
    if (!files.length || btn.disabled) return;
    btn.disabled = true;
    const label = btn.textContent;
    try {
      for (let i = 0; i < files.length; i++) {
        btn.textContent = t('pub_nozip_progress', { done: i + 1, total: files.length });
        const a = document.createElement('a');
        a.href = files[i].url;
        a.download = files[i].filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
      }
      btn.textContent = t('pub_nozip_done', { n: files.length });
    } finally {
      // Re-enable after a beat so the done state is readable; the next
      // render restores the original label.
      setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 2500);
    }
  }

  function pubFilesHtml() {
    const shown = pubShownFiles();
    const grid = shown.length
      ? '<div class="pubgrid">' + shown.map((f) => {
          const on = pub.favs.has(f.id);
          const picked = pub.picks.has(f.id);
          const directUrl = f.url + '&direct=1';
          return '<div class="file"><div class="ph">' +
            '<img loading="lazy" src="' + esc(f.url) + '&thumb=1" alt="' + esc(f.filename) + '" onerror="__shotakImgErr(this)" data-alt-src="' + esc(directUrl) + '">' +
            '<a class="corner-btn tr" href="' + esc(f.url) + '" download="' + esc(f.filename) + '" aria-label="' + esc(t('aria_dl_photo')) + '">' + ICO_DOWN + '</a>' +
            '<button class="corner-btn tl pick-btn' + (picked ? ' on' : '') + '" data-pick="' + f.id + '" type="button" aria-label="' + esc(t('aria_pick_album')) + '">✓</button>' +
            '<button class="corner-btn bl fav-btn' + (on ? ' on' : '') + '" data-fav="' + f.id + '" type="button" aria-label="' + esc(t('aria_fav')) + '">' + (on ? '❤️' : '🤍') + '</button>' +
            '</div></div>';
        }).join('') + '</div>'
      : '<div class="empty">' + esc(pub.pickOnly ? t('pub_no_picks') : t('pub_no_favs')) + '</div>';
    return '<div class="zipbar"><a class="btn accent" id="zip-dl" href="/api/g/' + esc(pub.code) + '/zip?token=' + encodeURIComponent(pub.token) + '">' + esc(t('pub_zip', { n: pub.files.length })) + '</a>' +
      '<button class="btn ghost" id="nozip-dl" type="button"' + (shown.length ? '' : ' disabled') + '>' + esc(t('pub_nozip', { n: shown.length })) + '</button></div>' +
      '<div class="favbar"><button class="btn ghost sm fav-chip' + (pub.favOnly ? ' active' : '') + '" id="fav-filter" type="button">' + esc(t('pub_favs', { n: pub.favs.size })) + '</button>' +
      '<button class="btn ghost sm fav-chip' + (pub.pickOnly ? ' active' : '') + '" id="pick-filter" type="button">' + esc(t('pub_album_filter', { n: pub.picks.size })) + '</button>' +
      '<span class="album-counter">' + esc(t('pub_album_counter', { n: pub.picks.size, limit: pub.albumLimit == null ? '∞' : pub.albumLimit })) + '</span></div>' +
      '<div class="facebar" id="face-bar">' + faceBarHtml() + '</div>' +
      grid;
  }

  function renderPubFiles() {
    const wrap = document.getElementById('pub-files');
    if (!wrap || !pub) return;
    wrap.innerHTML = pubFilesHtml();
    document.getElementById('fav-filter').onclick = () => { pub.favOnly = !pub.favOnly; pub.pickOnly = false; pub.faceSelected = null; renderPubFiles(); };
    const zipDl = document.getElementById('zip-dl');
    if (zipDl) zipDl.onclick = () => {
      // The ZIP is built on the server and can take a while on big
      // galleries: say so immediately instead of a dead-looking link,
      // and ignore further taps until the download starts.
      zipDl.textContent = t('pub_zip_preparing');
      zipDl.setAttribute('aria-disabled', 'true');
      zipDl.style.pointerEvents = 'none';
    };
    const nozipDl = document.getElementById('nozip-dl');
    if (nozipDl) nozipDl.onclick = () => { downloadShownPhotos(nozipDl); };
    document.getElementById('pick-filter').onclick = () => { pub.pickOnly = !pub.pickOnly; pub.favOnly = false; pub.faceSelected = null; renderPubFiles(); };
    const faceStart = document.getElementById('face-start');
    if (faceStart) faceStart.onclick = () => { startFaceAnalysis(); };
    const faceCancel = document.getElementById('face-cancel');
    if (faceCancel) faceCancel.onclick = () => { pub.faceCancel = true; pub.faceStatus = 'idle'; renderPubFiles(); };
    const faceAll = document.getElementById('face-all');
    if (faceAll) faceAll.onclick = () => { pub.faceSelected = null; renderPubFiles(); };
    wrap.querySelectorAll('[data-face]').forEach((b) => {
      b.onclick = () => {
        const id = Number(b.getAttribute('data-face'));
        const g = (pub.faceGroups || []).find((x) => x.id === id);
        if (!g) return;
        pub.faceSelected = pub.faceSelected && pub.faceSelected.id === id ? null : g;
        pub.favOnly = false; pub.pickOnly = false;
        renderPubFiles();
      };
    });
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
    if (parts[0] === 'signup') {
      exitShell();
      renderLanding('signup');
      return;
    }
    if (parts[0] === 'signin') {
      exitShell();
      renderLanding('signin');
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
