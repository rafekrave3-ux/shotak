# شوتك (Shotak) — تسليم الصور للمصورين

موقع مستقل لتسليم الصور للعملاء. المصور بيعمل حساب، ويعمل معرض لكل جلسة
تصوير (عنوان + باسوورد + مدة)، ويرفع الصور الأصلية **بجودتها الكاملة من
غير ضغط**، ويشارك لينك المعرض مع العميل. العميل بيفتح اللينك، يدخل
الباسوورد، ويلاقي صوره على صفحة عليها شعار المصور واسمه.

مختلف عن مرسال: مرسال مشاركة سريعة ومجهولة والصور بتتمسح بعد يومين.
شوتك فيه **حسابات مصورين**، ومعارض خاصة بكل مصور، وصفحة تحميل
**بشعار المصور**، ومدة أطول (٧ / ٣٠ / ٩٠ يوم).

## التصميم (أسود + ذهبي لامع)

الموقع كله بستايل فخم: خلفيات سودا قريبة من الأسود (`#0b0b0d` للصفحة،
`#141417` للأسطح، `#1d1d22` للكروت)، نصوص أوف وايت دافية (`#f5f1e6`)،
ولون ذهبي متدرج (`#9a7b1e` ← `#d4af37` ← `#f5d67b`) للعناوين
(نص متدرج بـ `background-clip: text`) والأزرار (تدرج ذهبي بنص غامق
ولمعة خفيفة عند التحويم) والحدود الرفيعة وحلقات التركيز. خطوط
العرض الأنيقة: Playfair Display (لاتيني) + Amiri (عربي سيريف)؛
والنصوص العادية بخط Cairo. شعار الطيارة الورق زي ما هو (مبيتغيرش).
الستايل القديم اتشال بالكامل من كل الصفحات.

### العرض بعرض الصفحة (full-width)

الموقع بيملا الصفحة: الحاويات الرئيسية (`.wrap`، `.pub`) سقفها
1520px بحواف 24px (16px على الموبايل)، والهيرو والشبكة المتعرجة
بعرض كامل من غير عمود ضيق وهوامش فاضية على الديسكتوب. الغلاف
المقسوم (صورة شمال + لوحة يمين) زي ما هو — مبيتكسرش.

### صور سيشنات حقيقية في المعاينة والأمثلة والبانر

بطاقات `#/examples`، والمعارض التجريبية (`#/examples/:slug`)،
وفسيفساء بانر «انضم إلى أفضل المصورين» كلها بتستخدم **صور سيشنات
حقيقية من Unsplash** (`images.unsplash.com` — ١٨ صورة فرح/كابلز/
بورتريه، كلها متأكد إنها شغالة) بدل البلاطات المتدرجة. كل صورة
`loading="lazy"` و`onerror` بيشيل الـ `<img>` فتظهر البلاطة
المتدرجة اللي وراها بدل أيقونة صورة مكسورة.

## التشغيل محلياً

```sh
npm install
npm test        # كل الاختبارات على LocalDb + تخزين محلي
npm start       # http://127.0.0.1:3000
```

## النشر (Vercel)

المشروع جاهز للنشر كمشروع Vercel جديد (repo منفصل)، والدومين
`shotak.codersapp.site` بيتوصل بـ DNS record واحد (CNAME → cname.vercel-dns.com
أو حسب ما Vercel يقول وقت الربط).

### متغيرات البيئة المطلوبة (Production)

| المتغير | القيمة / المصدر |
|---|---|
| `DB_DRIVER` | `supabase` |
| `SUPABASE_URL` | `https://kakoatsumglcbwldhvqk.supabase.co` (مشروع coders الحالي) |
| `SUPABASE_ANON_KEY` | من Supabase dashboard (نفس المفتاح بتاع كودرز) |
| `SESSION_SECRET` | سر عشوائي طويل لتوقيع التوكنات (لازم يتغير عن قيمة التطوير) |
| `STORAGE_DRIVER` | `r2` |
| `R2_ACCOUNT_ID` | نفس حساب Cloudflare بتاع مرسال |
| `R2_ACCESS_KEY_ID` | نفس مفاتيح R2 بتاع مرسال |
| `R2_SECRET_ACCESS_KEY` | نفس مفاتيح R2 بتاع مرسال |
| `R2_BUCKET` | `mirsal` (نفس الباكت — مفاتيح شوتك تحت prefix `shotak/`) |
| `SITE_URL` | `https://shotak.codersapp.site` (اختياري — دي القيمة الافتراضية) |
| `CRON_SECRET` | سر عشوائي طويل لحماية endpoint التنظيف اليومي (`GET /api/cron/cleanup`) — لازم يتظبط في Production عشان الكرون يشتغل |
| `ADMIN_SETUP_KEY` | سر مؤقت لمرة واحدة لـ `POST /api/admin/fix-r2-cors` (إصلاح CORS بتاع R2) — امسحه هو والـ endpoint بعد الاستخدام |

