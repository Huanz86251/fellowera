import { webLocale } from './web-locales.js';

export const privacyPolicyPath = 'privacy/';
export const mcpGuidePath = 'latex-mcp/';
export const publicInfoUpdated = {
  [privacyPolicyPath]: '2026-12-19',
  'support/': '2026-12-16',
  'terms/': '2026-12-15',
  [mcpGuidePath]: '2026-12-16',
};
export const publicInfoPaths = Object.keys(publicInfoUpdated);

export function mcpGuideLabel(locale) {
  return locale === 'en' ? 'LaTeX MCP guide' : 'LaTeX MCP guide (English)';
}

const labels = {
  "en": "Privacy Policy",
  "zh": "隐私政策",
  "zh-hant": "隱私權政策",
  "fr": "Politique de confidentialité",
  "es-es": "Política de privacidad",
  "es-ar": "Política de privacidad",
  "pt-pt": "Política de privacidade",
  "pt-br": "Política de privacidade",
  "vi": "Chính sách quyền riêng tư",
  "fil-ph": "Patakaran sa privacy",
  "ms-my": "Dasar privasi",
  "ar": "سياسة الخصوصية",
  "de": "Datenschutzerklärung",
  "it": "Informativa sulla privacy",
  "ja": "プライバシーポリシー",
  "ko": "개인정보 처리방침",
  "hi": "गोपनीयता नीति",
  "id": "Kebijakan privasi",
  "ru": "Политика конфиденциальности",
  "th": "นโยบายความเป็นส่วนตัว",
  "tr": "Gizlilik politikası",
  "nl": "Privacybeleid",
  "pl": "Polityka prywatności",
  "uk": "Політика конфіденційності",
  "bn": "গোপনীয়তা নীতি",
  "fa": "سیاست حفظ حریم خصوصی",
  "ur": "رازداری کی پالیسی",
  "he": "מדיניות פרטיות",
  "sw": "Sera ya faragha",
  "ta": "தனியுரிமைக் கொள்கை"
};

export function privacyPolicyLabel(locale) {
  return labels[webLocale(locale).id] ?? labels.en;
}

// Each locale links to the same public English documents, even before hydration.
const infoLabels = {
  en: ['Support', 'Terms of service'],
  zh: ['联系客服', '服务条款'],
  'zh-hant': ['聯絡客服', '服務條款'],
  fr: ['Assistance', 'Conditions d’utilisation'],
  'es-es': ['Soporte', 'Condiciones de uso'],
  'es-ar': ['Soporte', 'Términos de uso'],
  'pt-pt': ['Apoio', 'Termos de utilização'],
  'pt-br': ['Suporte', 'Termos de uso'],
  vi: ['Hỗ trợ', 'Điều khoản dịch vụ'],
  'fil-ph': ['Suporta', 'Mga tuntunin ng serbisyo'],
  'ms-my': ['Sokongan', 'Terma perkhidmatan'],
  ar: ['الدعم', 'شروط الخدمة'],
  de: ['Support kontaktieren', 'Nutzungsbedingungen'],
  it: ['Assistenza', 'Termini di servizio'],
  ja: ['サポート', '利用規約'],
  ko: ['고객 지원', '이용약관'],
  hi: ['सहायता', 'सेवा की शर्तें'],
  id: ['Dukungan', 'Ketentuan layanan'],
  ru: ['Поддержка', 'Условия использования'],
  th: ['ติดต่อฝ่ายสนับสนุน', 'ข้อกำหนดในการให้บริการ'],
  tr: ['Destek', 'Hizmet şartları'],
  nl: ['Ondersteuning', 'Gebruiksvoorwaarden'],
  pl: ['Pomoc techniczna', 'Warunki korzystania'],
  uk: ['Підтримка', 'Умови користування'],
  bn: ['সহায়তা', 'পরিষেবার শর্তাবলি'],
  fa: ['پشتیبانی', 'شرایط استفاده'],
  ur: ['معاونت', 'سروس کی شرائط'],
  he: ['תמיכה', 'תנאי השימוש'],
  sw: ['Usaidizi', 'Masharti ya huduma'],
  ta: ['ஆதரவு', 'சேவை விதிமுறைகள்'],
};

export function publicInfoLabels(locale) {
  const [support, terms] = infoLabels[webLocale(locale).id] ?? infoLabels.en;
  return [{ path: 'support/', label: support }, { path: 'terms/', label: terms }];
}
