import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { accountApiRequest, isCheckpointOwner } from '../shared/account-api.js';
import { accountApiRead } from '../shared/account-retry.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';

const path = '/api/latex/auth/devices';
const validTime = value => value === null || typeof value === 'string' && Number.isFinite(Date.parse(value));

function readDevices(data) {
  const rows = data?.devices;
  if (!Array.isArray(rows) || !rows.every(item => item && isCheckpointOwner(item.id) && typeof item.label === 'string' &&
      typeof item.current === 'boolean' && validTime(item.firstSignedInAt) && validTime(item.lastActiveAt)) ||
      rows.filter(item => item.current).length !== 1 || new Set(rows.map(item => item.id)).size !== rows.length) {
    throw new Error('Invalid device list.');
  }
  return rows.slice().sort((a, b) => Number(b.current) - Number(a.current) ||
    (b.lastActiveAt || '').localeCompare(a.lastActiveAt || ''));
}

export function AccountDevices({ checkpointOwner, back, onSessionChanged }) {
  const { t, locale } = useLanguage();
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const precise = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const [devices, setDevices] = useState(null);
  const [pending, setPending] = useState('load');
  const [choice, setChoice] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const request = useRef(null);
  const [backButton, focusBack] = useFocusRequest();
  const [cancelButton, focusCancel] = useFocusRequest();
  const launcher = useRef(null);
  const question = useId();
  const others = t('退出其他设备', 'Sign out other devices');
  const signOut = t('退出登录', 'Sign out');
  const name = device => device.label && device.label !== 'Unknown browser' ? device.label : t('浏览器会话', 'Browser session');

  // The same browser and system can be signed in from several machines.
  const duplicates = new Set();
  const names = new Set();
  for (const device of devices ?? []) {
    if (names.has(name(device))) duplicates.add(name(device));
    names.add(name(device));
  }
  const when = (device, value) => (duplicates.has(name(device)) ? precise : dates).format(new Date(value));

  const run = useCallback(async (target = null) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
    let writing = Boolean(target);
    setPending(writing ? 'revoke' : 'load');
    setFailure(null);
    setNotice(null);
    try {
      if (target) {
        const all = target === 'others';
        const response = await accountApiRequest(fetch, path + '/' + (all ? 'sign-out-others' : target.id), {
          method: all ? 'POST' : 'DELETE', headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        if (response.status !== 204) throw Object.assign(new Error('Device sign-out failed.'), { status: response.status });
        if (signal.aborted) return;
        writing = false;
        setDevices(null);
        setNotice(all ? 'others' : 'single');
        setChoice(null);
        setPending('load');
        focusBack();
      }
      const { response, result } = await accountApiRead(fetch, path, { headers, signal });
      if (response.status !== 200) throw Object.assign(new Error('Device list unavailable.'), { status: response.status });
      if (!signal.aborted) setDevices(readDevices(result));
    } catch (error) {
      if (signal.aborted) return;
      setChoice(null);
      setDevices(null);
      setFailure(writing ? 'revoke' : 'load');
      if (error.status === 401 || error.status === 409) void onSessionChanged();
      focusBack();
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [checkpointOwner, focusBack, onSessionChanged]);

  useEffect(() => {
    focusBack();
    void run();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [focusBack, run]);

  function choose(event, target) {
    launcher.current = event.currentTarget;
    setNotice(null);
    setChoice(target);
    focusCancel();
  }

  const confirmation = choice && <div className="workspace-device-confirm" role="group" aria-labelledby={question}>
    <strong id={question}>{choice === 'others' ? t('退出所有其他设备？', 'Sign out of all other devices?')
      : t('退出 {device}？', 'Sign out of {device}?', { device: name(choice) })}</strong>
    {choice !== 'others' && choice.firstSignedInAt && <time dateTime={choice.firstSignedInAt}>
      {t('登录于 {time}', 'Signed in {time}', { time: when(choice, choice.firstSignedInAt) })}
    </time>}
    <p>{t('当前设备将保持登录。', 'This device will stay signed in.')}</p>
    <div className="workspace-account-actions">
      <Button ref={cancelButton} disabled={Boolean(pending)} onClick={() => {
        setChoice(null);
        requestAnimationFrame(() => launcher.current?.focus());
      }}>{t('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={Boolean(pending)} onClick={() => void run(choice)}>{choice === 'others' ? others : signOut}</Button>
    </div>
  </div>;

  return <section className="workspace-devices" aria-label={t('已登录设备', 'Signed-in devices')}>
    <div className="workspace-account-actions">
      <Button ref={backButton} onClick={back}>{t('返回设置', 'Back to settings')}</Button>
      {!choice && <Button icon={RefreshCw} disabled={Boolean(pending)} onClick={() => void run()}>
        {failure ? t('重试', 'Retry') : t('刷新', 'Refresh')}
      </Button>}
    </div>
    {pending && <Loader>{pending === 'load' ? t('正在加载设备…', 'Loading devices…') : t('正在退出登录…', 'Signing out…')}</Loader>}
    {failure && <p role="alert">{failure === 'revoke'
      ? t('无法确认是否已退出。请核对设备列表后重试。', 'Could not confirm sign-out. Check the list and try again.')
      : t('无法加载设备。请重试。', 'Could not load devices. Try again.')}</p>}
    {notice && <p role="status">{notice === 'others'
      ? t('其他设备已退出登录。', 'Other devices signed out.') : t('该设备已退出登录。', 'Device signed out.')}</p>}
    {devices && <>
      <ul>{devices.map(device => {
        const Icon = /Android|iOS|iPad/iu.test(device.label) ? Smartphone : Monitor;
        return <li key={device.id}>
          <Icon size={18} aria-hidden="true" />
          <div id={question + device.id}>
            <strong><bdi>{name(device)}</bdi></strong>
            {device.current && <span className="workspace-device-current">{t('当前设备', 'This device')}</span>}
            {device.lastActiveAt && <time dateTime={device.lastActiveAt} className="muted">
              {t('上次活跃于 {time}', 'Last active {time}', { time: when(device, device.lastActiveAt) })}
            </time>}
            {device.firstSignedInAt && <time dateTime={device.firstSignedInAt} className="muted">
              {t('登录于 {time}', 'Signed in {time}', { time: when(device, device.firstSignedInAt) })}
            </time>}
          </div>
          {!device.current && <Button aria-describedby={question + device.id} disabled={Boolean(pending || choice)} onClick={event => choose(event, device)}>{signOut}</Button>}
          {choice === device && confirmation}
        </li>;
      })}</ul>
      {devices.length === 1 ? <p className="muted">{t('仅当前设备已登录。', 'Only this device is signed in.')}</p>
        : <Button disabled={Boolean(pending || choice)} onClick={event => choose(event, 'others')}>{others}</Button>}
      {choice === 'others' && confirmation}
    </>}
  </section>;
}