مفيش أي قيمة سرية مكتوبة في الملفات — كل الأسرار في env vars بس.

### قاعدة البيانات

نفّذ الملف ده في Supabase SQL Editor (مشروع coders) قبل أول نشر:

- `supabase/migration-2026-12-05-shotak.sql` (idempotent — آمن يتكرر)

السكيمة الكاملة في `supabase/schema.sql`. الـ RLS **مقفول عمداً** زي
كودرز: الـ API بيفرض المصادقة والقواعد بنفسه بمفتاح anon.

### الدخول بالسوشيال (Google + Facebook)

المصور يقدر يسجّل دخول بجوجل أو فيسبوك من غير كلمة سر — زرارين تحت
نموذجي التسجيل والدخول في الصفحة الرئيسية. الزرار بيظهر بس لو المزود
متظبط (env vars موجودة)؛ الـ API بيقول كده في `GET /api/auth/providers`.

التدفق (OAuth 2.0 authorization code، من غير SDK):
`GET /api/auth/<provider>` → 302 لمزود الخدمة → المزود بيرجع كود لـ
`GET /api/auth/<provider>/callback` → السيرفر بيبدّل الكود وبيتحقق من
الهوية → بيلاقي المصور بالإيميل أو بيعمل حساب جديد
(`password_hash` null و`auth_provider` = google/facebook) → بيرجع
بتوكن جلسة عادي في `/#/auth=<token>`. الحساب اللي اتعمل بالسوشيال
ماينفعش يدخل بالإيميل وكلمة السر (401) لأنه مالوش كلمة سر أصلاً؛
والحساب اللي موجود أصلاً بالإيميل بيدخل زي ما هو من غير ما كلمة
سره تتغير. الـ state محمي بـ HMAC (`exp.hexSig`، ١٠ دقايق، واسم
المزود جزء من التوقيع) والـ redirect URI لازم يبقى من الليست
المسموحة. فيسبوك **لازم** يرجّع إيميل موثّق — الحساب اللي مفيهوش
إيميل مابيقدرش يسجّل دخول.

| المتغير | المصدر |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client ID (Web application) |
| `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` | Facebook Developers → My Apps → التطبيق → Settings → Basic |
| `SESSION_SECRET` | نفس سر توكنات الجلسة (مطلوب أصلاً) |

الـ redirect URIs اللي لازم تتسجل عند المزودين (Authorized redirect URIs):

- `https://shotak.codersapp.site/api/auth/google/callback`
- `https://shotak.codersapp.site/api/auth/facebook/callback`

وعند فيسبوك كمان لازم يتفعل الـ product «Facebook Login» ويتضاف
الـ permission `email` (الـ scope المطلوب). بعد أي تغيير في الـ env
vars لازم redeploy — والـ migration اللي بتخلي `password_hash`
nullable وتضيف `auth_provider` لازم تتنفذ الأول:

- `supabase/migration-2026-12-05-social-login.sql` (idempotent — آمن يتكرر)

### الجداول

