import { useLanguage } from '../shared/locale.jsx';

const symbols = { add: '+', subtract: '−', multiply: '×', divide: '÷' };

export function CalculationSteps({ steps }) {
  const { t } = useLanguage();
  if (!steps.length) return null;
  return <ol className="evidence-steps" aria-label={t('计算步骤', 'Calculation steps')}>
    {steps.map(({ id, op, args, exact, unit }) => {
      const expression = Object.hasOwn(symbols, op) ? args.join(' ' + symbols[op] + ' ') : op + '(' + args.join(', ') + ')';
      return <li key={id}><code dir="ltr">{id} = {expression} = <strong>{exact}</strong> <bdi>{unit}</bdi></code></li>;
    })}
  </ol>;
}
