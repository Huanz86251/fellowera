// Pick a font for the document script independently of the interface
// language. Only the selected project's TeX packages and fonts are fetched.
const starters = [
  ['ar', 'Arabic', 'العربية', 'arabic', 'Arabic', 'Amiri',
    'تقرير بحثي', 'اسم الباحث', 'مقدمة', 'نقارن بين قياسين ونحسب المتوسط الحسابي.'],
  ['fa', 'Persian', 'فارسی', 'farsi', 'Arabic', 'Amiri',
    'گزارش پژوهشی', 'نام نویسنده', 'مقدمه', 'دو اندازه‌گیری را مقایسه می‌کنیم و میانگین آن‌ها را به دست می‌آوریم.'],
  ['he', 'Hebrew', 'עברית', 'hebrew', 'Hebrew', 'Noto Sans Hebrew',
    'דוח מחקר', 'שם המחבר', 'מבוא', 'נשווה בין שתי מדידות ונחשב את הממוצע שלהן.'],
  ['hi', 'Hindi', 'हिन्दी', 'hindi', 'Devanagari', 'Noto Sans Devanagari',
    'शोध रिपोर्ट', 'लेखक का नाम', 'परिचय', 'हम दो मापों की तुलना करते हैं और उनका औसत निकालते हैं।'],
  ['bn', 'Bengali', 'বাংলা', 'bengali', 'Bengali', 'Noto Sans Bengali',
    'গবেষণা প্রতিবেদন', 'লেখকের নাম', 'ভূমিকা', 'আমরা দুটি পরিমাপের তুলনা করি এবং তাদের গড় নির্ণয় করি।'],
  ['th', 'Thai', 'ไทย', 'thai', 'Thai', 'Norasi',
    'รายงานการวิจัย', 'ชื่อผู้เขียน', 'บทนำ', 'เราเปรียบเทียบผลการวัดสองครั้งแล้วหาค่าเฉลี่ย'],
  ['vi', 'Vietnamese', 'Tiếng Việt', 'vietnamese', '', 'Noto Serif',
    'Báo cáo nghiên cứu', 'Tên tác giả', 'Mở đầu', 'Chúng tôi so sánh hai số đo và tính giá trị trung bình.'],
];

export const languageStarters = starters.map(([language, name, localName, main, script, font, title, author, heading, body]) => {
  const cmd = language === 'fa' ? 'persian' : script.toLowerCase();
  const family = script ? '\\newfontfamily\\' + cmd + 'font[Script=' + script + ']{' + font + '}' : '\\setmainfont{' + font + '}';
  const detail = 'Polyglossia · ' + font;
  return { id: 'article-' + language, category: 'language', language, className: 'article', engine: 'lualatex',
    title: [localName, name], detail: [detail, detail], files: String.raw`% !TEX program = lualatex
\documentclass[12pt]{article}
\usepackage{polyglossia}
\setmainlanguage{${main}}
\setotherlanguage{english}
${family}
\title{${title}}
\author{${author}}
\date{}
\begin{document}
\maketitle
\section{${heading}}
${body}
\[
  \bar{x} = \frac{x_1 + x_2}{2}
\]
\end{document}
` };
});