- `photographers` (id, email unique, password_hash scrypt (nullable — حسابات السوشيال مالهاش كلمة سر), auth_provider: google/facebook/null, name, logo_key, created_at)
- `galleries` (id, photographer_id FK CASCADE, code unique ٨ حروف، title، password_hash scrypt، expires_at، created_at)
- `gallery_files` (id, gallery_id FK CASCADE, r2_key, filename, size_bytes, created_at)
- `gallery_favorites` (id, gallery_id FK CASCADE, file_id FK CASCADE, client_ref, created_at, unique (gallery_id, file_id, client_ref))
- `gallery_events` (id, gallery_id FK CASCADE, type: open/download/zip, file_id nullable FK CASCADE, client_ref nullable, created_at)
- `gallery_testimonials` (id, gallery_id FK CASCADE, client_name nullable, rating 1-5 nullable, text 1-500, client_ref, created_at, unique (gallery_id, client_ref))
- `contact_messages` (id, name, email, message, created_at) — رسائل نموذج «تواصل معانا» من الصفحة الرئيسية (بتتخزن في قاعدة البيانات بس — مفيش واجهة إدمن ليها في الجولة دي)
- `galleries.cover_file_id` — صورة غلاف المعرض (nullable، FK على gallery_files، ON DELETE SET NULL)
- `photographers.instagram/facebook/tiktok/whatsapp/website` — روابط المصور (nullable text)

### معرض بأسلوب Pixells (غلاف + شبكة متعرجة + روابط + آراء عامة + بانر + لغتين)

التصميم والتخطيط مستوحى من معرض Pixells Galleries (لقطة الغلاف
والأمثلة والبانر اللي بعتهم رافي)، لكن بستايل شوتك الأسود + الذهبي
اللامع — مش ألوان Pixells الكريمي/البرونزي:

1. **غلاف المعرض (cover hero):** أعلى صفحة العميل غلاف مقسوم نصين
   على كامل الشاشة (ارتفاع الشاشة تقريباً) زي لقطة Pixells بالظبط:
   صورة الغلاف على الشمال **مثبّتة بهامش** (زي برواز مطبوع)، ولوحة
   سودا على اليمين فيها **إطار ذهبي رفيع واحد** (خط واحد، مش مزدوج)
   جواه اسم المصور صغير فوق، وتحته اسم العرسان بخط سيريف كبير
   بتدرج ذهبي (تباعد حروف واسع للأسماء اللاتينية بس — العربي
   مبيتباعدش عشان الحروف متتفككش)، وتحته عدد الصور وتاريخ الانتهاء،
   وسهم نزول في نص أسفل الغلاف. على الموبايل الصورة فوق واللوحة
   تحتها. **اسم العريس والعروسة:** المصور بيكتبهم في نموذج إنشاء
   المعرض (حقلين: اسم العريس `groom_name` واسم العروسة
   `bride_name`) أو من «بيانات المعرض» في صفحة التفاصيل
   (`PATCH /api/galleries/:id`) — والغلاف بيعرضهم بصيغة
   «BRIDE & GROOM» (مثال: ELLE & MATT)؛ ولو فاضيين بيرجع لعنوان
   المعرض. أعمدة جديدة `galleries.bride_name` و`galleries.groom_name`
   (text، اختياري، ١–١٠٠ حرف). **خط اسم العرسان:** قايمة مختارة من
   ٨ خطوط إنجليزية أنيقة (Playfair Display، Cormorant Garamond،
   Great Vibes، Marcellus، Cinzel، EB Garamond، Libre Baskerville،
   Montserrat — كلهم متحمّلين من Google Fonts) — المصور بيختار
   من «خط اسم العرسان» في صفحة التفاصيل، وكل خط معروض باسمه
   بخطه (`PATCH /api/galleries/:id/cover` بيقبل `cover_font`،
   ولازم يبقى من القايمة المسموحة — غير كده 400؛ والافتراضي
   'Playfair Display'). عمود جديد `galleries.cover_font`. الغلاف
   نفسه بيتختار من صفحة تفاصيل المعرض بزرار «تعيين كغلاف» على
   كل صورة (والزرار على صورة الغلاف الحالية بيبقى «إزالة الغلاف ✓»).
   من غير غلاف مختار، أول صورة في المعرض هي الغلاف. عمود
   `galleries.cover_file_id` (FK على `gallery_files`،
   `ON DELETE SET NULL`). الميتا (`GET /api/g/:code`) والفتح
   (`POST /api/g/:code/unlock`) وتفاصيل المعرض بيرجعوا
   `bride_name` و`groom_name` و`cover_font` و`cover_file_id`.
2. **شبكة صور متعرجة (masonry):** شبكة صفحة العميل بقت CSS columns
   (٢ عمود على الموبايل، ٣ على التابلت، ٤–٥ على الديسكتوب) بارتفاعات
   متنوعة بدل الشبكة الموحدة — القلب والتفضيل والتحميل شغالين زي ما هما.
