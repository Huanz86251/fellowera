const mathSearchForm = (value) => value.normalize('NFKC').toLowerCase();

function item(id, group, zh, en, template, sample, aliases = '', fields = []) {
  const slots = [];
  let removed = 0;
  const source = template.replace(/¤\{([^{}]+)\}/g, (token, initial, index) => {
    const from = index - removed;
    removed += token.length - initial.length;
    slots.push({ from, to: from + initial.length, field: fields[slots.length] });
    return initial;
  });
  return { id, group, zh, en, source, slots, sample: sample || source,
    searchable: mathSearchForm([zh, en, source, sample, aliases].join(' ')) };
}

export const mathGroups = [
  ['patterns', '公式模板', 'Patterns'], ['greek', '希腊字母', 'Greek letters'],
  ['operators', '运算与微积分', 'Operators and calculus'], ['relations', '关系与箭头', 'Relations and arrows'],
  ['sets', '集合与逻辑', 'Sets and logic'], ['currency', '货币', 'Currency'],
];

const currencySymbols = [
  ['textdollar', '$', '美元符号', 'Dollar sign', 'currency USD dollar 货币 美元 钱'],
  ['texteuro', '€', '欧元符号', 'Euro sign', 'currency EUR euro 货币 欧元 钱'],
  ['textsterling', '£', '英镑符号', 'Pound sterling', 'currency GBP pound 货币 英镑 钱'],
  ['textyen', '¥', '人民币和日元符号', 'Yuan and yen sign', 'currency CNY RMB JPY yuan yen 货币 人民币 日元 钱'],
  ['textcent', '¢', '分币符号', 'Cent sign', 'currency cent 货币 美分 分币 钱'],
];

export const currencySearchTerms = [...new Set(currencySymbols.flatMap(([, , zh, en, aliases]) =>
  [zh, en, ...aliases.split(' ').filter((term) => term.length > 1)]))];

export const matrixFences = [
  ['pmatrix', '圆括号', 'Parentheses'], ['bmatrix', '方括号', 'Square brackets'], ['Bmatrix', '花括号', 'Braces'],
  ['vmatrix', '竖线', 'Vertical bars'], ['Vmatrix', '双竖线', 'Double bars'], ['matrix', '无括号', 'None'],
];
export const matrixSizes = [1, 2, 3, 4, 5, 6];

const derivativeFields = [['函数', 'Function'], ['求导变量', 'Variable']];

function matrixFields(rows, columns) {
  return Array.from({ length: rows * columns }, (_, index) => {
    const row = Math.floor(index / columns) + 1;
    const column = index % columns + 1;
    return ['第 ' + row + ' 行第 ' + column + ' 列', 'Row ' + row + ', column ' + column];
  });
}

export function matrixMathChoice(rows, columns, environment) {
  if (!matrixSizes.includes(rows) || !matrixSizes.includes(columns) || !matrixFences.some(([name]) => name === environment)) {
    throw new Error('Choose a matrix size and delimiters from the available options.');
  }
  const row = Array(columns).fill('¤{0}').join(' & ');
  const body = Array(rows).fill(row).join(' \\\\ ');
  return item('custom-matrix', 'patterns', '矩阵', 'Matrix', '\\begin{' + environment + '}' + body + '\\end{' + environment + '}', '(⋯)', '', matrixFields(rows, columns));
}

