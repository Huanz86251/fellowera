import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, KeyRound, MessageSquareText, Pencil, Plug, RefreshCw } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { projectAppsRequest, projectRoleName } from './accountProjectSharing.js';
import strings from './project-app-copy.json' with { type: 'json' };

export function useProjectAppCopy() {
  const { locale } = useLanguage();
  return strings[webLocale(locale).id] ?? strings.en;
}

function ConnectionRow({ app, owner, copy, busy, onChange }) {
  const { t } = useLanguage();
  const setting = owner ? app.ownerMode : app.memberMode;
  const other = owner ? app.memberMode : app.ownerMode;
  const canDiscuss = app.canCreateComment || app.canReplyToComment || app.canReplyToReview;
  const reason = app.role === 'viewer' ? copy.personLimit
    : !canDiscuss && app.mode === 'comment' ? copy.fixConsent
    : other === 'comment' ? (setting === 'comment' ? copy.bothLimit : owner ? copy.memberLimit : copy.ownerLimit)
    : !app.canEditFiles && setting === 'edit' ? copy.limitedConsent : '';
  const commentOnly = canDiscuss && (app.mode === 'comment' || (!app.canEditFiles && !app.canSubmitProposal));
  const Icon = app.kind === 'personal' ? KeyRound : Plug;
  const reference = app.approvalReference || app.id.slice(-8);
  return <li className="latex-project-app">
    <div className="latex-project-app-name">
      <span className="latex-project-app-icon"><Icon size={16} aria-hidden="true" /></span>
      <div>
        <strong><bdi>{app.name}</bdi></strong>
        {commentOnly && <span className="latex-app-effective">{copy.nowComment}</span>}
        <div><bdi>{app.mine ? copy.mine : app.displayName || projectRoleName(app.role, t)}</bdi>
          {' · '}<bdi dir="ltr" title={reference}>{reference.slice(-9)}</bdi></div>
      </div>
    </div>
    <div className="latex-app-choice" data-constrained={Boolean(reason) && setting === 'edit' || undefined}
      role="group" aria-label={[app.name, reference, copy.yourSetting].join(' · ')}>
      {['comment', 'edit'].map(mode => {
        const ModeIcon = mode === 'comment' ? MessageSquareText : Pencil;
        return <button type="button" key={mode} aria-pressed={setting === mode} aria-disabled={busy || undefined}
          onClick={() => { if (!busy && setting !== mode) onChange({ id: app.id, mode, expectedMode: setting }); }}>
          <ModeIcon size={14} aria-hidden="true" />{copy[mode]}
        </button>;
      })}
    </div>
    {reason && <div className="latex-app-limit">
      <CircleAlert size={14} aria-hidden="true" />
      <span>{reason}{setting === 'edit' && <> {copy.yourSetting} · {copy.edit}</>}</span>
    </div>}
  </li>;
}

// Each side edits only its own ceiling. Always render the server's joint result.
export function ProjectAppAccess({ projectId, checkpointOwner, subscribe }) {
  const copy = useProjectAppCopy();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const active = useRef(null);
  const pending = useRef(false);
  const refresh = useCallback(async function load(change, background = false) {
    if (active.current) {
      if (background) pending.current = true;
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(background ? 'refresh' : true);
    if (!background) setNotice('');
    try {
      const next = await projectAppsRequest(projectId, checkpointOwner, controller.signal, change);
      if (controller.signal.aborted) return;
      setData(next);
      setNotice(previous => change || (background && previous === 'saved') ? 'saved' : '');
    } catch (error) {
      if (controller.signal.aborted) return;
      setData(null);
      setNotice(error.code === 'project-app-conflict' ? 'changed' : change ? 'saveFailed' : 'failed');
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (pending.current) {
          pending.current = false;
          void load(undefined, true);
        } else setBusy(false);
      }
    }
  }, [projectId, checkpointOwner]);
  useEffect(() => {
    void refresh();
    const resume = () => { if (!document.hidden) void refresh(undefined, true); };
    const unsubscribe = subscribe?.(resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      unsubscribe?.();
      pending.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, [refresh, subscribe]);

  return <section className="latex-project-apps" aria-label={copy.heading}>
    <div className="latex-apps-head">
      <p>{copy.description}</p>
      <Button icon={RefreshCw} aria-label={copy.refresh} tooltip={copy.refresh}
        disabled={Boolean(busy)} onClick={() => void refresh()} />
    </div>
    <div className="latex-apps-note" role={busy === true ? undefined : 'status'}>
      {busy === true ? <Loader>{copy.loading}</Loader> :
        notice === 'saved' ? <><Check size={15} />{copy.saved}</> : notice && copy[notice]}
    </div>
    {data && (data.apps.length === 0 ? <p>{copy.empty}</p> : <ul aria-busy={Boolean(busy)}>
      {data.apps.map(app => <ConnectionRow key={app.id} app={app} owner={data.role === 'owner'} copy={copy}
        busy={Boolean(busy)} onChange={refresh} />)}
    </ul>)}
  </section>;
}