3. **روابط المصور تحت الألبوم:** أعمدة جديدة على `photographers`:
   `instagram, facebook, tiktok, whatsapp, website` (نص، اختياري).
   قسم «روابط التواصل» في الإعدادات (PATCH /api/me بيقبل الحقول دي
   — قيمة فاضية بتمسحها، وقيمة فيها مسافات أو `<>"'` أو أطول من ٢٠٠
   حرف بتترفض 400). صفحة العميل بتعرض أيقونات SVG للروابط المليانة
   بس تحت الألبوم (الرابط الكامل بيتستخدم زي ما هو؛ واسم الحساب
   بيتحول لـ `https://…`، ورقم الواتساب بيتحول لـ `wa.me`).
4. **الآراء العامة والتقييم:** نفس جدول `gallery_testimonials`
   (مفيش جدول جديد) — تحت الشبكة قسم «آراء العملاء» بيعرض متوسط
   النجوم + عدد الآراء + كروت الآراء (الاسم، النجوم، النص، الأحدث
   أولاً). صندوق «رأيك يهمنا» بقى مكتوب فيه بوضوح إن الرأي هيظهر
   للكل في صفحة المعرض. `GET /api/g/:code/testimonials?token=…`
   **من غير `client_ref`** بيرجع القايمة العامة
   `{testimonials, average, count}`؛ ومع `client_ref` بيرجع رأي
   العميل نفسه زي قبل كده (مفيش كسر للتوافق). كروت الستوري للمصور
   (نسخ/تحميل PNG) زي ما هي.
5. **بانر «انضم إلى أفضل المصورين»:** في آخر صفحة العميل — زي بانر
   Pixells بالظبط: خلفية **فسيفساء صور سيشنات حقيقية** (Unsplash —
   `images.unsplash.com`، lazy + `onerror` بيرجع للبلاطة المتدرجة لو
   الصورة فشلت) وعليها **كارت في النص** فيه العنوان
   «انضم إلى أفضل المصورين الذين يبنون معارض مذهلة» + سطر
   «ابدأ مجانًا وإلى الأبد — رقّ فقط عندما تحتاج المزيد» + زرار
   «ابدأ الآن» بيروح لـ `#/signup`، وأيقونات صغيرة عايمة فوق
   الفسيفساء (CSS float، من غير أي ملفات جديدة).
6. **عربي / إنجليزي:** زرار تبديل اللغة (EN / عربي) في الشريط
   العلوي في الصفحة الرئيسية وصفحة العميل. قاموس صغير في
   `public/app.js` (`I18N`) لسترنجات الواجهة في الصفحتين دول
   (القايمة، الهيرو، الأزرار، المفضلة، الآراء، الفوتر، البانر)؛
   التبديل بيقلب الاتجاه RTL/LTR (`dir` على `<html>`) وبيتحفظ في
   localStorage (`shotak_lang`)، والافتراضي عربي. محتوى المستخدم
   (عناوين المعارض، الآراء) مش بيترجم. جلسة العميل المفتوحة
   بتفضل مفتوحة بعد تبديل اللغة (الحالة محفوظة في `pub`).
7. **الشريط العلوي + أمثلة + تواصل:** الشريط العلوي بقى فيه
   الرئيسية، أمثلة، تواصل معانا + دخول/تسجيل (أو معارضي/الإعدادات
   لما تكون داخل). `#/examples` — صفحة عرض فيها ٣ معارض تجريبية
   زي صفحة أمثلة Pixells: كل بطاقة شريط صور فوق واسم العرسان
   بخط سيريف تحته + نوع المعرض وأقسامه (Elle & Matt — Wedding،
   Sara & Omar — Wedding، Layla & Karim — Engagement). الضغط على
   بطاقة بيفتح معرض تجريبي كامل (`#/examples/:slug`) بنفس تخطيط
   المعرض الحقيقي — غلاف باسم العرسان وخطه، شبكة متعرجة من **صور
   سيشنات حقيقية** (Unsplash، lazy + fallback للبلاطة المتدرجة)،
   آراء تجريبية، وبانر الانضمام — ومتعلّم بوضوح إنه
   «معرض تجريبي». `#/contact` — نموذج (الاسم، الإيميل، الرسالة)
   بيتبعت لـ `POST /api/contact` (تحقق: الاسم ١–١٠٠، إيميل صحيح،
   الرسالة ١–١٠٠٠) وبيتخزن في `contact_messages` وبيظهر حالة نجاح.