export const mathCatalogue = [
  item('fraction', 'patterns', '分式', 'Fraction', '\\frac{¤{a}}{¤{b}}', 'a⁄b', 'divide division numerator denominator 分数 分子 分母', [['分子', 'Numerator'], ['分母', 'Denominator']]),
  item('root', 'patterns', '根式', 'Square root', '\\sqrt{¤{x}}', '√x', 'sqrt radical 平方根', [['被开方数', 'Radicand']]),
  item('power', 'patterns', '上标', 'Superscript', 'x^{¤{2}}', 'x²', 'power exponent 次方 幂', [['指数', 'Exponent']]),
  item('subscript', 'patterns', '下标', 'Subscript', 'x_{¤{1}}', 'x₁', 'index 指标', [['下标值', 'Index']]),
  item('sum', 'patterns', '求和', 'Sum', '\\sum_{¤{i=1}}^{¤{n}} ¤{x_i}', '∑', 'summation sigma series 西格玛 累加', [['求和起点', 'Start index'], ['求和终点', 'End index'], ['求和项', 'Term']]),
  item('integral', 'patterns', '定积分', 'Integral', '\\int_{¤{a}}^{¤{b}} ¤{f(x)}\\,dx', '∫', 'integrate definite calculus 面积', [['下限', 'Lower limit'], ['上限', 'Upper limit'], ['被积函数', 'Integrand']]),
  item('indefinite-integral', 'patterns', '不定积分', 'Indefinite integral', '\\int ¤{f(x)}\\,\\mathrm{d}¤{x}', '∫ f(x) dx', 'antiderivative integration 原函数', [['被积函数', 'Integrand'], ['积分变量', 'Variable']]),
  item('double-integral', 'patterns', '二重积分公式', 'Double integral formula', '\\iint_{¤{D}} ¤{f(x,y)}\\,\\mathrm{d}A', '∬ f(x,y) dA', 'double integration area 二重积分', [['积分区域', 'Region'], ['被积函数', 'Integrand']]),
  item('limit', 'patterns', '极限', 'Limit', '\\lim_{¤{x\\to 0}} ¤{f(x)}', 'lim', 'convergence 趋近', [['变量趋向', 'Approach'], ['函数', 'Function']]),
  item('matrix', 'patterns', '矩阵', 'Matrix', '\\begin{pmatrix} ¤{a} & ¤{b} \\\\ ¤{c} & ¤{d} \\end{pmatrix}', '(⋯)', '2x2 array linear algebra 行列 二乘二', matrixFields(2, 2)),
  item('cases', 'patterns', '分段函数', 'Cases', '\\begin{cases} ¤{a} & ¤{x>0} \\\\ ¤{b} & ¤{x\\le 0} \\end{cases}', '{⋯', 'piecewise 条件函数', [['第一段表达式', 'First expression'], ['第一段条件', 'First condition'], ['第二段表达式', 'Second expression'], ['第二段条件', 'Second condition']]),
  item('aligned', 'patterns', '多行对齐', 'Aligned equations', '\\begin{aligned} ¤{a} &= ¤{b+c} \\\\ ¤{d} &= ¤{e+f} \\end{aligned}', 'a=b', 'multiline equation align 等式 对齐公式', [['第一行左边', 'First left side'], ['第一行右边', 'First right side'], ['第二行左边', 'Second left side'], ['第二行右边', 'Second right side']]),
  item('binomial', 'patterns', '二项式系数', 'Binomial coefficient', '\\binom{¤{n}}{¤{k}}', '(n k)', 'choose combination 组合数', [['总数', 'Total'], ['选取数', 'Choices']]),
  item('derivative', 'patterns', '导数', 'Derivative', '\\frac{\\mathrm{d}¤{f}}{\\mathrm{d}¤{x}}', 'df/dx', 'differentiate differentiation calculus d/dx dy/dx y′ 求导 求导数 导函数 微分 一阶导数', derivativeFields),
  item('partial', 'patterns', '偏导数', 'Partial derivative', '\\frac{\\partial ¤{f}}{\\partial ¤{x}}', '∂f/∂x', 'partial differential ∂/∂x ∂y/∂x 偏微分 偏导 求偏导', derivativeFields),
  item('second-derivative', 'patterns', '二阶导数', 'Second derivative', '\\frac{\\mathrm{d}^{2}¤{f}}{\\mathrm{d}¤{x}^{2}}', 'd²f/dx²', 'second order derivative d²/dx² d²y/dx² d^2/dx^2 高阶导数 二次求导', derivativeFields),
  item('gradient', 'patterns', '梯度', 'Gradient', '\\left(\\frac{\\partial ¤{f}}{\\partial ¤{x}},\\frac{\\partial ¤{f}}{\\partial ¤{y}}\\right)', '∇f', 'gradient calculus 向量 偏导', [['第一个分量的函数', 'First function'], ['第一个变量', 'First variable'], ['第二个分量的函数', 'Second function'], ['第二个变量', 'Second variable']]),
  item('vector', 'patterns', '向量', 'Vector', '\\vec{¤{v}}', 'v⃗', 'arrow vector 矢量', [['向量名称', 'Vector name']]),
  item('norm', 'patterns', '范数', 'Norm', '\\left\\lVert ¤{x} \\right\\rVert', '‖x‖', 'length distance 双竖线', [['待取范数的量', 'Quantity']]),
  item('expectation', 'patterns', '数学期望', 'Expectation', '\\mathbb{E}\\left[¤{X}\\right]', 'E[X]', 'expected value mean probability 期望 均值 概率', [['随机变量', 'Random variable']]),
  item('probability', 'patterns', '条件概率', 'Conditional probability', 'P\\left(¤{A}\\mid ¤{B}\\right)', 'P(A|B)', 'Bayes event 贝叶斯 事件', [['事件', 'Event'], ['给定条件', 'Given condition']]),
  item('variance', 'patterns', '方差', 'Variance', '\\operatorname{Var}\\left(¤{X}\\right)', 'Var(X)', 'statistics 统计', [['随机变量', 'Random variable']]),
  item('argmin', 'patterns', '最小化', 'Minimization', '\\underset{¤{x}}{\\operatorname{arg\\,min}}\\; ¤{f(x)}', 'arg min', 'optimization minimize 最优化 优化 最小值', [['优化变量', 'Variable'], ['目标函数', 'Objective']]),
  item('quadratic', 'patterns', '一元二次方程求根', 'Quadratic formula', 'x=\\frac{-¤{b}\\pm\\sqrt{¤{b^2-4ac}}}{¤{2a}}', 'x=…', 'quadratic roots 求根公式', [['负号后的项', 'Negated term'], ['判别式', 'Discriminant'], ['分母', 'Denominator']]),
  ...[
    ['alpha', '阿尔法', 'Alpha', 'α'], ['beta', '贝塔', 'Beta', 'β'], ['gamma', '伽马', 'Gamma', 'γ'],
    ['delta', '德尔塔', 'Delta', 'δ'], ['epsilon', '艾普西龙', 'Epsilon', 'ϵ'], ['zeta', '泽塔', 'Zeta', 'ζ'],
    ['eta', '伊塔', 'Eta', 'η'], ['theta', '西塔', 'Theta', 'θ'], ['iota', '约塔', 'Iota', 'ι'],
    ['kappa', '卡帕', 'Kappa', 'κ'], ['lambda', '兰姆达', 'Lambda', 'λ'], ['mu', '缪', 'Mu', 'μ'],
    ['nu', '纽', 'Nu', 'ν'], ['xi', '克西', 'Xi', 'ξ'], ['pi', '圆周率', 'Pi', 'π'],
    ['rho', '柔', 'Rho', 'ρ'], ['sigma', '西格玛', 'Sigma', 'σ'], ['tau', '陶', 'Tau', 'τ'],
    ['upsilon', '宇普西龙', 'Upsilon', 'υ'], ['phi', '斐', 'Phi', 'ϕ'], ['chi', '希', 'Chi', 'χ'],
    ['psi', '普西', 'Psi', 'ψ'], ['omega', '欧米伽', 'Omega', 'ω'],
    ['varepsilon', '弯体艾普西龙', 'Variant epsilon', 'ε'], ['vartheta', '弯体西塔', 'Variant theta', 'ϑ'],
    ['varpi', '变体圆周率', 'Variant pi', 'ϖ'], ['varrho', '弯体柔', 'Variant rho', 'ϱ'],
    ['varsigma', '词尾西格玛', 'Final sigma', 'ς'], ['varphi', '弯体斐', 'Variant phi', 'φ'],
    ['Gamma', '大写伽马', 'Capital gamma', 'Γ'], ['Delta', '大写德尔塔', 'Capital delta', 'Δ'],
    ['Theta', '大写西塔', 'Capital theta', 'Θ'], ['Lambda', '大写兰姆达', 'Capital lambda', 'Λ'],
    ['Xi', '大写克西', 'Capital xi', 'Ξ'], ['Pi', '大写派', 'Capital pi', 'Π'],
    ['Sigma', '大写西格玛', 'Capital sigma', 'Σ'], ['Upsilon', '大写宇普西龙', 'Capital upsilon', 'Υ'],
    ['Phi', '大写斐', 'Capital phi', 'Φ'],
    ['Psi', '大写普西', 'Capital psi', 'Ψ'], ['Omega', '大写欧米伽', 'Capital omega', 'Ω'],
  ].map(([command, zh, en, sample]) => item(command, 'greek', zh, en, '\\' + command, sample)),
  ...[
    ['infty', '无穷', 'Infinity', '∞', 'infinite 无穷大'],
    ['times', '乘号', 'Times', '×', 'multiply multiplication 乘法'],
    ['cdot', '点乘', 'Dot product', '⋅', 'multiplication scalar product 内积'],
    ['pm', '正负号', 'Plus or minus', '±', 'plus minus 正负'],
    ['partial', '偏微分符号', 'Partial differential', '∂', 'derivative 导数'],
    ['nabla', '梯度算子', 'Nabla', '∇', 'gradient del 梯度'],
    ['iint', '二重积分', 'Double integral symbol', '∬', 'multiple area 积分'],
    ['iiint', '三重积分', 'Triple integral', '∭', 'volume 体积积分'],
    ['prod', '连乘', 'Product', '∏', 'product pi 累乘'],
    ['log', '对数', 'Logarithm', 'log', 'logarithmic'],
    ['sin', '正弦', 'Sine', 'sin', 'trigonometry 三角函数'],
    ['cos', '余弦', 'Cosine', 'cos', 'trigonometry 三角函数'],
    ['tan', '正切', 'Tangent', 'tan', 'trigonometry 三角函数'],
    ['ln', '自然对数', 'Natural logarithm', 'ln', 'natural log'],
    ['oint', '闭合曲线积分', 'Contour integral', '∮', 'line loop path integration 曲线积分 环路积分'],
    ['exp', '指数函数', 'Exponential', 'exp', 'e power 指数'],
  ].map(([command, zh, en, sample, aliases]) => item('operator-' + command, 'operators', zh, en, '\\' + command, sample, aliases)),
  ...[
    ['le', '小于等于', 'Less than or equal', '≤', 'less equal leq'],
    ['ge', '大于等于', 'Greater than or equal', '≥', 'greater equal geq'],
    ['ne', '不等于', 'Not equal', '≠', 'not eq neq unequal'],
    ['approx', '约等于', 'Approximately equal', '≈', 'approximate 近似'],
    ['equiv', '恒等', 'Equivalent', '≡', 'equivalence 同余'],
    ['propto', '正比于', 'Proportional to', '∝', 'proportional 正比'],
    ['sim', '相似', 'Similar to', '∼', 'similar asymptotic 相似'],
    ['perp', '垂直', 'Perpendicular', '⊥', 'orthogonal perpendicular 正交'],
    ['parallel', '平行', 'Parallel', '∥', 'parallel geometry 平行线'],
    ['to', '右箭头', 'Right arrow', '→', 'arrow right rightarrow 趋向'],
    ['leftarrow', '左箭头', 'Left arrow', '←', 'arrow left'],
    ['leftrightarrow', '双向箭头', 'Both directions', '↔', 'arrow both'],
    ['Rightarrow', '推出', 'Implies', '⇒', 'implies implication arrow double right 蕴含'],
    ['Leftrightarrow', '充要条件', 'If and only if', '⇔', 'iff equivalent double arrow'],
    ['mapsto', '映射', 'Maps to', '↦', 'map function'],
  ].map(([command, zh, en, sample, aliases]) => item('relation-' + command, 'relations', zh, en, '\\' + command, sample, aliases)),
  ...[
    ['in', '属于', 'Element of', '∈', 'membership belongs'],
    ['notin', '不属于', 'Not an element', '∉', 'not in membership'],
    ['subseteq', '子集', 'Subset or equal', '⊆', 'included subset 子集合'],
    ['cup', '并集', 'Union', '∪', 'set union'],
    ['cap', '交集', 'Intersection', '∩', 'set intersection'],
    ['emptyset', '空集', 'Empty set', '∅', 'null set'],
    ['forall', '任意', 'For all', '∀', 'universal 任意一个'],
    ['exists', '存在', 'Exists', '∃', 'existential'],
    ['neg', '逻辑非', 'Logical not', '¬', 'negation'],
    ['land', '逻辑与', 'Logical and', '∧', 'conjunction wedge'],
    ['lor', '逻辑或', 'Logical or', '∨', 'disjunction vee'],
  ].map(([command, zh, en, sample, aliases]) => item('set-' + command, 'sets', zh, en, '\\' + command, sample, aliases)),
  item('real', 'sets', '实数集', 'Real numbers', '\\mathbb{R}', 'ℝ', 'real numbers number set'),
  item('natural', 'sets', '自然数集', 'Natural numbers', '\\mathbb{N}', 'ℕ', 'natural numbers number set'),
  item('complex', 'sets', '复数集', 'Complex numbers', '\\mathbb{C}', 'ℂ', 'complex numbers number set'),
  item('integer', 'sets', '整数集', 'Integers', '\\mathbb{Z}', 'ℤ', 'integer number set 整数'),
  item('rational', 'sets', '有理数集', 'Rational numbers', '\\mathbb{Q}', 'ℚ', 'rational number set 有理数'),
  ...currencySymbols.map(([command, sample, zh, en, aliases]) =>
    item(command, 'currency', zh, en, '\\text{\\' + command + '}', sample, aliases)),
];

