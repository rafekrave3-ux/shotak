# شوتك (Shotak) — تسليم الصور للمصورين

موقع مستقل لتسليم الصور للعملاء. المصور بيعمل حساب، ويعمل معرض لكل جلسة
تصوير (عنوان + باسوورد + مدة)، ويرفع الصور الأصلية **بجودتها الكاملة من
غير ضغط**، ويشارك لينك المعرض مع العميل. العميل بيفتح اللينك، يدخل
الباسوورد، ويلاقي صوره على صفحة عليها شعار المصور واسمه.

مختلف عن مرسال: مرسال مشاركة سريعة ومجهولة والصور بتتمسح بعد يومين.
شوتك فيه **حسابات مصورين**، ومعارض خاصة بكل مصور، وصفحة تحميل
**بشعار المصور**، ومدة أطول (٧ / ٣٠ / ٩٠ يوم).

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

مفيش أي قيمة سرية مكتوبة في الملفات — كل الأسرار في env vars بس.

### قاعدة البيانات

نفّذ الملف ده في Supabase SQL Editor (مشروع coders) قبل أول نشر:

- `supabase/migration-2026-12-05-shotak.sql` (idempotent — آمن يتكرر)

السكيمة الكاملة في `supabase/schema.sql`. الـ RLS **مقفول عمداً** زي
كودرز: الـ API بيفرض المصادقة والقواعد بنفسه بمفتاح anon.

### الجداول

- `photographers` (id, email unique, password_hash scrypt, name, logo_key, created_at)
- `galleries` (id, photographer_id FK CASCADE, code unique ٨ حروف، title، password_hash scrypt، expires_at، created_at)
- `gallery_files` (id, gallery_id FK CASCADE, r2_key, filename, size_bytes, created_at)

## الـ API

- `GET /api/health` → `{ok, db, storage}`
- `POST /api/auth/signup` `{email, password ≥8, name 1-100}` → 409 لو الإيميل متسجل
- `POST /api/auth/signin` → 401 لو غلط
- `GET /api/me` · `PATCH /api/me` `{name}` · `POST /api/me/logo` (multipart صورة ≤2MB)
- `GET /api/logo/:photographerId` — عام، كاش سنة (الـ `?v=` بيتغير مع كل شعار جديد)
- `GET /api/galleries` · `POST /api/galleries` `{title 1-100, password 4-32, expiresInDays: 7|30|90 (default 30)}`
- `GET /api/galleries/:id` · `DELETE /api/galleries/:id` (مالك المعرض بس — غيره 403)
- `POST /api/galleries/:id/photos` (multipart لحد ٢٠ صورة، كل صورة ≤25MB، صور بس)
- `DELETE /api/galleries/:id/photos/:fileId`
- `GET /api/galleries/:id/file/:fileId` — معاينة صورة لصاحب المعرض (لشبكة الصور في صفحة التفاصيل)
- `GET /api/g/:code` — بيانات عامة **من غير قايمة الملفات** (404 / 410 لو منتهي)
- `POST /api/g/:code/unlock` `{password}` — 401 لو غلط، 410 لو منتهي؛ الصح بيرجع `{token, files:[{id, filename, size_bytes, url}]}` (التوكن HMAC على الكود، ٢٤ ساعة)
- `GET /api/g/:code/file/:fileId?token=…` — تحميل صورة (attachment)؛ في وضع R2 بيتحوّل لـ presigned URL
- `GET /api/g/:code/zip?token=…` — ZIP لكل الصور (بيتأكد إن كل الملفات موجودة الأول)

Rate limit: ٢٠٠ طلب/دقيقة/IP على `/api` (زي مرسال).

## الملاحظات والحدود (v1)

- **الانتهاء بيتفرض عند القراءة بس** — مفيش تنظيف خلفي للمعارض المنتهية
  (الملفات بتفضل في R2 لحد ما المصور يحذف المعرض). التنظيف الخلفي
  مهمة لاحقة لو الرصيد اتملى.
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