نفّذ قبل النشر:

- `supabase/migration-2026-12-05-pixells-gallery.sql` (idempotent — آمن يتكرر)
- `supabase/migration-2026-12-05-couple-names-fonts.sql` (idempotent — آمن يتكرر)

### اختيارات العميل (المفضلة ❤)

العميل المجهول (من غير حساب) بياخد `client_ref` عشوائي بيتولد في
المتصفح وبيتحفظ في localStorage — هو اللي بيربط اختياراته ورأيه ببعض
عبر الزيارات.

- `POST /api/g/:code/favorites?token=…` `{file_id, client_ref}` — بيبدّل
  المفضلة (نفس النداء مرتين بيلغيها)؛ بيرجع `{favorited, file_id, count}`
- `GET /api/g/:code/favorites?token=…&client_ref=…` — صور العميل المفضلة
- `GET /api/galleries/:id/favorites` — مالك المعرض بس؛ `{byFile: [{file_id, filename, count, clients}], byClient: [{client_ref, file_ids, created_at}]}`
- الواجهة: قلب 🤍/❤️ على كل صورة في صفحة العميل (تبديل فوري متفائل)
  + شريحة «المفضلة ❤ (N)» لعرض المفضلة بس؛ وفي صفحة تفاصيل المعرض
  شارة ❤ بعدد الاختيارات على كل صورة + قسم «اختيارات العملاء» بيعرض
  كل عميل مجهول اختار إيه (مصغرات).

### إشعارات النشاط (داخل الموقع بس)

كل فتح/تحميل بيتسجل في `gallery_events` — fire-and-forget، فشل
التسجيل عمره ما يبوظ العملية الأصلية:

- `open` عند فتح المعرض بالباسوورد (مع `client_ref` لو اتبعت)،
  `download` عند تحميل صورة واحدة، `zip` عند تحميل ZIP الكل.
- `GET /api/me/activity` — مالك الحساب بس؛ آخر ٥٠ حدث (الأحدث أولاً)،
  كل حدث معاه عنوان المعرض واسم الصورة لو موجود.
- الواجهة: قسم «آخر النشاطات» في لوحة التحكم تحت المعارض، بأوقات
  نسبية («منذ ٥ دقائق»، «أمس») + شريحة «اليوم (N)»؛ ولو مفيش نشاط
  بيظهر «لا يوجد نشاط بعد». مفيش إيميل — الإشعار داخل الموقع بس.

### رأي العميل (شهادة جاهزة للستوري)

بعد ما العميل يشوف صوره بيقدر يكتب رأيه من صندوق «رأيك يهمنا» تحت
شبكة الصور: الاسم اختياري، ٥ نجوم اختيارية، ونص الرأي ١–٥٠٠ حرف.
رأي واحد لكل عميل في كل معرض — الإرسال التاني بيحدّث نفس الصف
(upsert). لو العميل بعت رأيه قبل كده الصندوق بيختفي وبيظهر رأيه
مع زرار «تعديل رأيي».

- `POST /api/g/:code/testimonials?token=…` `{name?, rating? 1-5, text 1-500, client_ref}` → 201 (400 لو النص فاضي/أطول من ٥٠٠ أو التقييم خارج ١–٥)
- `GET /api/g/:code/testimonials?token=…&client_ref=…` — رأي العميل نفسه (أو null)
- `GET /api/galleries/:id/testimonials` · `DELETE /api/galleries/:id/testimonials/:testimonialId` — مالك المعرض بس
- الواجهة (صفحة تفاصيل المعرض): قسم «آراء العملاء» — كل رأي كارت
  ستوري ٩:١٦ (خلفية سودا بإطار ذهبي رفيع مزدوج، شعار المصور واسمه
  فوق بخط سيريف ذهبي، كلام العميل كبير بخط سيريف ذهبي، نجوم ذهبية،
  اسم العميل، و«شوتك» تحت)
  + أزرار: «نسخ النص»، «تحميل كصورة» (بيرسم الكارت على canvas
  ١٠٨٠×١٩٢٠ بالخلفية السودا والإطار الذهبي والنص والنجوم من غير أي مكتبات)، «حذف».

