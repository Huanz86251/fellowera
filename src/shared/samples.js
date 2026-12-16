const locations = [
  ['Larkmere', '湖边慢走', '散步', '沿湖散步', '到茶园看日落', 2, 260, 'A slow walk by the lake', 'Walks', 'Walk by the lake', 'Watch sunset from a tea garden'],
  ['Alderlock', '古城小巷', '散步', '逛一座园林', '沿河找一家面馆', 1, 180, 'Through the old town', 'Walks', 'Visit a garden', 'Find a noodle shop by the canal'],
  ['Pebblewing Bay', '海边两日', '看海', '去沙滩等日出', '坐一段轮渡', 2, 320, 'Two days by the sea', 'Seaside', 'Watch sunrise on the beach', 'Take a ferry'],
  ['Fernwick', '公园茶馆', '美食', '公园里喝茶', '去夜市吃小吃', 2, 240, 'Tea in the park', 'Food', 'Drink tea in the park', 'Find snacks at a night market'],
  ['Stonebell Crossing', '城墙与书店', '散步', '走一段城墙', '挑一本旧书', 1, 150, 'City walls and bookstores', 'Walks', 'Walk along the old wall', 'Pick out a used book'],
  ['Windglass Harbor', '沿海骑车', '看海', '海岸线骑行', '在码头看船', 2, 290, 'Cycling along the coast', 'Seaside', 'Cycle along the shoreline', 'Watch boats at the harbor'],
  ['Maplewell', '早茶半日', '美食', '吃一顿早茶', '逛市场', 1, 170, 'A morning of dim sum', 'Food', 'Have dim sum', 'Browse a market'],
  ['Silverreed Bend', '美术馆周末', '展览', '看两场小展', '在河边喝咖啡', 2, 360, 'A weekend at the gallery', 'Art', 'See two small exhibits', 'Have coffee by the river'],
];

function trips(locale) {
  return locations.map(([city, title, category, first, second, days, cost, enTitle, enCategory, enFirst, enSecond]) =>
    locale === 'zh' ? {
      城市: city, 行程: { 上午: first, 下午: second }, 预算: { 总额: cost, 交通: 60, 餐饮: cost - 60 }, 天数: days, 标题: city + ' · ' + title,
      分类: category, 清单: [{ 物品: '水杯', 数量: 1 }, { 物品: '地图', 数量: 1 }],
    } : {
      city, plan: { morning: enFirst, afternoon: enSecond }, budget: { total: cost, travel: 60, meals: cost - 60 }, days,
      title: city + ' · ' + enTitle, category: enCategory, packing: [{ item: 'Water bottle', count: 1 }, { item: 'Map', count: 1 }],
    });
}

export function weekendExportExample(language) {
  const [days, field, budget, total] = language === 'zh' ? ['天数', '城市', '预算', '总额'] : ['days', 'city', 'budget', 'total'];
  const pointer = '/' + budget + '/' + total;
  const routes = trips(language);
  const isDayTrip = (route) => route[days] === 1;
  const location = '#' + (routes.findIndex(isDayTrip) + 1) + pointer;
  const rows = routes.filter(isDayTrip).map((route) => [route[field], route[budget][total]]);
  return { days, field, location, pointer, rows };
}

const jsonLines = (rows, filename) => new File([rows.map((row) => JSON.stringify(row)).join('\n') + '\n'], filename);

function plants(locale) {
  const chinese = { 植物: '薄荷', 养护: { 浇水: '见干见湿', 光照: '早晨的散射光' },
    观察: [{ 日期: '4 月 12 日', 记录: '长出了两片新叶' }, { 日期: '4 月 18 日', 记录: '换到了窗边' }], 参考: 'https://www.rhs.org.uk/herbs/mint/grow-your-own' };
  const english = { plant: 'Mint', care: { watering: 'Water when the topsoil dries', light: 'Indirect morning sun' },
    observations: [{ date: 'April 12', note: 'Two new leaves' }, { date: 'April 18', note: 'Moved to the window' }], reference: 'https://www.rhs.org.uk/herbs/mint/grow-your-own' };
  return new File([JSON.stringify(locale === 'zh' ? chinese : english, null, 2)], locale === 'zh' ? '薄荷养护.json' : 'mint-journal.json');
}

function chats(locale) {
  const zh = [
    ['窗边的光线', '薄荷放在窗边合适吗？', '早晨有散射光的窗边可以试试，留意叶片有没有晒伤。'],
    ['周末路线', '可以给我两天的散步路线吗？', '第一天走湖边，第二天留给公园和附近的书店。'],
    ['读书笔记', '怎么给一本书写简短笔记？', '先用一句话概括内容，再留下一段你最想记住的文字。'],
  ];
  const en = [
    ['Light by the window', 'Can I keep mint by a window?', 'Try a window with indirect morning light and watch the leaves for signs of sunburn.'],
    ['Weekend walks', 'Can you outline two days of walks?', 'Spend the first day along the lake. Leave the park and a bookstore for day two.'],
    ['Reading notes', 'How can I write short notes about a book?', 'Sum it up in one sentence, then save a passage you will want to remember.'],
  ];
  return jsonLines((locale === 'zh' ? zh : en).map(([title, question, answer]) => ({
    title, messages: [{ role: 'user', content: question }, { role: 'assistant', content: answer }],
  })), locale === 'zh' ? '对话样例.jsonl' : 'conversation-samples.jsonl');
}