const quickIds = ['fraction', 'root', 'power', 'subscript', 'sum', 'integral'];
export const quickMathChoices = quickIds.map((id) => mathCatalogue.find((choice) => choice.id === id));
const featuredIds = ['derivative', 'partial', 'second-derivative', 'integral', 'fraction', 'root', 'sum', 'matrix'];
const featuredMathChoices = featuredIds.map((id) => mathCatalogue.find((choice) => choice.id === id));

export function searchMathChoices(query, group = '') {
  const literal = mathCatalogue.filter(({ sample }) => sample === query.trim());
  if (literal.length) return literal.filter((choice) => !group || choice.group === group);
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length && (!group || group === 'patterns')) {
    return [...featuredMathChoices, ...mathCatalogue.filter((choice) =>
      (!group || choice.group === group) && !featuredIds.includes(choice.id))];
  }
  return mathCatalogue.filter((choice) => (!group || choice.group === group)
    && words.every((word) => word.startsWith('\\') ? choice.source.includes(word) : choice.searchable.includes(mathSearchForm(word))));
}

const patternCommands = {
  fraction: 'frac', root: 'sqrt', sum: 'sum', integral: 'int', limit: 'lim', binomial: 'binom',
  derivative: 'derivative', partial: 'partialderivative', 'second-derivative': 'secondderivative',
  'indefinite-integral': 'antiderivative', 'double-integral': 'doubleintegral', matrix: 'pmatrix',
  cases: 'cases', aligned: 'aligned', vector: 'vec', gradient: 'gradient', norm: 'norm',
  expectation: 'expectation', probability: 'conditionalprobability', variance: 'variance',
  textdollar: 'dollar', texteuro: 'euro', textsterling: 'sterling', textyen: 'yen', textcent: 'cent',
};