نفّذ قبل النشر:

- `supabase/migration-2026-12-05-favorites-activity-testimonials.sql` (idempotent — آمن يتكرر)

### المسح التلقائي للمعارض المنتهية

أول ما مدة المعرض تخلص، صوره بتتمسح لوحدها — مفيش ملفات بتفضل في
التخزين بعد انتهاء المدة:

- **كرون يومي** (`vercel.json` — 03:00 UTC): `GET /api/cron/cleanup`
  بيمسح كل معرض منتهي — ملفات R2 الأول (`shotak/galleries/<id>/`)،
  وبعدين صفوف قاعدة البيانات (بتتتابع تلقائياً للملفات والمفضلة
  والأحداث والآراء عن طريق `ON DELETE CASCADE` في `schema.sql`،
  ونفس الكاسكيد متنفذ في الـ LocalDb). بيرجع
  `{deletedGalleries, deletedFiles}`. محمي بـ `CRON_SECRET`:
  من غير السر 401، ولو السر مش متظبط أصلاً 503.
- **مسح كسول (lazy):** لو عميل فتح معرض منتهي (ميتا، فتح بالباسوورد،
  تحميل صورة، أو ZIP)، المعرض بيتمسح في الخلفية best-effort والرد
  بيكون 404 على طول — المسح عمره ما بيأخّر الرد ولا بيبوظه.
- **لازم `CRON_SECRET` يتظبط في Vercel** (Production) — من غيره
  الكرون اليومي بيرجع 503 ومابيمسحش حاجة.

### رفع ٢٠٠ صورة في المرة الواحدة — مباشرة للتخزين (presigned URLs)

المصور يقدر يختار لحد **٢٠٠ صورة** في المرة من الـ file picker أو
بالسحب والإفلات — والرفع بقى **مباشر لـ R2** من غير ما يعدّي على
السيرفر، فالرفع أسرع بكتير من قبل (قبل كده كل بايت كان بيعدّي على
الـ serverless function):

1. الواجهة بتطلب `POST /api/galleries/:id/upload-urls`
   `{files: [{name, size, type}]}` — السيرفر بيتحقق (المعرض موجود
   ومملوك، ١–٢٠٠ ملف، كل ملف ≤٢٥ م.ب، صور بس بامتدادات مقبولة)
   وبيرجع **presigned PUT URL لكل صورة** (S3 `PutObjectCommand` +
   `getSignedUrl`؛ المفتاح `shotak/galleries/<id>/<uuid>-<اسم>`)،
   ومعاه **`fallbackUrl`** — رابط `PUT /api/upload-put?...` على نفس
   السيرفر بتوكن HMAC قصير العمر (١٥ دقيقة) لنفس المفتاح.
2. الواجهة بترفع كل صورة **مباشرة للـ URL بتاعها** بـ `PUT`
   (XHR عشان تقدم الرفع الحقيقي لكل ملف) — **٤ صور في نفس الوقت**،
   مع شريط تقدم عام «جارٍ رفع X / 200» + تقدم كل ملف شغال لوحده.
   **وأي فشل في الرفع المباشر** (CORS، شبكة، خطأ HTTP) **بيعيد
   المحاولة مرة واحدة تلقائياً عبر `fallbackUrl`** — والملف بيتحسب
   فاشل بس لو المحاولتين فشلوا. الـ `Content-Type` المبعوت هو
   بالظبط اللي السيرفر رجّعه لكل ملف (الـ presigned PUT في R2
   متوقّع على قيمة معينة، وأي اختلاف بيترفض).
3. الواجهة بتأكّد بـ `POST /api/galleries/:id/upload-confirm`
   `{keys}` — السيرفر بيتأكد إن كل مفتاح تبع المعرض ده (prefix +
   نمط الـ uuid) وموجود فعلاً في التخزين (`HeadObject`)، وبيسجّل
   اللي موجود ويرجع `{added, skipped}` — المفاتيح الغريبة أو
   الغايبة بتتخطى وبتتبلّغ، مش بتتسجل.
