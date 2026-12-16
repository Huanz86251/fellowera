import { useEffect, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { compileEngineSuggestion } from './compileEngineAdvice.js';
import { compileDiagnosticTranslator } from './diagnosticPresentation.js';
import { engineNames } from './project.js';
import './compile-engine-suggestion.css';

const labels = {
  directive: ['源码指定使用 {engine}', 'The source declares {engine}'],
  required: ['这份稿需要 {engine}', 'This document requires {engine}'],
  unicode: ['这份稿建议使用 {engine}', 'Use {engine} for this document'],
};

const engineLabel = engine => engine === 'xelatex' ? 'XeLaTeX' : engineNames[engine];

export function useCompileEngineSuggestion(project, scope, composing) {
  const { main, engine, files } = project;
  const source = files[main];
  const [checked, setChecked] = useState(null);
  useEffect(() => {
    if (composing || typeof source !== 'string') return;
    const timer = setTimeout(() => {
      setChecked({ scope, main, engine, suggestion: compileEngineSuggestion({ main, engine, files: { [main]: source } }) });
    }, 200);
    return () => clearTimeout(timer);
  }, [scope, main, engine, source, composing]);
  return typeof source === 'string' && checked && checked.scope === scope && checked.main === main && checked.engine === engine ? checked.suggestion : null;
}

export function CompileEngineSwitch({ suggestion, onSwitch, disabled }) {
  const { locale, t } = useLanguage();
  const copy = compileDiagnosticTranslator(locale, t);
  if (!suggestion || !onSwitch) return null;
  return <button type="button" className="latex-link-button latex-compile-engine-switch" disabled={disabled}
    data-compile-engine-switch={suggestion.engine} onClick={onSwitch}>
    {copy('切换到 {engine}', 'Switch to {engine}', { engine: engineLabel(suggestion.engine) })}
  </button>;
}

export function CompileEngineSuggestion({ suggestion, onSwitch, disabled }) {
  const { locale, t } = useLanguage();
  const copy = compileDiagnosticTranslator(locale, t);
  if (!suggestion) return null;
  return <div className="latex-compile-engine-suggestion" data-compile-engine-suggestion={suggestion.engine}>
    <span role="status" dir="auto">{copy(...labels[suggestion.reason], { engine: engineLabel(suggestion.engine) })}</span>
    <CompileEngineSwitch suggestion={suggestion} onSwitch={onSwitch && (() => onSwitch(suggestion))} disabled={disabled} />
  </div>;
}
