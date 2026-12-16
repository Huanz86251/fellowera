import { webLocale } from '../app/web-locales.js';

const antigravityTokenInstruction = {
  zh: '在 headers.Authorization 中，用已复制的任务令牌替换 {placeholder}。',
  en: 'In headers.Authorization, replace {placeholder} with the copied task token.',
  'zh-hant': '在 headers.Authorization 中，將 {placeholder} 換成已複製的任務權杖。',
  fr: 'Dans headers.Authorization, remplacez {placeholder} par le jeton de tâche copié.',
  'es-es': 'En headers.Authorization, sustituye {placeholder} por el token de tarea copiado.',
  'es-ar': 'En headers.Authorization, reemplazá {placeholder} por el token de tarea que copiaste.',
  'pt-pt': 'Em headers.Authorization, substitua {placeholder} pelo token de tarefa copiado.',
  'pt-br': 'Em headers.Authorization, substitua {placeholder} pelo token da tarefa que você copiou.',
  vi: 'Trong headers.Authorization, thay {placeholder} bằng mã thông báo tác vụ đã sao chép.',
  'fil-ph': 'Sa headers.Authorization, palitan ang {placeholder} ng kinopyang token ng gawain.',
  'ms-my': 'Dalam headers.Authorization, gantikan {placeholder} dengan token tugas yang disalin.',
  ar: "في الحقل ⁦headers.Authorization⁩، استبدل ⁦{placeholder}⁩ برمز المهمة الذي نسخته.",
  de: 'Ersetze {placeholder} in headers.Authorization durch das kopierte Aufgabentoken.',
  it: 'In headers.Authorization, sostituisci {placeholder} con il token dell’attività copiato.',
  ja: 'headers.Authorization の {placeholder} を、コピーしたタスクトークンに置き換えてください。',
  ko: 'headers.Authorization의 {placeholder}를 복사한 작업 토큰으로 바꾸세요.',
  hi: 'headers.Authorization में {placeholder} की जगह कॉपी किया गया कार्य टोकन डालें।',
  id: 'Di headers.Authorization, ganti {placeholder} dengan token tugas yang telah disalin.',
  ru: 'В headers.Authorization замените {placeholder} скопированным токеном задачи.',
  th: 'ใน headers.Authorization ให้แทนที่ {placeholder} ด้วยโทเค็นงานที่คัดลอก',
  tr: 'headers.Authorization içindeki {placeholder} öğesini kopyaladığınız görev belirteciyle değiştirin.',
  nl: 'Vervang {placeholder} in headers.Authorization door het gekopieerde taaktoken.',
  pl: 'W headers.Authorization zastąp {placeholder} skopiowanym tokenem zadania.',
  uk: 'У headers.Authorization замініть {placeholder} скопійованим токеном завдання.',
  bn: 'headers.Authorization-এ {placeholder}-এর জায়গায় কপি করা কাজের টোকেন বসান।',
  fa: "در ⁦headers.Authorization⁩، ⁦{placeholder}⁩ را با توکن کپی‌شدهٔ کار جایگزین کنید.",
  ur: "headers.Authorization میں ⁦{placeholder}⁩ کی جگہ کاپی کیا گیا ٹاسک ٹوکن ڈالیں۔",
  he: 'בשדה headers.Authorization יש להחליף את {placeholder} באסימון המשימה שהועתק.',
  sw: 'Kwenye headers.Authorization, badilisha {placeholder} kwa tokeni ya kazi uliyonakili.',
  ta: 'headers.Authorization இல் {placeholder} என்பதற்குப் பதிலாக நகலெடுத்த பணிக்கான டோக்கனை இடவும்.',
};

export function antigravityTaskTokenHint(locale, placeholder) {
  return antigravityTokenInstruction[webLocale(locale).id].replace('{placeholder}', placeholder);
}
