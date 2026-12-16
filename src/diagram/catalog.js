import { ovalPath } from '../shared/ink.js';
import { catalogBounds, contourIntersections, contourSpans, pathCommands } from './paths.js';

export const shapeGroups = [
  ['frames', '边框', 'Frames'], ['office', '办公图标', 'Office icons'],
  ['basic', '基础', 'Basic'], ['flow', '流程图', 'Flowchart'], ['arrows', '箭头', 'Arrows'],
  ['systems', '系统与数据', 'Systems & data'], ['marks', '标记', 'Marks'],
];

const polygon = (points) => `M ${points.map((point) => point.join(' ')).join(' L ')} Z`;
const oval = (x = 50, y = 50, rx = 50, ry = 50) => ovalPath(x, y, rx, ry);
const regular = (count, inner = 1) => {
  const length = inner === 1 ? count : count * 2;
  const points = Array.from({ length }, (_, i) => {
    const angle = i * 2 * Math.PI / length - Math.PI / 2;
    const radius = i % 2 ? inner : 1;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return polygon(points.map(([x, y]) => [
    Math.round((x - Math.min(...xs)) * 1000 / (Math.max(...xs) - Math.min(...xs))) / 10,
    Math.round((y - Math.min(...ys)) * 1000 / (Math.max(...ys) - Math.min(...ys))) / 10,
  ]));
};

const rectangle = 'M 0 0 L 100 0 L 100 100 L 0 100 Z';
const rounded = 'M 16 0 L 84 0 C 94 0 100 8 100 20 L 100 80 C 100 92 94 100 84 100 L 16 100 C 6 100 0 92 0 80 L 0 20 C 0 8 6 0 16 0 Z';
const pill = 'M 26 0 L 74 0 C 108 0 108 100 74 100 L 26 100 C -8 100 -8 0 26 0 Z';
const document = 'M 0 0 L 100 0 L 100 81 C 67 53 36 122 0 91 Z';
const cylinder = 'M 0 16 C 0 -5 100 -5 100 16 L 100 84 C 100 105 0 105 0 84 Z';
const cloud = 'M 20 93 C -4 93 -7 43 15 39 C 14 19 35 10 46 22 C 56 -8 89 6 87 37 C 108 44 104 93 83 93 Z';
const arrow = [[0, 32], [64, 32], [64, 0], [100, 50], [64, 100], [64, 68], [0, 68]];
const bend = [[0, 69], [46, 69], [46, 34], [22, 34], [61, 0], [100, 34], [77, 34], [77, 100], [0, 100]];
const directions = {
  right: ([x, y]) => [x, y], left: ([x, y]) => [100 - x, y], up: ([x, y]) => [y, 100 - x], down: ([x, y]) => [100 - y, x],
  mirrorVertical: ([x, y]) => [x, 100 - y],
};
const turning = (points, direction) => polygon(points.map(directions[direction]));

// Normalized original outlines. The second path contains interior details or open strokes.
const groups = {
  basic: [
    ['rectangle', '矩形', 'Rectangle', rectangle, '', 'rectangle'],
    ['rounded', '圆角矩形', 'Rounded rectangle', rounded, '', 'rectangle;rounded=1;arcSize=22'],
    ['ellipse', '圆形 / 椭圆', 'Circle / ellipse', oval(), '', 'ellipse', 1],
    ['pill', '胶囊', 'Capsule', pill, '', 'rectangle;rounded=1;arcSize=100', 2.1],
    ['diamond', '菱形', 'Diamond', 'M 50 0 L 100 50 L 50 100 L 0 50 Z', '', 'rhombus'],
    ['triangle', '三角形', 'Triangle', 'M 50 0 L 100 100 L 0 100 Z', '', 'triangle;direction=north', 1.15],
    ['triangle-down', '倒三角', 'Inverted triangle', 'M 0 0 L 100 0 L 50 100 Z', '', 'triangle;direction=south', 1.15],
    ['right-triangle', '直角三角形', 'Right triangle', 'M 0 0 L 100 100 L 0 100 Z', '', '', 1],
    ['trapezoid', '梯形', 'Trapezoid', 'M 23 0 L 77 0 L 100 100 L 0 100 Z'],
    ['parallelogram', '平行四边形', 'Parallelogram', 'M 23 0 L 100 0 L 77 100 L 0 100 Z', '', 'parallelogram'],
    ['parallelogram-left', '左斜平行四边形', 'Left-leaning parallelogram', 'M 0 0 L 77 0 L 100 100 L 23 100 Z'],
    ['trapezoid-inverted', '倒梯形', 'Inverted trapezoid', 'M 0 0 L 100 0 L 77 100 L 23 100 Z'],
    ['pentagon', '五边形', 'Pentagon', regular(5), '', '', 1],
    ['hexagon', '六边形', 'Hexagon', 'M 21 0 L 79 0 L 100 50 L 79 100 L 21 100 L 0 50 Z', '', 'hexagon'],
    ['heptagon', '七边形', 'Heptagon', regular(7), '', '', 1],
    ['octagon', '八边形', 'Octagon', regular(8), '', '', 1],
    ['decagon', '十边形', 'Decagon', regular(10), '', '', 1],
    ['cross', '十字形', 'Cross', 'M 35 0 L 65 0 L 65 35 L 100 35 L 100 65 L 65 65 L 65 100 L 35 100 L 35 65 L 0 65 L 0 35 L 35 35 Z', '', '', 1],
    ['star', '五角星', 'Five-point star', regular(5, .45), '', '', 1],
    ['spark', '四角星', 'Four-point star', regular(4, .32), '', '', 1],
    ['burst', '十二角爆炸形', 'Twelve-point burst', regular(12, .63), '', '', 1],
    ['heart', '心形', 'Heart', 'M 50 100 C 34 81 0 59 0 30 C 0 3 35 -9 50 18 C 67 -9 100 3 100 30 C 100 59 66 81 50 100 Z', '', '', 1],
    ['crescent', '月牙', 'Crescent', 'M 94 7 C 35 -24 -9 22 5 63 C 17 100 58 114 95 89 C 54 94 36 69 41 41 C 45 22 62 9 94 7 Z', '', '', 1],
    ['ring', '圆环', 'Ring', `${oval()} M 76 50 C 76 36 64 24 50 24 C 36 24 24 36 24 50 C 24 64 36 76 50 76 C 64 76 76 64 76 50 Z`, '', '', 1],
    ['semicircle', '半圆', 'Semicircle', 'M 0 100 C 0 -33 100 -33 100 100 Z', '', '', 2],
    ['teardrop', '水滴', 'Teardrop', 'M 50 0 C 58 21 94 49 94 71 C 94 109 6 109 6 71 C 6 49 42 21 50 0 Z', '', '', .8],
    ['pie', '缺角圆', 'Pie wedge', 'M 50 50 L 50 0 C 116 0 116 100 50 100 C 22 100 0 78 0 50 Z', '', '', 1],
    ['arch', '拱门', 'Arch', 'M 0 100 L 0 49 C 0 -16 100 -16 100 49 L 100 100 Z', '', '', 1],
  ],
  frames: [
    ['frame', '内外双框', 'Inset frame', rectangle, 'M 14 14 L 86 14 L 86 86 L 14 86 Z'],
    ['double-circle', '双线圆', 'Double circle', oval(), oval(50, 50, 42, 42), 'doubleEllipse', 1],
    ['bevel', '切角框', 'Cut corner box', 'M 12 0 L 88 0 L 100 18 L 100 82 L 88 100 L 12 100 L 0 82 L 0 18 Z'],
    ['frame-rounded-inset', '圆角双框', 'Rounded inset frame', rounded,
      'M 22 12 L 78 12 C 85 12 89 18 89 26 L 89 74 C 89 82 85 88 78 88 L 22 88 C 15 88 11 82 11 74 L 11 26 C 11 18 15 12 22 12 Z'],
    ['frame-header', '标题栏框', 'Header frame', rounded, 'M 0 25 L 100 25', '', 1.8],
    ['frame-sideband', '侧栏框', 'Sidebar frame', rounded, 'M 19 0 L 19 100', '', 1.6],
    ['frame-tabbed', '标签页框', 'Tabbed frame', 'M 0 0 L 39 0 L 48 20 L 100 20 L 100 100 L 0 100 Z', 'M 0 20 L 48 20', '', 1.8],
    ['frame-ticket', '票券框', 'Ticket frame',
      'M 0 0 L 100 0 L 100 35 C 83 35 83 65 100 65 L 100 100 L 0 100 L 0 65 C 17 65 17 35 0 35 Z', '', '', 2],
    ['frame-corners', '四角框', 'Corner frame', '', 'M 0 26 L 0 0 L 23 0 M 77 0 L 100 0 L 100 26 M 100 74 L 100 100 L 77 100 M 23 100 L 0 100 L 0 74'],
    ['frame-caption', '带图注的边框', 'Caption frame', rectangle, 'M 0 79 L 100 79', '', 1.65],
  ],
  office: [
    ['office-checklist', '核对清单', 'Checklist', rounded,
      'M 13 23 L 20 30 L 34 14 M 44 23 L 85 23 M 13 51 L 20 58 L 34 42 M 44 51 L 85 51 M 13 79 L 20 86 L 34 70 M 44 79 L 85 79', '', 1],
    ['office-receipt', '收据', 'Receipt', 'M 0 0 L 100 0 L 100 100 L 87 89 L 75 100 L 62 89 L 50 100 L 37 89 L 25 100 L 12 89 L 0 100 Z',
      'M 20 22 L 61 22 M 20 39 L 44 39 M 70 39 L 82 39 M 20 55 L 52 55 M 70 55 L 82 55 M 20 75 L 82 75', '', .77],
    ['office-invoice', '发票', 'Invoice', 'M 0 0 L 72 0 L 100 23 L 100 100 L 0 100 Z',
      'M 72 0 L 72 23 L 100 23 M 13 25 L 49 25 M 13 40 L 87 40 L 87 72 L 13 72 Z M 60 40 L 60 72 M 13 56 L 87 56 M 57 85 L 87 85', '', .8],
    ['office-table', '表格', 'Spreadsheet grid', rectangle,
      'M 0 24 L 100 24 M 0 49 L 100 49 M 0 74 L 100 74 M 25 24 L 25 100 M 63 24 L 63 100', '', 1.3],
    ['office-photo', '照片占位', 'Picture placeholder', rounded,
      `${oval(71, 29, 9, 9)} M 9 77 L 36 43 L 55 66 L 73 53 L 91 77`, '', 1.3],
    ['office-stamp', '审批印章', 'Approval stamp',
      'M 30 58 C 19 45 24 33 35 25 C 33 -8 67 -8 65 25 C 76 33 81 45 70 58 L 90 58 C 96 58 100 63 100 69 L 100 100 L 0 100 L 0 69 C 0 63 4 58 10 58 Z',
      'M 0 79 L 100 79', '', 1],
    ['office-clip', '回形针', 'Paperclip', '',
      'M 26 52 L 26 24 C 26 -6 84 -6 84 24 L 84 68 C 84 109 10 109 10 68 L 10 25 M 26 52 L 26 68 C 26 92 68 92 68 68 L 68 25 C 68 8 43 8 43 25 L 43 65', '', .75],
    ['office-board', '任务看板', 'Task board', rounded,
      'M 0 23 L 100 23 M 34 23 L 34 100 M 66 23 L 66 100 M 9 35 L 24 35 L 24 56 L 9 56 Z M 44 35 L 57 35 L 57 56 L 44 56 Z M 9 66 L 24 66 L 24 87 L 9 87 Z M 75 35 L 91 35 L 91 56 L 75 56 Z', '', 1.45],
  ],
  flow: [
    ['terminator', '开始 / 结束', 'Start / end', 'M 12 0 L 88 0 C 104 0 104 100 88 100 L 12 100 C -4 100 -4 0 12 0 Z', '', 'rectangle;rounded=1;arcSize=100', 2.4],
    ['bpmn-exclusive', '排他网关', 'Exclusive gateway', 'M 50 0 L 100 50 L 50 100 L 0 50 Z', 'M 35 35 L 65 65 M 65 35 L 35 65', '', 1],
    ['bpmn-parallel', '并行网关', 'Parallel gateway', 'M 50 0 L 100 50 L 50 100 L 0 50 Z', 'M 31 50 L 69 50 M 50 31 L 50 69', '', 1],
    ['bpmn-inclusive', '包容网关', 'Inclusive gateway', 'M 50 0 L 100 50 L 50 100 L 0 50 Z', oval(50, 50, 20, 20), '', 1],
    ['predefined', '预定义过程', 'Predefined process', rectangle, 'M 13 0 L 13 100 M 87 0 L 87 100', 'process'],
    ['storage', '内部存储', 'Internal storage', rectangle, 'M 0 18 L 100 18 M 17 0 L 17 100', 'internalStorage'],
    ['document', '文档', 'Document', document, '', 'document'],
    ['multi-document', '多份文档', 'Multiple documents', 'M 0 23 L 15 23 L 15 12 L 29 12 L 29 0 L 100 0 L 100 62 C 95 54 86 56 85 60 L 85 73 C 80 65 71 70 70 74 L 70 84 C 46 68 21 112 0 92 Z', 'M 15 23 L 70 23 L 70 74 M 29 12 L 85 12 L 85 60'],
    ['database', '数据库', 'Database', cylinder, 'M 0 16 C 0 38 100 38 100 16', 'cylinder3;size=15'],
    ['direct-data', '直接存取', 'Direct access storage', 'M 19 0 L 81 0 C 106 0 106 100 81 100 L 19 100 C -6 100 -6 0 19 0 Z', 'M 81 0 C 56 0 56 100 81 100'],
    ['stored-data', '存储数据', 'Stored data', 'M 18 0 L 100 0 C 77 26 77 74 100 100 L 18 100 C -6 100 -6 0 18 0 Z'],
    ['manual-input', '手动输入', 'Manual input', 'M 0 27 L 100 0 L 100 100 L 0 100 Z'],
    ['manual-operation', '手动操作', 'Manual operation', 'M 0 0 L 100 0 L 81 100 L 19 100 Z'],
    ['preparation', '准备', 'Preparation', 'M 15 0 L 85 0 L 100 50 L 85 100 L 15 100 L 0 50 Z'],
    ['delay', '延时', 'Delay', 'M 0 0 L 61 0 C 113 0 113 100 61 100 L 0 100 Z'],
    ['asymmetric', '凹入旗形', 'Notched flag', 'M 0 0 L 100 0 L 100 100 L 0 100 L 23 50 Z'],
    ['display', '显示', 'Display', 'M 0 50 L 26 0 L 74 0 C 108 0 108 100 74 100 L 26 100 Z'],
    ['off-page', '跨页连接', 'Off-page connector', 'M 0 0 L 100 0 L 100 58 L 50 100 L 0 58 Z', '', '', 1],
    ['merge', '合并', 'Merge', 'M 8 0 L 92 0 L 50 100 Z', 'M 25 40 L 75 40', '', 1],
    ['extract', '提取', 'Extract', 'M 50 0 L 92 100 L 8 100 Z', 'M 25 63 L 75 63', '', 1],
    ['sort', '排序', 'Sort', 'M 50 0 L 100 50 L 50 100 L 0 50 Z', 'M 0 50 L 100 50', '', 1],
    ['collate', '配对归整', 'Collate', 'M 0 0 L 100 0 L 50 50 L 100 100 L 0 100 L 50 50 Z', '', '', 1],
    ['tape', '纸带', 'Paper tape', 'M 0 18 C 28 -22 68 42 100 5 L 100 82 C 72 122 32 58 0 95 Z'],
    ['reel', '磁带卷', 'Tape reel', `${oval(45, 48, 44, 44)}`, 'M 45 92 L 100 92', '', 1],
    ['junction', '汇合节点', 'Summing junction', oval(), 'M 15 15 L 85 85 M 85 15 L 15 85', '', 1],
    ['or-junction', '或节点', 'Or junction', oval(), 'M 50 0 L 50 100 M 0 50 L 100 50', '', 1],
    ['loop-limit', '循环限制', 'Loop limit', 'M 0 100 L 0 29 L 20 0 L 80 0 L 100 29 L 100 100 Z', 'M 0 38 L 100 38'],
    ['card', '穿孔卡片', 'Punched card', 'M 0 25 L 23 0 L 100 0 L 100 100 L 0 100 Z', 'M 23 18 L 85 18'],
    ['swimlane', '泳道容器', 'Swimlane', rectangle, 'M 0 25 L 100 25 M 50 25 L 50 100', '', 1.9],
  ],
  arrows: [
    ['block-right', '粗右箭头', 'Block right arrow', turning(arrow, 'right')],
    ['block-left', '粗左箭头', 'Block left arrow', turning(arrow, 'left')],
    ['block-up', '粗上箭头', 'Block up arrow', turning(arrow, 'up'), '', '', .65],
    ['block-down', '粗下箭头', 'Block down arrow', turning(arrow, 'down'), '', '', .65],
    ['double-horizontal', '左右双向箭头', 'Left–right arrow', 'M 0 50 L 25 0 L 25 31 L 75 31 L 75 0 L 100 50 L 75 100 L 75 69 L 25 69 L 25 100 Z'],
    ['double-vertical', '上下双向箭头', 'Up–down arrow', turning([[0, 50], [25, 0], [25, 31], [75, 31], [75, 0], [100, 50], [75, 100], [75, 69], [25, 69], [25, 100]], 'up'), '', '', .65],
    ['quad-arrow', '四向箭头', 'Four-way arrow', 'M 50 0 L 68 19 L 58 19 L 58 42 L 81 42 L 81 32 L 100 50 L 81 68 L 81 58 L 58 58 L 58 81 L 68 81 L 50 100 L 32 81 L 42 81 L 42 58 L 19 58 L 19 68 L 0 50 L 19 32 L 19 42 L 42 42 L 42 19 L 32 19 Z', '', '', 1],
    ['bend-up', '向上转弯', 'Upward turn', turning(bend, 'right'), '', '', 1],
    ['bend-left', '向左转弯', 'Leftward turn', turning(bend, 'up'), '', '', 1],
    ['bend-down', '向下转弯', 'Downward turn', turning(bend, 'mirrorVertical'), '', '', 1],
    ['u-turn', '掉头箭头', 'U-turn arrow', 'M 0 94 L 0 37 C 0 -12 80 -12 80 37 L 80 49 L 100 49 L 68 86 L 36 49 L 56 49 L 56 37 C 56 17 24 17 24 37 L 24 94 Z', '', '', 1],
    ['fork', '分流箭头', 'Fork arrow', 'M 39 100 L 39 70 L 17 49 L 10 61 L 0 20 L 38 24 L 30 36 L 50 55 L 70 36 L 62 24 L 100 20 L 90 61 L 83 49 L 61 70 L 61 100 Z', '', '', 1],
    ['merge-arrow', '汇流箭头', 'Merge arrow', 'M 0 78 L 20 55 L 39 55 L 39 35 L 23 35 L 50 0 L 77 35 L 61 35 L 61 55 L 80 55 L 100 78 L 79 100 L 67 84 L 33 84 L 21 100 Z', '', '', 1],
    ['curve-turn', '弧形转向', 'Curved arrow', 'M 0 93 C 0 34 44 25 68 28 L 68 0 L 100 51 L 68 100 L 68 73 C 41 71 16 74 0 93 Z'],
    ['cycle-arrow', '环形箭头', 'Circular arrow', 'M 92 69 C 77 109 21 107 5 70 C -13 26 21 -4 63 6 L 66 0 L 100 28 L 63 44 L 63 28 C 34 19 14 43 27 66 C 38 84 67 81 75 62 Z', '', '', 1],
    ['chevron', '尖括箭头', 'Chevron', 'M 0 0 L 66 0 L 100 50 L 66 100 L 0 100 L 34 50 Z'],
    ['notched-arrow', '凹尾箭头', 'Notched arrow', 'M 0 21 L 61 21 L 61 0 L 100 50 L 61 100 L 61 79 L 0 79 L 17 50 Z'],
    ['ribbon-arrow', '分段箭尾', 'Segmented arrow', 'M 28 27 L 69 27 L 69 0 L 100 50 L 69 100 L 69 73 L 28 73 Z M 0 27 L 10 27 L 10 73 L 0 73 Z M 15 27 L 23 27 L 23 73 L 15 73 Z'],
    ['thin-arrow', '细长箭头', 'Long arrow', 'M 0 44 L 80 44 L 80 20 L 100 50 L 80 80 L 80 56 L 0 56 Z', '', '', 2.3],
    ['diagonal-arrow', '斜向箭头', 'Diagonal arrow', 'M 0 82 L 57 25 L 39 7 L 98 2 L 93 61 L 75 43 L 18 100 Z', '', '', 1],
    ['exchange', '交换箭头', 'Exchange arrows', 'M 0 29 L 74 29 L 74 7 L 100 39 L 74 68 L 74 48 L 0 48 Z M 100 53 L 26 53 L 26 32 L 0 63 L 26 94 L 26 72 L 100 72 Z'],
    ['expand-arrow', '展开箭头', 'Expand arrows', 'M 0 0 L 44 0 L 31 13 L 56 38 L 38 56 L 13 31 L 0 44 Z M 100 100 L 56 100 L 69 87 L 44 62 L 62 44 L 87 69 L 100 56 Z', '', '', 1],
  ],
  systems: [
    ['cloud', '云', 'Cloud', cloud, '', 'cloud'],
    ['server', '服务器', 'Server rack', rounded, 'M 0 33 L 100 33 M 0 66 L 100 66 M 18 17 L 28 17 M 18 50 L 28 50 M 18 83 L 28 83 M 55 17 L 83 17 M 55 50 L 83 50 M 55 83 L 83 83', '', .82],
    ['stack', '存储堆栈', 'Storage stack', cylinder, 'M 0 16 C 0 36 100 36 100 16 M 0 38 C 0 58 100 58 100 38 M 0 59 C 0 79 100 79 100 59'],
    ['monitor', '显示器', 'Monitor', 'M 0 0 L 100 0 L 100 74 L 0 74 Z', 'M 50 74 L 50 99 M 30 99 L 70 99 M 15 60 L 85 60'],
    ['laptop', '笔记本', 'Laptop', 'M 12 0 L 88 0 L 88 73 L 100 91 L 100 100 L 0 100 L 0 91 L 12 73 Z', 'M 12 73 L 88 73 M 34 90 L 66 90'],
    ['phone', '手机', 'Phone', rounded, 'M 0 15 L 100 15 M 0 82 L 100 82 M 42 91 L 58 91', '', .57],
    ['tablet', '平板', 'Tablet', 'M 8 0 L 92 0 C 98 0 100 5 100 11 L 100 89 C 100 95 98 100 92 100 L 8 100 C 2 100 0 95 0 89 L 0 11 C 0 5 2 0 8 0 Z', 'M 9 10 L 91 10 L 91 85 L 9 85 Z M 46 93 L 54 93', '', 1.25],
    ['folder', '文件夹', 'Folder', 'M 0 7 L 38 7 L 48 25 L 100 25 L 100 100 L 0 100 Z', 'M 0 41 L 100 41'],
    ['file', '带折角的文件', 'Folded file', 'M 0 0 L 71 0 L 100 28 L 100 100 L 0 100 Z', 'M 71 0 L 71 28 L 100 28 M 20 49 L 80 49 M 20 64 L 80 64 M 20 79 L 66 79', '', .76],
    ['envelope', '邮件', 'Envelope', rectangle, 'M 0 2 L 50 56 L 100 2 M 0 98 L 34 39 M 100 98 L 66 39'],
    ['package', '包裹', 'Package', 'M 50 0 L 100 24 L 100 76 L 50 100 L 0 76 L 0 24 Z', 'M 0 24 L 50 50 L 100 24 M 50 50 L 50 100 M 29 10 L 77 36 L 77 55', '', 1],
    ['gear', '齿轮', 'Gear', 'M 39 0 L 61 0 L 65 13 L 73 17 L 87 13 L 100 32 L 89 42 L 89 56 L 100 66 L 87 87 L 73 82 L 65 87 L 61 100 L 39 100 L 35 87 L 27 82 L 13 87 L 0 66 L 11 56 L 11 42 L 0 32 L 13 13 L 27 17 L 35 13 Z', oval(50, 50, 18, 18), '', 1],
    ['chip', '芯片', 'Chip', 'M 16 16 L 84 16 L 84 84 L 16 84 Z', 'M 30 0 L 30 16 M 50 0 L 50 16 M 70 0 L 70 16 M 30 84 L 30 100 M 50 84 L 50 100 M 70 84 L 70 100 M 0 30 L 16 30 M 0 50 L 16 50 M 0 70 L 16 70 M 84 30 L 100 30 M 84 50 L 100 50 M 84 70 L 100 70', '', 1],
    ['router', '路由器', 'Router', 'M 0 53 L 100 53 L 100 100 L 0 100 Z', 'M 20 53 L 20 10 M 80 53 L 80 10 M 14 77 L 26 77 M 34 77 L 46 77 M 54 77 L 66 77'],
    ['wifi', '无线网络', 'Wi-Fi', '', 'M 0 30 C 25 -8 75 -8 100 30 M 17 50 C 36 21 64 21 83 50 M 33 70 C 42 54 58 54 67 70 M 49 88 L 51 88', '', 1],
    ['network', '网络节点', 'Network mesh', '', `M 50 22 L 17 79 L 83 79 Z ${oval(50, 12, 10, 10)} ${oval(11, 86, 10, 10)} ${oval(89, 86, 10, 10)}`, '', 1],
    ['antenna', '天线', 'Antenna', '', 'M 50 94 L 50 48 M 24 94 L 76 94 M 33 44 C 23 32 23 19 33 9 M 67 44 C 77 32 77 19 67 9 M 18 56 C 1 41 1 13 18 0 M 82 56 C 99 41 99 13 82 0 M 49 32 L 51 32', '', 1],
    ['disk', '磁盘', 'Disk', 'M 0 0 L 81 0 L 100 20 L 100 100 L 0 100 Z', 'M 23 0 L 23 31 L 73 31 L 73 0 M 18 100 L 18 60 L 82 60 L 82 100', '', 1],
    ['terminal', '终端', 'Terminal window', rounded, 'M 0 23 L 100 23 M 19 46 L 36 59 L 19 72 M 46 72 L 68 72'],
    ['lock', '锁', 'Lock', 'M 8 43 L 92 43 L 92 100 L 8 100 Z', 'M 25 43 L 25 24 C 25 -5 75 -5 75 24 L 75 43 M 50 64 L 50 82', '', .82],
    ['shield', '盾牌', 'Shield', 'M 50 0 L 100 16 L 95 57 C 91 78 72 92 50 100 C 28 92 9 78 5 57 L 0 16 Z', 'M 28 51 L 43 66 L 73 35', '', .88],
    ['person', '人员', 'Person', oval(50, 22, 19, 20), 'M 8 98 C 8 49 92 49 92 98 Z', '', .84],
    ['people', '双人团队', 'Team', oval(34, 22, 16, 17), `${oval(72, 28, 13, 14)} M 0 97 C 0 53 67 53 67 97 Z M 66 68 C 85 59 100 76 100 90 L 72 90`, '', 1.2],
    ['plug', '插头', 'Plug', 'M 18 28 L 82 28 L 82 53 C 82 87 18 87 18 53 Z', 'M 32 0 L 32 28 M 68 0 L 68 28 M 50 78 L 50 100', '', .85],
    ['flask', '实验烧瓶', 'Lab flask', 'M 31 0 L 69 0 L 69 49 L 98 89 C 105 103 -5 103 2 89 L 31 49 Z', 'M 15 72 L 85 72 M 25 12 L 75 12', '', .85],
    ['bar-chart', '柱状图', 'Bar chart', 'M 12 84 L 12 55 L 29 55 L 29 84 Z M 40 84 L 40 32 L 57 32 L 57 84 Z M 68 84 L 68 6 L 86 6 L 86 84 Z', 'M 0 0 L 0 100 L 100 100', '', 1],
  ],
  marks: [
    ['speech', '方形对话框', 'Speech box', 'M 0 0 L 100 0 L 100 75 L 33 75 L 14 100 L 14 75 L 0 75 Z'],
    ['bubble', '圆形对话框', 'Speech bubble', 'M 50 0 C 117 0 117 80 52 80 L 20 100 L 25 75 C -18 56 -4 0 50 0 Z'],
    ['thought', '思考气泡', 'Thought bubble', 'M 20 72 C -5 72 -5 20 22 20 C 25 -5 58 -5 66 14 C 96 1 113 54 89 63 C 83 89 45 88 35 70 Z', `${oval(27, 85, 6, 6)} ${oval(16, 97, 3, 3)}`],
    ['note', '便利贴', 'Sticky note', 'M 0 0 L 100 0 L 100 73 L 71 100 L 0 100 Z', 'M 71 100 L 71 73 L 100 73', '', 1],
    ['tag', '标签牌', 'Tag', 'M 0 0 L 68 0 L 100 50 L 68 100 L 0 100 Z', oval(78, 50, 6, 9)],
    ['flag', '旗帜', 'Flag', 'M 2 1 C 36 -7 49 30 98 6 L 98 59 C 53 84 32 46 2 60 Z', 'M 2 0 L 2 100', '', 1],
    ['bookmark', '书签标记', 'Bookmark', 'M 0 0 L 100 0 L 100 100 L 50 73 L 0 100 Z', '', '', .62],
    ['ribbon', '横幅', 'Ribbon banner', 'M 4 10 L 96 10 L 96 25 L 100 25 L 89 64 L 100 91 L 70 91 L 70 76 L 30 76 L 30 91 L 0 91 L 11 64 L 0 25 L 4 25 Z', 'M 4 25 L 4 76 L 30 76 M 96 25 L 96 76 L 70 76', '', 2],
    ['pin', '定位图钉', 'Map pin', 'M 50 100 C 43 81 7 56 7 34 C 7 -11 93 -11 93 34 C 93 56 57 81 50 100 Z', oval(50, 33, 16, 15), '', .78],
    ['warning', '警告', 'Warning', 'M 50 0 L 100 100 L 0 100 Z', 'M 50 36 L 50 66 M 50 81 L 50 84', '', 1.1],
    ['stop-sign', '停止标记', 'Stop sign', regular(8), 'M 26 50 L 74 50', '', 1],
    ['info', '信息', 'Information', oval(), 'M 48 42 L 53 42 L 53 77 M 48 25 L 54 25', '', 1],
    ['question', '问题', 'Question', oval(), 'M 30 32 C 30 9 75 10 71 37 C 70 52 50 48 50 66 M 50 79 L 50 81', '', 1],
    ['check-badge', '已勾选', 'Checked box', rounded, 'M 23 51 L 43 72 L 78 32', '', 1],
    ['close-badge', '取消标记', 'Crossed circle', oval(), 'M 30 30 L 70 70 M 70 30 L 30 70', '', 1],
    ['lightning', '闪电', 'Lightning bolt', 'M 42 0 L 87 0 L 64 35 L 98 35 L 31 100 L 48 55 L 9 55 Z', '', '', .77],
    ['brackets', '方括号', 'Square brackets', '', 'M 24 0 L 0 0 L 0 100 L 24 100 M 76 0 L 100 0 L 100 100 L 76 100'],
    ['braces', '大括号', 'Curly braces', '', 'M 29 0 C 6 0 14 27 14 33 C 14 43 12 50 0 50 C 12 50 14 57 14 67 C 14 73 6 100 29 100 M 71 0 C 94 0 86 27 86 33 C 86 43 88 50 100 50 C 88 50 86 57 86 67 C 86 73 94 100 71 100'],
    ['dimension', '尺寸标线', 'Dimension line', '', 'M 0 18 L 0 82 M 100 18 L 100 82 M 0 50 L 100 50 M 12 37 L 0 50 L 12 63 M 88 37 L 100 50 L 88 63', '', 2],
    ['wave', '波形', 'Wave', '', 'M 0 50 C 20 -14 34 -14 50 50 C 67 114 80 114 100 50', '', 2],
    ['zigzag', '折断线', 'Break line', '', 'M 0 52 L 37 52 L 46 20 L 54 80 L 63 52 L 100 52', '', 2],
    ['funnel', '漏斗', 'Funnel', 'M 0 0 L 100 0 L 66 52 L 66 86 L 34 100 L 34 52 Z', 'M 17 28 L 83 28', '', 1],
    ['clock', '时钟', 'Clock', oval(), 'M 50 18 L 50 51 L 72 65', '', 1],
    ['target', '靶心', 'Target', oval(), `${oval(50, 50, 32, 32)} ${oval(50, 50, 12, 12)}`, '', 1],
    ['calendar', '日历', 'Calendar', 'M 0 12 L 100 12 L 100 100 L 0 100 Z', 'M 24 0 L 24 25 M 76 0 L 76 25 M 0 35 L 100 35 M 32 45 L 32 92 M 67 45 L 67 92 M 8 65 L 92 65', '', 1.08],
    ['anchor', '锚点', 'Anchor', oval(50, 12, 10, 10), 'M 50 23 L 50 100 M 28 39 L 72 39 M 4 65 C 5 112 95 112 96 65 M 4 65 L 18 75 M 96 65 L 82 75', '', 1],
  ],
};

function trace(parts) {
  const segments = [];
  for (const path of parts) {
    let origin;
    let last;
    for (const { type, values } of path.commands) {
      if (type === 'M') { origin = last = values; continue; }
      if (type === 'C') {
        const [ax, ay, bx, by, x, y] = values;
        const [fromX, fromY] = last;
        for (let i = 1; i <= 10; i++) {
          const t = i / 10;
          const s = 1 - t;
          const next = [s ** 3 * fromX + 3 * s * s * t * ax + 3 * s * t * t * bx + t ** 3 * x,
            s ** 3 * fromY + 3 * s * s * t * ay + 3 * s * t * t * by + t ** 3 * y];
          segments.push([last, next]);
          last = next;
        }
      } else {
        const next = type === 'Z' ? origin : values;
        segments.push([last, next]);
        last = next;
      }
    }
  }
  return segments;
}

export const shapeCatalog = Object.entries(groups).flatMap(([group, definitions]) => definitions.map(([id, zh, en, outline, detail, native, ratio]) => {
  const parts = [outline && { role: 'outline', commands: pathCommands(outline) }, detail && { role: 'detail', commands: pathCommands(detail) }].filter(Boolean);
  return { id, group, zh, en, native, caption: group === 'office' || group === 'systems' && id !== 'cloud',
    ratio: ratio ?? (group === 'marks' || group === 'systems' ? 1.2 : 1.6), parts,
    segments: trace(outline ? parts.slice(0, 1) : parts), bounds: catalogBounds(parts) };
}));
export const shapesById = new Map(shapeCatalog.map((item) => [item.id, item]));
const round = (value) => Math.round(value * 100) / 100;
const outlineCache = new WeakMap();

function contourGeometry(parts) {
  if (!outlineCache.has(parts)) {
    const boundary = parts.filter(({ role }) => role !== 'detail');
    outlineCache.set(parts, { bounds: catalogBounds(parts), spans: Array.from(contourSpans(boundary.length ? boundary : parts)) });
  }
  return outlineCache.get(parts);
}

export function shapeGeometry(shape, { x = 0, y = 0, width = 100, height = 100, contours } = {}) {
  const parts = contours ?? (shapesById.get(shape) ?? shapesById.get('rectangle')).parts;
  return parts.map(({ role, commands: path }) => ({ role,
    d: path.map(({ type, values }) => [type, ...values.map((value, i) => round(i % 2 ? y + value * height / 100 : x + value * width / 100))].join(' ')).join(' '),
  }));
}

export function shapeBounds(shape, { x, y, width, height, contours }) {
  const { left, top, right, bottom } = (contours ? contourGeometry(contours) : shapesById.get(shape) ?? shapesById.get('rectangle')).bounds;
  return [[x + width * left, y + height * top], [x + width * right, y + height * bottom]];
}

export function outlinePort(shape, side, ratio, contours) {
  const horizontal = side === 'top' || side === 'bottom';
  const reversed = side === 'right' || side === 'bottom';
  const cross = horizontal ? 0 : 1;
  const along = 1 - cross;
  const target = ratio * 100;
  const segments = contours ? [] : shapesById.get(shape)?.segments ?? [];
  const intersections = contours ? contourIntersections(contourGeometry(contours).spans, cross, target) : [];
  for (const [a, b] of segments) {
    if (target < Math.min(a[cross], b[cross]) || target > Math.max(a[cross], b[cross])) continue;
    const run = b[cross] - a[cross];
    if (run) intersections.push(a[along] + (b[along] - a[along]) * (target - a[cross]) / run);
    else intersections.push(a[along], b[along]);
  }
  const edge = intersections.length ? (reversed ? Math.max(...intersections) : Math.min(...intersections)) : reversed ? 100 : 0;
  return horizontal ? [ratio, edge / 100] : [edge / 100, ratio];
}
