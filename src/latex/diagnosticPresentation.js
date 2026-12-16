import { figureMediaCopy } from './figureMediaCopy.js';
import { webLocale } from '../app/web-locales.js';
import { compileHintText } from './diagnosticText.js';
import copy from './compile-diagnostic-copy.json' with { type: 'json' };
import engineCopy from './compile-engine-copy.json' with { type: 'json' };

export function compileDiagnosticTranslator(locale, translate) {
  const { id } = webLocale(locale);
  const messages = copy[id];
  const media = figureMediaCopy(id);
  const en = figureMediaCopy('en');
  return (chinese, english, values) => {
    if (english === en.eps) return media.eps;
    if (english === en.raster) return media.raster;
    const engineMessage = engineCopy[id]?.[english];
    if (engineMessage !== undefined) return values?.engine ? engineMessage.replace('{engine}', values.engine) : engineMessage;
    return messages?.[english] ?? translate(chinese, english, values);
  };
}

export function describeCompileDiagnostic(issue, command, engine, translate, formatNumber = String) {
  const hint = compileHintText(issue.hint, translate);
  const title = hint?.summary ?? (issue.severity === 'warning'
    ? translate('编译警告', 'Compile warning') : translate('编译错误', 'Compile error'));
  const line = translate('第 {line} 行', 'Line {line}', { line: formatNumber(issue.line) });
  const guidance = hint?.guidance ?? translate('打开原始编译日志查看详情。', 'Open the original compile log for details.');
  return { title, command, path: issue.path, line, engine, guidance };
}

export function compileDiagnosticQuestion(details, translate) {
  const ask = translate('这个 LaTeX 编译问题是什么原因，怎样修复？', 'What caused this LaTeX diagnostic, and how can I fix it?');
  return [ask, [details.title, details.command].filter(Boolean).join(' '),
    [details.path, details.line, details.engine].filter(Boolean).join(' · '), details.guidance].join('\n\n');
}
