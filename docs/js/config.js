// إعدادات الاتصال بـ Supabase
// المفتاح المطلوب هنا هو المفتاح العام (Publishable / anon) فقط — آمن للوضع في الموقع
// لأن صلاحيات الجدول محمية بـ Row Level Security.
// ⚠️ لا تضع هنا مفتاح service_role / secret أبداً.
window.APP_CONFIG = {
  SUPABASE_URL: 'https://bzaheeyodulinlzinbyb.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_6AwVkRDq6X0zkv45Hkmhlw_TDVHeb1z',
  PHOTO_BUCKET: 'orphan-photos',
  // موقع نظام المساعدات (مشروع مستقل في مستودع aid)
  AID_URL: 'https://ahmedhmmad.github.io/aid/',
};
