import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogIn, UserRound } from 'lucide-react';
import { isCheckpointOwner } from '../shared/account-api.js';
import { useLanguage } from '../shared/locale.jsx';
import { webLocale } from './web-locales.js';
import { accountProjectsHref, announceWorkspaceAccount, restoredOfflineDocument, watchWorkspaceAccount,
  workspaceAccountEnabled, workspaceAccountRequest, workspaceAuthentication, workspaceProfileChange } from './workspaceAccount.js';

// The LaTeX entry provides the source packager. Other tools keep their own files open.
export const AccountBackupLoader = React.createContext(null);

export function WorkspaceAccount({ enabled = workspaceAccountEnabled, staticEntry = false, staticAccountPath, preserveTab = false,
  onProjects, onSignedOut, DialogView }) {
  const { t, locale: language } = useLanguage();
  const locale = webLocale(language);
  const [state, setState] = useState(null);
  const [profileRead, setProfileRead] = useState('loading');
  const [accountChanged, setAccountChanged] = useState(false);
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const loadBackup = React.useContext(AccountBackupLoader);
  const request = useRef(null);
  const wasSignedIn = useRef(false);
  const verifiedOwner = useRef(null);
  const refresh = useCallback(async (source) => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setProfileRead('loading');
    let ready = false;
    try {
      const signal = AbortSignal.any([current.signal, AbortSignal.timeout(10_000)]);
      let verified;
      try { verified = await workspaceAccountRequest('/session?include=account-profile', { signal }); }
      catch (error) {
        // Keep sign-out reachable if profile details alone are unavailable.
        if (source !== 'menu' || signal.aborted || error?.status === 429) return null;
        verified = await workspaceAccountRequest('/session', { signal });
      }
      if (current.signal.aborted || typeof verified?.signedIn !== 'boolean') return null;
      // A window can miss a cross-tab notification. Invalidate its old work
      // before revealing the replacement profile, without rebroadcasting it.
      if (!verified.signedIn || isCheckpointOwner(verified.checkpointOwner)) {
        const previous = verifiedOwner.current;
        const owner = verified.signedIn ? verified.checkpointOwner : null;
        verifiedOwner.current = owner;
        if (previous && previous !== owner) window.dispatchEvent(new Event(workspaceProfileChange));
      }
      ready = true;
      setState(verified);
      setAccountChanged(false);
      if (source === 'menu' && verified.signedIn) setView(current => current === 'sign-in' ? 'main' : current);
      return verified;
    } catch { return null; }
    finally {
      if (request.current === current && !current.signal.aborted) setProfileRead(ready ? 'ready' : 'failed');
    }
  }, []);

  useEffect(() => {
    if (!enabled || staticEntry) return;
    const restoredOffline = restoredOfflineDocument();
    const refreshInForeground = () => {
      if (!restoredOffline || navigator.onLine !== false) void refresh();
    };
    // A session change invalidates the displayed identity even if its replacement read fails.
    const cancelWatch = watchWorkspaceAccount(refreshInForeground, { onChange: event => {
      if (event.type === workspaceProfileChange) return;
      verifiedOwner.current = null;
      setAccountChanged(true);
      void refresh();
    } });
    if (restoredOffline) window.addEventListener('online', refresh);
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get('account-status');
    // A successful sign-in notifies the watcher above in the same turn.
    if (outcome !== 'signed-in') refreshInForeground();
    const invitationOwnsOutcome = outcome === 'account-google-link-required' && url.searchParams.get('view') === 'invite';
    if (!invitationOwnsOutcome && (['signed-in', 'account-closure-review', 'account-closure-pending', 'account-closure-expired'].includes(outcome) ||
        ['account-google-link-required', 'account-link-conflict', 'account-session-changed'].includes(outcome))) {
      url.searchParams.delete('account-status');
      window.history.replaceState(window.history.state, '', url);
      if (outcome === 'signed-in') announceWorkspaceAccount();
      else if (outcome === 'account-closure-review') setView('closure-decision');
      else { setError({ code: outcome }); setView('main'); }
    }
    return () => {
      cancelWatch();
      if (restoredOffline) window.removeEventListener('online', refresh);
      request.current?.abort();
    };
  }, [enabled, refresh, staticEntry]);

  useEffect(() => {
    if (state?.signedIn === false && wasSignedIn.current) onSignedOut?.();
    wasSignedIn.current = state?.signedIn === true;
    if (wasSignedIn.current) setView((current) => current === 'sign-in' ? null : current);
  }, [onSignedOut, state?.signedIn]);

  useEffect(() => {
    if (!loadBackup || !state || staticEntry) return;
    const url = new URL(location.href);
    if (url.searchParams.get('view') !== 'export' || url.hash || url.searchParams.has('project')) return;
    if (state.signedIn && !isCheckpointOwner(state.checkpointOwner)) return;
    if (state.signedIn) {
      url.searchParams.delete('view');
      window.history.replaceState(window.history.state, '', url);
    }
    setView(state.signedIn ? 'account-backup' : 'sign-in');
  }, [loadBackup, state?.signedIn, state?.checkpointOwner, staticEntry]);

  if (!enabled) return null;
  const signIn = t('登录', 'Sign in');
  const accountLabel = t('账号', 'Account');
  const awaitingProfile = accountChanged && state?.signedIn === true;
  const checking = awaitingProfile || !state && profileRead === 'loading';
  if (staticEntry) return <a className="workspace-account-trigger" href={staticAccountPath ?? accountProjectsHref(locale)} rel="nofollow">
    <UserRound size={16} aria-hidden="true" /><bdi>{accountLabel}</bdi>
  </a>;
  const account = state?.account;
  const signedIn = !awaitingProfile && state?.signedIn === true;
  const identity = account?.displayName ?? account?.verifiedEmail ?? t('账号', 'Account');
  const close = () => { setView(null); setError(null); setNotice(null); };

  return <>
    <button type="button" className="workspace-account-trigger" aria-haspopup="dialog" title={signedIn ? identity : undefined}
      data-guest={profileRead === 'ready' && state?.signedIn === false && !view && !workspaceAuthentication.pending() || undefined}
      aria-busy={checking && profileRead === 'loading' || undefined}
      aria-label={signedIn ? t('账号：{name}', 'Account: {name}', { name: identity }) : checking ? accountLabel : signIn}
      onClick={() => { setView(signedIn || awaitingProfile ? 'main' : 'sign-in'); void refresh('menu'); }}>
      {signedIn || checking ? <UserRound size={16} aria-hidden="true" /> : <LogIn size={16} aria-hidden="true" />}
      <bdi>{signedIn ? identity : checking ? accountLabel : signIn}</bdi>
    </button>
    {view && createPortal(<DialogView {...{ state, setState, profileRead, awaitingProfile, view, setView, error, setError, notice,
      setNotice, loadBackup, request, wasSignedIn, refresh, preserveTab, onProjects, onSignedOut, close }} />, document.body)}
  </>;
}
