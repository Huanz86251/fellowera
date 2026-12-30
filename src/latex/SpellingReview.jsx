import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Plus, Search } from 'lucide-react';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { sameTypesetting } from './project.js';
import { spellingDictionaries } from './spellingAssets.js';
import { spellingCorrection, vocabularyLimit, vocabularyWord } from './spelling.js';
import { createSpellingSession, useSpellingSuggestions } from './spellingClient.js';
import { addSpellingWord } from './spellingProfile.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import { contextClippers, sourceChangeContext } from './sourceChangeContext.js';

function SpellingSelect({ label, children, ...props }) {
  return <label>{label}<select aria-label={label} {...props}>{children}</select></label>;
}

export function SpellingDictionary({ language, change }) {
  const { t } = useLanguage();
  return <>
    <SpellingSelect label={t('词典', 'Dictionary')} value={language} onChange={(event) => change(event.target.value)}>
      <option value="en-US">{t('英语（美国）', 'English (US)')}</option>
      <option value="en-GB">{t('英语（英国）', 'English (UK)')}</option>
      {Object.entries(spellingDictionaries).map(([code, pack]) => pack.label &&
        <option key={code} value={code} lang={code}>{pack.label}</option>)}
    </SpellingSelect>
    {spellingDictionaries[language]?.label && <small>
      <a href="./runtime/spelling/THIRD-PARTY.txt" target="_blank" rel="noreferrer">Hunspell · MPL 1.1</a>
    </small>}
  </>;
}

function useSpellingScan(request) {
  const [settled, setSettled] = useState(null);
  useEffect(() => {
    if (!request) return;
    let active = true;
    let session;
    try {
      session = createSpellingSession(request.language);
      session.scan(request.project, request.file, request.words).then(
        (result) => { if (active) setSettled({ request, result, session }); },
        (error) => { if (active) setSettled({ request, error }); },
      );
    } catch (error) { setSettled({ request, error }); }
    return () => { active = false; session?.close(); };
  }, [request]);
  return settled?.request === request ? settled : null;
}