- الاختيار بيتقص على ٢٠٠ (لو اختار أكتر بيظهر «اختارت N صورة — الحد
  الأقصى ٢٠٠ في المرة، هنرفع أول ٢٠٠ بس»)، وبيظهر «اخترت N من 200».
- الثوابت في `public/app.js`: `MAX_SELECT_FILES = 200` و
  `UPLOAD_CONCURRENCY = 4`.
- الـ endpoint القديم `POST /api/galleries/:id/photos` (multipart
  عبر السيرفر) **اتشال خالص** — الرفع المباشر هو الطريق الوحيد
  (اللوجو لسه multipart صغير ≤2MB عادي).
- في وضع التخزين المحلي (الاختبارات): الـ presigned URL بيرجع لـ
  `PUT /api/upload-put?key=...&exp=...&sig=...` على نفس السيرفر،
  والتوكن HMAC قصير العمر (١٥ دقيقة) فوق المفتاح — والـ route ده
  مستثنى من الـ rate limit (وإلا دفعة ٢٠٠ صورة كانت هتعدّي سقف
  ٢٠٠ طلب/دقيقة).
- **الـ fallback التلقائي (R2 من غير CORS):** لو باكت R2 مفيهوش
  إعداد CORS، المتصفح بيحجب كل PUT مباشر (الـ preflight OPTIONS
  بيرجع 403 «CORS not configured for this bucket») — في الحالة دي
  الواجهة بترجع تلقائياً لـ `fallbackUrl` (نفس السيرفر، مفيش CORS
  أصلاً)، فالرفع مبيقفش. ده اللي حصل فعلاً في ديسمبر ٢٠٢٦: كل الرفع
  فشل لحد ما اتضاف الـ fallback.

### إصلاح CORS بتاع R2 (مرة واحدة — مؤقت)

`POST /api/admin/fix-r2-cors` — هيدر `x-admin-key: <ADMIN_SETUP_KEY>`
(503 لو السر مش متظبط، 401 لو غلط، 501 في وضع التخزين المحلي) →
`{ok, bucket}`. بيحط على الباكت: Origins
`https://shotak.codersapp.site`، Methods `PUT, GET, HEAD`، Headers
`*`، Expose `ETag`، MaxAge 3600 ثانية — وبعدها الرفع المباشر
بيشتغل والـ fallback بيبقى احتياطي بس. **مؤقت: بعد ما يتنده مرة
واحدة ويتأكد الرفع المباشر، امسح الـ endpoint ده والـ env var
`ADMIN_SETUP_KEY` واعمل push تاني.** المفتاح متولّد ومتخزن في
`~/workspace/shotak-migration-2026-12-05/admin-setup-key.txt`
(ومش بيتكتب في أي تقرير أو شات).

## الـ API