function completionTemplate({ source, slots }) {
  let template = '';
  let cursor = 0;
  for (const [index, { from, to }] of slots.entries()) {
    template += source.slice(cursor, from) + '#{' + (index + 1) + ':' + source.slice(from, to) + '}';
    cursor = to;
  }
  const remaining = source.slice(cursor);
  const separator = /\\[A-Za-z]+$/.test(source) ? ' ' : '';
  return template + remaining + separator + (slots.length ? '#{0}' : '');
}

export const mathCommandChoices = mathCatalogue.flatMap((choice) => {
  const name = patternCommands[choice.id] ?? /^\\([A-Za-z]+)$/.exec(choice.source)?.[1];
  return name ? [{ ...choice, command: '\\' + name, template: completionTemplate(choice) }] : [];
});

export function previewMathCurrency(value) {
  return value.replace(/\\text\{\\(textdollar|texteuro|textsterling|textyen|textcent)\}/g, (_, command) => {
    const [, glyph] = currencySymbols.find(([name]) => name === command);
    return '\\text{' + (glyph === '$' ? '\\$' : glyph) + '}';
  });
}

export function rebaseMathSlots(slots, from, to, inserted, replaceSlots = false) {
  const shift = inserted.length - (to - from);
  return slots.flatMap((slot) => {
    if (slot.to <= from && !(from === to && slot.to === from)) return [slot];
    if (slot.from >= to && !(from === to && slot.from === to)) {
      return [{ ...slot, from: slot.from + shift, to: slot.to + shift }];
    }
    if (!replaceSlots && from >= slot.from && to <= slot.to) return [{ ...slot, to: slot.to + shift }];
    return [];
  });
}

export function insertMathChoice(value, start, end, choice, priorSlots = []) {
  const first = choice.slots[0];
  const selected = value.slice(start, end);
  const wrap = first && start !== end;
  const source = wrap ? choice.source.slice(0, first.from) + selected + choice.source.slice(first.to) : choice.source;
  const shift = wrap ? selected.length - (first.to - first.from) : 0;
  const token = /\\[A-Za-z]+$/.test(source) ? source + ' ' : source;
  const text = value.slice(0, start) + token + value.slice(end);
  if (text.length > 18000) throw new Error('The formula exceeds 18,000 characters.');
  const added = choice.slots.map(({ from, to, field }, index) => ({
    field,
    from: start + from + (index ? shift : 0), to: start + to + shift,
  }));
  const slots = [...rebaseMathSlots(priorSlots, start, end, token, true), ...added].sort((left, right) => left.from - right.from);
  const target = added[wrap ? 1 : 0];
  return { value: text, slots, selection: target || { from: start + token.length, to: start + token.length } };
}

export function editMathSlots(before, after, slots) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let to = before.length;
  let end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
  return rebaseMathSlots(slots, from, to, after.slice(from, end));
}