export function SpellingReview({ project, activeFile, preferences, live, setLive, checkImmediately, visit, apply }) {
  const { t } = useLanguage();
  const { profile, update, persistent } = preferences;
  const [scope, setScope] = useState('document');
  const [sequence, setSequence] = useState(checkImmediately ? 1 : 0);
  const [compile, setCompile] = useState(true);
  const [vocabularyInput, setVocabularyInput] = useState('');
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [choice, setChoice] = useState(null);
  const [scanProject, setScanProject] = useState(project);
  if (!sameTypesetting(scanProject, project)) setScanProject(project);
  const canCheckFile = /\.tex$/i.test(activeFile ?? '') && typeof scanProject.files[activeFile] === 'string';
  const file = scope === 'file' && canCheckFile ? activeFile : null;
  const request = useMemo(() => sequence ? { project: scanProject, file, ...profile } : null,
    [scanProject, file, profile, sequence]);
  const settled = useSpellingScan(request);
  const result = settled?.result;
  const working = request && !settled;
  const prepared = choice?.request === request ? choice : null;
  const group = result?.groups.find(({ word }) => word === prepared?.word) ?? result?.groups[0];
  const occurrence = group?.occurrences[prepared?.index ?? 0] ?? group?.occurrences[0];
  const suggestions = useSpellingSuggestions(settled?.session, group?.word);
  const correction = prepared?.edit ?? '';
  const fix = occurrence && spellingCorrection([occurrence], correction);
  const all = group && group.occurrences.length > 1 && spellingCorrection(group.occurrences, correction);
  const stale = choice?.edit && choice.request !== request;
  const afterApply = useRef(null);
  const [wordControl, focusWord] = useFocusRequest();
  const [scanControl, focusScan] = useFocusRequest();
  useEffect(() => {
    if (settled && afterApply.current && afterApply.current !== settled.request) {
      afterApply.current = null;
      if (group) focusWord();
      else focusScan();
    }
  }, [settled, group, focusWord, focusScan]);

  function resetReview() {
    setChoice(null);
    setProblem('');
    setStatus('');
  }

  function scan() {
    resetReview();
    setSequence((value) => value + 1);
  }

  function selectWord(word, index = 0, edit = '') {
    setProblem('');
    setChoice({ request, word, index, edit });
  }

  function remember(input) {
    const word = vocabularyWord(input);
    if (!word) {
      setProblem(t('请输入一个词，可包含连字符或撇号。', 'Enter one word. A hyphen or apostrophe is allowed.'));
      return;
    }
    if (!profile.words.includes(word) && profile.words.length >= vocabularyLimit) {
      setProblem(t('个人词表已满。移除一个词后再添加。', 'Your vocabulary is full. Remove a word before adding another.'));
      return;
    }
    resetReview();
    update((current) => addSpellingWord(current, word));
    setVocabularyInput('');
    setStatus(t('已记住 {word}', 'Remembered {word}', { word }));
  }

  function applyCorrection(plan) {
    try {
      apply(plan, request.project, compile);
      afterApply.current = request;
      resetReview();
      setStatus(t('已改正 {count} 处，可一次撤回。',
        'Corrected {count} occurrences. Undo reverses this correction.',
        { count: plan.count }, 'Corrected {count} occurrence. Undo reverses this correction.'));
    } catch (error) { setProblem(error.message); }
  }

  const failed = settled?.error;
  const clip = contextClippers();
  return <div className="latex-spelling">
    <div className="latex-spelling-controls">
      <SpellingDictionary language={profile.language} change={(language) => {
        resetReview();
        update((current) => ({ ...current, language }));
      }} />
      <SpellingSelect label={t('校对范围', 'Spelling scope')} value={file ? 'file' : 'document'} onChange={(event) => {
        resetReview();
        setScope(event.target.value);
      }}>
        <option value="document">{t('主文稿与章节', 'Manuscript and chapters')}</option>
        {canCheckFile && <option value="file">{t('当前文件', 'Current file')}</option>}
      </SpellingSelect>
      <Button ref={scanControl} variant="primary" icon={Search} disabled={Boolean(working)} onClick={scan}>
        {failed ? t('重试', 'Retry') : t('检查拼写', 'Check spelling')}
      </Button>
    </div>
    <label className="latex-spelling-live-toggle"><input type="checkbox" checked={live}
      onChange={(event) => setLive(event.target.checked)} />
      {t('写作时检查拼写', 'Check spelling while typing')}</label>
    {!request && <p className="latex-help">{t('首次使用时加载词典，之后可离线校对正文。', 'The first check loads your dictionary for later offline use.')}</p>}
    {working && <Loader>{t('正在本机检查拼写…', 'Checking spelling on this device…')}</Loader>}
    {failed && <p className="error-text" role="alert">{failed.name === 'DictionaryUnavailable'
      ? t('词典尚未准备好。联网重试即可下载。', 'This dictionary is unavailable. Connect to load it, then try again.')
      : failed.name === 'TimeoutError' ? t('检查耗时过长。可以尝试当前文件。', 'The check took too long. Try the current file.')
        : t('本机校对未完成。请重试。', 'Spelling check stopped. Try again.')}</p>}
    {stale && <p className="latex-help" role="status">{t('源码有更新，请核对刷新后的词语和位置。', 'The draft changed. Review the updated words and locations.')}</p>}
    {status && <p className="latex-spelling-feedback" role="status">{status}</p>}
    {problem && <p className="error-text" role="alert">{problem}</p>}
    {result && <p className="latex-spelling-feedback" role="status">{result.count
      ? t('{count} 个词待核对，共 {total} 处', '{count} to review · {total} occurrences', { count: result.groups.length, total: result.count })
      : t('未发现拼写问题', 'No spelling issues found')}
      {' · '}{t('已查 {checked} 个词', '{checked} words checked', { checked: result.checked })}
      {result.capped && ' · ' + t('已达到检查上限，可缩小范围。', 'Check limit reached. Narrow the scope for more.')}</p>}
    {group && occurrence && <section className="latex-spelling-review" aria-label={t('校对建议', 'Spelling suggestions')}>
      <div className="latex-spelling-controls">
        <SpellingSelect label={t('待核对词语', 'Word to review')} ref={wordControl} value={group.word} onChange={(event) => selectWord(event.target.value)}>
          {result.groups.map(({ word, occurrences }) => <option key={word} value={word}>{word} · {occurrences.length}</option>)}
        </SpellingSelect>
        <SpellingSelect label={t('源码位置', 'Occurrence')} value={String(group.occurrences.indexOf(occurrence))}
          onChange={(event) => selectWord(group.word, Number(event.target.value), correction)}>
          {group.occurrences.map(({ path, line, column, from, to }, index) => {
            const { before, value, after } = sourceChangeContext(request.project.files[path], from, to, 22, clip);
            const excerpt = (before + value + after).replace(/\s+/g, ' ').trim();
            return <option key={path + ':' + from} value={index}>{excerpt} · {path}:{line}:{column}</option>;
          })}
        </SpellingSelect>
      </div>
      <SourceChangePreview source={request.project.files[occurrence.path]} from={occurrence.from}
        to={occurrence.to} insert={fix?.changes[occurrence.path][0].insert} inline />
      <div className="latex-spelling-suggestions" role="group" aria-label={t('建议用词', 'Suggested words')}>
        {suggestions?.map((word) => <Button key={word} aria-pressed={word === correction}
          onClick={() => selectWord(group.word, group.occurrences.indexOf(occurrence), word)}>{word}</Button>)}
        {!suggestions && <small>{t('正在加载建议…', 'Finding suggestions…')}</small>}
        {suggestions && !suggestions.length && <small>{t('可手动输入改正词。', 'Enter your correction.')}</small>}
      </div>
      <label className="latex-spelling-field">{t('改正为', 'Correction')}
        <input spellCheck={false} maxLength={80} value={correction}
          onChange={(event) => selectWord(group.word, group.occurrences.indexOf(occurrence), event.target.value)} />
      </label>
      <div className="latex-spelling-actions">
        <Button icon={ArrowRight} onClick={() => {
          try { visit({ ...occurrence, endLine: occurrence.line, endColumn: occurrence.column + occurrence.word.length }, request.project); }
          catch (error) { setProblem(error.message); }
        }}>{t('打开源码', 'Open source')}</Button>
        <Button icon={Plus} onClick={() => remember(group.word)}>{t('加入个人词表', 'Add to my vocabulary')}</Button>
      </div>
      <div className="latex-spelling-apply">
        <label><input type="checkbox" checked={compile} onChange={(event) => setCompile(event.target.checked)} />{t('改正后编译', 'Compile after applying')}</label>
        <div className="latex-spelling-actions">
          <Button icon={Check} variant="primary" disabled={!fix} onClick={() => applyCorrection(fix)}>{t('改正此处', 'Apply here')}</Button>
          {group.occurrences.length > 1 && <Button disabled={!all} onClick={() => applyCorrection(all)}>
            {t('改正全部 {value} 处', 'Apply all {value}', { value: group.occurrences.length })}
          </Button>}
        </div>
      </div>
    </section>}
    <details className="latex-spelling-vocabulary">
      <summary>{t('个人词表', 'My vocabulary')} · {profile.words.length}</summary>
      <form className="latex-spelling-controls" onSubmit={(event) => { event.preventDefault(); remember(vocabularyInput); }}>
        <label>{t('添加词语', 'Add term')}<input spellCheck={false} maxLength={48} value={vocabularyInput}
          onChange={(event) => setVocabularyInput(event.target.value)} /></label>
        <Button type="submit" icon={Plus} disabled={!vocabularyInput.trim()}>{t('记住', 'Remember')}</Button>
      </form>
      {profile.words.length > 0 && <ul>{profile.words.map((word) =>
        <li key={word}><span>{word}</span><Button aria-label={t('移除 {word}', 'Remove {word}', { word })} onClick={() => {
          resetReview();
          update((current) => ({ ...current, words: current.words.filter((item) => item !== word) }));
        }}>{t('移除', 'Remove')}</Button></li>)}</ul>}
      <p className="latex-help">{persistent ? t('词表保存在当前浏览器。', 'Saved in this browser.') :
        t('当前浏览器无法保存。此词表可在本次检查中使用。', 'Browser storage is unavailable. Your words are available during this check.')}</p>
    </details>
  </div>;
}