- `GET /api/health` → `{ok, db, storage}`
- `GET /api/cron/cleanup` — كرون التنظيف اليومي (Bearer `CRON_SECRET`؛ 503 لو السر مش متظبط، 401 لو غلط) → `{deletedGalleries, deletedFiles}`
- `POST /api/auth/signup` `{email, password ≥8, name 1-100}` → 409 لو الإيميل متسجل
- `POST /api/auth/signin` → 401 لو غلط
- `GET /api/auth/providers` → `{google, facebook}` حسب الـ env vars
- `GET /api/auth/google` · `GET /api/auth/facebook` → 302 لمزود الخدمة (503 لو مش متظبط)
- `GET /api/auth/google/callback` · `GET /api/auth/facebook/callback` → بيرجع لـ `/#/auth=<token>` (أو `/#auth-error=<slug>` لو فشل)
- `GET /api/me` · `PATCH /api/me` `{name}` أو روابط التواصل `{instagram?, facebook?, tiktok?, whatsapp?, website?}` (قيمة فاضية بتمسح، قيمة غير صالحة 400) · `POST /api/me/logo` (multipart صورة ≤2MB)
- `POST /api/contact` `{name 1-100, email, message 1-1000}` → 201 (من غير تسجيل دخول)
- `PATCH /api/galleries/:id/cover` `{cover_file_id | null}` — مالك المعرض بس (الصورة لازم تبقى من نفس المعرض)
- `GET /api/g/:code/testimonials?token=…` — من غير `client_ref` بيرجع القايمة العامة `{testimonials, average, count}`؛ ومع `client_ref` بيرجع رأي العميل نفسه
- `GET /api/logo/:photographerId` — عام، كاش سنة (الـ `?v=` بيتغير مع كل شعار جديد)
- `GET /api/galleries` · `POST /api/galleries` `{title 1-100, password 4-32, expiresInDays: 7|30|90 (default 30)}`
- `GET /api/galleries/:id` · `DELETE /api/galleries/:id` (مالك المعرض بس — غيره 403)
- `POST /api/galleries/:id/upload-urls` `{files: [{name, size, type}]}` (مالك المعرض بس — ١–٢٠٠ ملف، كل ملف ≤25MB وصورة بس؛ 401/403/404/413/415) → `{urls: [{name, key, url, fallbackUrl, contentType, size}]}` — presigned PUT URLs للرفع المباشر + رابط fallback على نفس السيرفر لكل ملف
- `POST /api/admin/fix-r2-cors` — مؤقت، مرة واحدة (هيدر `x-admin-key: <ADMIN_SETUP_KEY>`؛ 503/401/501) → `{ok, bucket}` — بيحط CORS على باكت R2؛ امسحه بعد الاستخدام
- `PUT /api/upload-put?key=...&exp=...&sig=...` — مستقبل الرفع المباشر في وضع التخزين المحلي (توكن HMAC، مستثنى من الـ rate limit) — وكمان الـ fallback بتاع الرفع المباشر على R2
- `POST /api/galleries/:id/upload-confirm` `{keys}` (مالك المعرض بس) → `{added, skipped}` — بيسجّل المفاتيح الموجودة فعلاً في التخزين
- `DELETE /api/galleries/:id/photos/:fileId`
- `GET /api/galleries/:id/file/:fileId` — معاينة صورة لصاحب المعرض (لشبكة الصور في صفحة التفاصيل)
- `GET /api/g/:code` — بيانات عامة **من غير قايمة الملفات** (404 لو مش موجود أو منتهي — والمعرض المنتهي بيتمسح في الخلفية)
- `POST /api/g/:code/unlock` `{password}` — 401 لو غلط، 404 لو منتهي؛ الصح بيرجع `{token, files:[{id, filename, size_bytes, url}]}` (التوكن HMAC على الكود، ٢٤ ساعة)
- `GET /api/g/:code/file/:fileId?token=…` — تحميل صورة (attachment)؛ في وضع R2 بيتحوّل لـ presigned URL
- `GET /api/g/:code/zip?token=…` — ZIP لكل الصور (بيتأكد إن كل الملفات موجودة الأول)

Rate limit: ٢٠٠ طلب/دقيقة/IP على `/api` (زي مرسال) — ما عدا
`PUT /api/upload-put` (مستثنى: التوكن الـ HMAC هو التفويض، ودفعة
٢٠٠ صورة فيها ٢٠٠ PUT).

## الملاحظات والحدود (v1)

- **الانتهاء والمسح التلقائي:** المعارض المنتهية بتتمسح لوحدها —
  كرون يومي 03:00 UTC (`GET /api/cron/cleanup`، لازم `CRON_SECRET`)
  + مسح كسول عند أول وصول لمعرض منتهي. المعرض المنتهي بيرجع 404
  (مش 410) وملفاته بتتمسح من R2 وصفوفه من قاعدة البيانات.
- **التخزين:** R2 free tier = ١٠ جيجا. صور المصورين تقيلة (كل صورة ممكن
  ٥–٢٠ م.ب) — الباكت المشترك مع مرسال ممكن يتملي بسرعة لو كترت المعارض.
  راقب الاستخدام من Cloudflare dashboard.
- `expiresInHours` مقبول في إنشاء المعرض كـ test hook (محدود بـ ٩٠ يوم)
  زي مرسال — مش مستخدم في الواجهة.
- الواجهة عربي بس في v1، وتصميم فاتح أنيق (أبيض + بيج دافي)، مختلف عن
  ستايل كودرز وعن أزرق مرسال.
- R2 keys: `shotak/logos/<photographerId>-<rand>.<ext>`،
  `shotak/galleries/<galleryId>/<uuid>-<filename>`.

<!-- deploy trigger: first production deploy 2026-12-05 -->

<!-- redeploy: pick up GOOGLE_CLIENT_ID/SECRET -->