function samplePdf() {
  const lines = [
    ['Reading field notes', 'A short guide to inspecting a local document.', '1. Open a PDF from your computer.', '2. Switch between Pages and Reading view.', '3. Search the text or open a section in the outline.'],
    ['Reading the source', 'Use the original page to check figures and layout.', 'Reading view extracts selectable text for easier reading.', 'For image-only pages, use on-device text recognition.', 'You can copy text or download a plain-text copy.'],
  ];
  const content = lines.map(([title, subtitle, ...body]) =>
    'BT /F1 30 Tf 0.1 0.20 0.17 rg 62 700 Td (' + title + ') Tj /F1 13 Tf 0 -36 Td (' + subtitle + ') Tj /F1 15 Tf ' +
    body.map((line) => '0 -38 Td (' + line + ') Tj').join(' ') + ' ET\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...content.map((text) => '<< /Length ' + text.length + ' >>\nstream\n' + text + 'endstream'),
    '<< /Type /Outlines /First 9 0 R /Last 10 0 R /Count 2 >>',
    '<< /Title (Reading field notes) /Parent 8 0 R /Next 10 0 R /Dest [3 0 R /Fit] >>',
    '<< /Title (Reading the source) /Parent 8 0 R /Prev 9 0 R /Dest [4 0 R /Fit] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const positions = [0];
  objects.forEach((object, index) => {
    positions.push(pdf.length);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  });
  const offset = pdf.length;
  pdf += 'xref\n0 ' + positions.length + '\n0000000000 65535 f \n' +
    positions.slice(1).map((byte) => String(byte).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + positions.length + ' /Root 1 0 R >>\nstartxref\n' + offset + '\n%%EOF\n';
  return new File([pdf], 'reading-field-notes.pdf', { type: 'application/pdf' });
}

async function samplePdfTable(locale, { printTable }) {
  const zh = locale === 'zh';
  const rows = zh ? [['货号', '物品', '数量'], ['00017', '扁柏', '12'], ['00029', '紫杉', '9']] :
    [['Code', 'Item', 'Quantity'], ['00017', 'Cedar', '12'], ['00029', 'Yew', '9']];
  const { blob } = await printTable({ rows, header: true });
  return new File([blob], zh ? '库存表格.pdf' : 'stock-table.pdf', { type: blob.type });
}

async function sampleWorkbook(locale, { stringCell, write }) {
  const zh = locale === 'zh';
  const name = zh ? '库存工作簿.xlsx' : 'inventory-demo.xlsx';
  const items = zh ? ['蓝色铁盒', '铜挂钩'] : ['Blue tin', 'Copper hook'];
  const number = (value) => ({ type: 'n', raw: String(value) });
  const sheets = [{
    sheetName: zh ? '库存' : 'Inventory', width: 3,
    rows: [
      (zh ? ['物品', '数量', '货号'] : ['Item', 'Quantity', 'Code']).map(stringCell),
      [stringCell(items[0]), number(12), stringCell('00017')],
      [stringCell(items[1]), number(9), stringCell('00029')],
      ...Array.from({ length: 30 }, (_, index) => [
        stringCell(items[index % items.length] + ' ' + (index + 3)),
        number(2 + (index * 7) % 36),
        stringCell(String(101 + index).padStart(5, '0')),
      ]),
    ],
  }, {
    sheetName: zh ? '补货' : 'Restocks', width: 3,
    rows: [
      (zh ? ['物品', '补货量', '区域'] : ['Item', 'Reorder', 'Location']).map(stringCell),
      [stringCell(items[0]), number(4), stringCell('Larkmere')],
      [stringCell(items[1]), number(3), stringCell('Alderlock')],
    ],
  }];
  const { blob } = await write({ name, sheets });
  return new File([blob], name, { type: blob.type });
}

export const excelCsvExample = {
  id: 'orders', mode: 'workbook', zh: '订单', en: 'Orders',
  async create(locale, { stringCell, write }) {
    const zh = locale === 'zh';
    const name = zh ? '订单.xlsx' : 'orders.xlsx';
    const { blob } = await write({ name, sheets: [{
      sheetName: zh ? '订单' : 'Orders', width: 2, columnFormats: ['00000', 'dd/mm/yyyy'],
      rows: [
        (zh ? ['编号', '送达日期'] : ['Reference', 'Delivery']).map(stringCell),
        [{ type: 'n', raw: '17' }, { type: 'n', raw: '46350' }],
      ],
    }] });
    return new File([blob], name, { type: blob.type });
  },
};

export const samples = [
  { id: 'weekend', mode: 'lines', zh: '周末路线', en: 'Weekend plans', create: (locale) => jsonLines(trips(locale), locale === 'zh' ? '周末路线.jsonl' : 'weekend-plans.jsonl') },
  { id: 'plant', mode: 'json', zh: '薄荷养护', en: 'Mint journal', create: plants },
  { id: 'chat', mode: 'lines', zh: '对话记录', en: 'Conversations', create: chats },
  { id: 'pdf', mode: 'pdf', action: 'edit', zh: '两页阅读说明', en: 'Field notes', create: samplePdf },
  { id: 'pdf-table', mode: 'pdf', action: 'table-extract', zh: '库存表格', en: 'Stock table', create: samplePdfTable },
  { id: 'workbook', mode: 'workbook', fileFormat: 'CSV', zh: '库存清单', en: 'Stock list', create: (locale) => new File([
    locale === 'zh' ? '\uFEFF物品,数量,货号,区域\r\n扁柏,12,0017,北区\r\n红豆杉,9,0029,南区\r\n绣球,28,0034,北区\r\n' :
      'Item,Quantity,Code,Location\r\nCedar,12,0017,North\r\nYew,9,0029,South\r\nHydrangea,28,0034,North\r\n',
  ], locale === 'zh' ? '库存清单.csv' : 'stock-list.csv', { type: 'text/csv' }) },
  { id: 'excel', mode: 'workbook', fileFormat: 'XLSX', zh: '库存工作簿', en: 'Inventory workbook', create: sampleWorkbook },
];
