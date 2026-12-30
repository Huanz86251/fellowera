import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { requestWebLocale, webLocales } from '../src/app/web-locales.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { previewPointPrefix } from '../src/shared/text-segments.js';
import { maxLatexProjectTasks } from './latex-account-ai-tasks.mjs';
import { CLIENT_ASSERTION_ALGORITHMS, CLIENT_ASSERTION_TYPE, verifyClientAssertion } from './latex-account-mcp-client-assertion.mjs';
import copy from './latex-account-mcp-copy.json' with { type: 'json' };
import projectCopy from './latex-account-mcp-project-copy.json' with { type: 'json' };
import {
  latexMcpConnectionPath, latexMcpOfflineScope, latexMcpReadScope, latexMcpProposeScope, latexMcpProposeEvidenceScope, latexMcpReadCommentsScope,
  latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope, latexMcpReplyScope, latexMcpOAuthApprovalReference,
  latexMcpCreateCommentScope, maxMcpOAuthProjects, validMcpOAuthProjects,
} from './latex-account-mcp-authorization.mjs';
import { maxPersonalMcpProjects } from './latex-account-mcp-personal.mjs';
import { latexMcpConnectionGroup } from './latex-account-mcp-grants.mjs';
import { accountCheckpointOwner } from './latex-account-sessions.mjs';
import { maxProjectHostTasks } from './latex-project-hosts.mjs';

const authorizePath = '/oauth/authorize';
const tokenPath = '/oauth/token';
const tokenFailureStages = new Set([
  'assertion-format', 'assertion-key', 'assertion-audience', 'assertion-identity', 'assertion-id', 'assertion-time',
  'assertion-lifetime', 'assertion-signature', 'assertion-reuse', 'assertion-type', 'assertion-omitted', 'metadata',
  'resource', 'code-format', 'code-unavailable', 'client', 'callback', 'callback-omitted', 'verifier', 'verifier-format', 'credentials',
]);
const connectionsPath = '/oauth/connections';
const resourceMetadata = '/.well-known/oauth-protected-resource';
const issuerMetadata = '/.well-known/oauth-authorization-server';
const requestIdPattern = /^[A-Za-z0-9_-]{43}$/u;
const connectionIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const connectionReturnAnchor = 'connection-return';
const connectionTestAnchor = 'connection-test';
const savedChangesStatuses = new Map([
  ['saved-changes-input', 400], ['saved-changes-unavailable', 404], ['revision-conflict', 409],
  ['project-recovery-read-only', 423], ['saved-changes-busy', 503], ['saved-changes-aborted', 409],
]);
const resumePattern = /^\/oauth\/authorize\?request_id=[A-Za-z0-9_-]{43}(?:&locale=([a-z-]+))?$/u;
const connectionsPattern = /^\/oauth\/connections(?:\?(?:view=tokens(?:&locale=([a-z-]+))?|locale=([a-z-]+)))?$/u;
const activityConnectionsPattern = /^\/oauth\/connections\?project_id=[A-Za-z0-9_-]{1,128}&activity_connection=[A-Za-z0-9_-]{43}(?:&locale=([a-z-]+))?$/u;
const supportedLocales = new Map(webLocales.filter(locale => Object.hasOwn(copy, locale.id)).map(locale => [locale.id, locale]));
const english = supportedLocales.get('en');
const webTerms = {
  chooseLanguage: 'Apply', signIn: 'Sign in', google: 'Sign in with Google', project: 'Project', openProject: 'Open',
  back: 'Back', connect: 'Connect an AI assistant', revoke: 'Revoke AI assistant access', more: 'More', openWorkbench: 'Open LaTeX workbench',
  owner: 'Owner', editor: 'Editor', viewer: 'Viewer',
};
const sharedCopy = new Map();
const scopes = [latexMcpReadScope, latexMcpProposeScope, latexMcpOfflineScope, latexMcpProposeEvidenceScope, latexMcpReadCommentsScope,
  latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope, latexMcpReplyScope, latexMcpCreateCommentScope];
const maxFormBytes = 8192;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const escape = value => String(value).replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const hidden = (name, value) => '<input type="hidden" name="' + name + '" value="' + escape(value) + '">';
const localizedPath = (path, locale, parameters = {}) => path + '?' + new URLSearchParams({ ...parameters, locale: locale.id });
const resume = (requestId, locale) => localizedPath(authorizePath, locale, { request_id: requestId });

export function latexMcpRegisteredClients(definitions, allowMetadata = false) {
  if (definitions === undefined) return allowMetadata ? new Map() : null;
  if (!Array.isArray(definitions) || (!definitions.length && !allowMetadata) || definitions.length > 32) {
    throw new TypeError('Supply one to thirty-two registered MCP OAuth public clients.');
  }
  const clients = new Map();
  for (const client of definitions) {
    if (typeof client?.clientId !== 'string' || clients.has(client.clientId) || typeof client.name !== 'string' ||
        !client.name.trim() || client.name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(client.name)) {
      throw new TypeError('Each registered MCP OAuth client requires a unique ID and a display name.');
    }
    clients.set(client.clientId, { name: client.name.trim(), redirectUris: client.redirectUris });
  }
  return clients;
}

export function latexMcpLoginReturn(path) {
  if (typeof path !== 'string') return false;
  const match = resumePattern.exec(path) ?? connectionsPattern.exec(path) ?? activityConnectionsPattern.exec(path);
  const locale = match?.[1] ?? match?.[2];
  return Boolean(match && (locale === undefined || supportedLocales.has(locale)));
}

function value(params, key) {
  const values = params.getAll(key);
  if (values.length > 1) throw Object.assign(new Error('Repeated OAuth parameter'), { code: 'mcp-authorization-input' });
  return values[0] ?? null;
}

function browserLocale(header = '') {
  return supportedLocales.get(requestWebLocale(header).id) ?? english;
}

function selectedLocale(requested, browser) {
  return requested === null ? browser : supportedLocales.get(requested) ?? english;
}

function commonTerms(locale) {
  if (sharedCopy.has(locale.id)) return sharedCopy.get(locale.id);
  let terms = {};
  try {
    const { site, messages } = JSON.parse(readFileSync(new URL('../src/app/locales/' + locale.id + '.json', import.meta.url), 'utf8'));
    terms = { language: site.language, ...Object.fromEntries(Object.entries(webTerms).map(([key, label]) => [key, messages[label]])) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  sharedCopy.set(locale.id, terms);
  return terms;
}

function copyValue(locale, key) {
  return projectCopy[locale.id]?.[key] ?? copy[locale.id][key] ?? commonTerms(locale)[key] ??
    projectCopy.en[key] ?? copy.en[key] ?? webTerms[key];
}

function languageText(locale) {
  return (key, values = {}) => escape(copyValue(locale, key)).replace(/\{([a-z]+)\}/gu,
    (_, name) => {
      const label = '<bdi>' + escape(values[name]) + '</bdi>';
      // These signed pages show the verified identity without relying on an edge decoder script.
      return name === 'account' ? '<!--email_off-->' + label + '<!--email_on-->' : label;
    });
}

function languagePicker(locale, path, fields = '') {
  const text = languageText(locale);
  const options = [...supportedLocales.values()].map(({ id, name, tag }) => '<option value="' + id + '" lang="' + tag + '"' +
    (id === locale.id ? ' selected' : '') + '>' + escape(name) + '</option>').join('');
  return '<form method="get" action="' + path + '">' + fields + '<label for="oauth-language">' + text('language') +
    '</label><select name="locale" id="oauth-language">' + options + '</select><button type="submit">' + text('chooseLanguage') + '</button></form>';
}

// Keep the clicked submitter enabled so its decision is included in the POST.
const consentScript = `{
  const clock = document.getElementById('consent-deadline');
  const approval = clock.closest('form');
  const format = new Intl.DateTimeFormat(document.documentElement.lang, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  clock.textContent = format.format(new Date(clock.dateTime));
  const pending = document.getElementById('decision-pending');
  const stalled = document.getElementById('decision-stalled');
  const selectionError = document.getElementById('selection-error');
  approval.addEventListener('change', () => { selectionError.hidden = true; });
  function selectionReady() {
    const scope = approval.elements.namedItem('project_scope');
    if (scope?.value === 'all') return true;
    const count = approval.querySelectorAll(scope ? '[name=project_id]:checked' : '[name=task_id]:checked').length;
    const tooMany = count > (scope ? ${maxMcpOAuthProjects} : ${maxProjectHostTasks});
    if (!tooMany && (count || (!scope && approval.querySelector('[name=source_file]:checked')))) return true;
    selectionError.firstElementChild.hidden = tooMany;
    selectionError.lastElementChild.hidden = !tooMany;
    selectionError.hidden = false;
    selectionError.focus();
    return false;
  }
  let timer;
  function showRecovery() {
    // Never replay an approval. Its single-use request may already have been consumed.
    clearTimeout(timer);
    approval.removeAttribute('aria-busy');
    pending.hidden = true;
    stalled.hidden = false;
    for (const button of approval.querySelectorAll('button[name=decision]')) button.disabled = true;
  }
  approval.addEventListener('submit', event => {
    if (event.defaultPrevented) return;
    if (approval.hasAttribute('aria-busy') || !stalled.hidden) {
      event.preventDefault();
      return;
    }
    // Keep the user's choices in place. Denying never requires a selection.
    if (event.submitter?.value === 'approve' && !selectionReady()) {
      event.preventDefault();
      return;
    }
    approval.setAttribute('aria-busy', 'true');
    pending.hidden = false;
    timer = setTimeout(showRecovery, 15000);
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && approval.hasAttribute('aria-busy')) showRecovery();
  });
}`;

function selectionWarning(empty, limit) {
  return '<p id="selection-error" role="alert" tabindex="-1" hidden><span>' + empty + '</span><span hidden>' + limit + '</span></p>';
}

function consentDeadline(text, opened) {
  return '<p class="consent-expiry">' + text('ends') + ' <time id="consent-deadline" dir="auto" datetime="' +
    escape(opened.expiresAt) + '">' + escape(opened.expiresAt.slice(11, 19)) + ' UTC</time></p>' +
    '<p id="decision-pending" role="status" hidden>' + text('decisionPending') + '</p>' +
    '<p id="decision-stalled" role="alert" hidden>' + text('restartFromApp') + '</p>';
}

const projectConsentScript = consentScript + `const form = document.getElementById('mcp-project-consent');
const allProjects = form.querySelector('input[name="project_scope"][value="all"]');
const projects = [...form.querySelectorAll('.selected-projects input[name="project_id"]')];
const selectedPermissions = form.querySelector('.selected-project-permissions');
const draft = form.elements.namedItem('allow_working_draft');
const history = form.elements.namedItem('allow_history');
const createProject = form.elements.namedItem('allow_project_create');
const advanced = form.querySelector('.advanced-permissions');
const replacement = form.elements.namedItem('replace_grant_id');
const choices = [...form.querySelectorAll('input[type=checkbox],input[type=radio]')];
const requestId = form.elements.namedItem('request_id').value;
const languageDraftKey = 'fellowera.oauth.language-draft';
try {
  const draft = JSON.parse(sessionStorage.getItem(languageDraftKey));
  if (draft?.requestId === requestId && Array.isArray(draft.checked)) {
    sessionStorage.removeItem(languageDraftKey);
    for (const input of choices) input.checked = draft.checked.includes(input.name + '=' + input.value);
    if (advanced) advanced.open = draft.advancedOpen === true;
    if (replacement && [...replacement.options].some(option => option.value === draft.replacement)) replacement.value = draft.replacement;
  }
} catch {
  // The form also works with storage disabled.
}
document.getElementById('oauth-language').form.addEventListener('submit', () => {
  try {
    const checked = choices.filter(input => input.checked).map(input => input.name + '=' + input.value);
    sessionStorage.setItem(languageDraftKey, JSON.stringify({ requestId, checked, advancedOpen: advanced?.open, replacement: replacement?.value }));
  } catch {
    // Changing language does not issue or update a grant.
  }
});
function syncProjectScope() {
  for (const input of projects) input.disabled = allProjects.checked;
  const selected = projects.filter(input => input.checked);
  if (selectedPermissions) selectedPermissions.disabled = allProjects.checked;
  createProject.disabled = !allProjects.checked;
  if (draft) draft.disabled = !selected.length || selected.some(input => !['owner', 'editor'].includes(input.dataset.projectRole));
  if (history) history.disabled = !selected.length || selected.some(input => input.dataset.projectRole !== 'owner');
}
// A shortcut changes the visible checkboxes only. Approval still requires
// the ordinary submit, and project selection and credentials stay untouched.
const preset = document.getElementById('comments-preset');
const permissions = choices.filter(input => input.name.startsWith('allow_'));
const discussion = new Set(['allow_comments', 'allow_create_comment', 'allow_review_replies']);
function showPreset() {
  preset.toggleAttribute('data-selected', permissions.every(input => input.checked === discussion.has(input.name)));
}
preset.addEventListener('click', () => {
  for (const input of permissions) input.checked = discussion.has(input.name);
  showPreset();
});
preset.hidden = false;
form.addEventListener('change', (event) => {
  if (event.target.name === 'project_scope' || event.target.name === 'project_id') syncProjectScope();
  showPreset();
});
window.addEventListener('pageshow', showPreset);
showPreset();
form.addEventListener('submit', syncProjectScope);
window.addEventListener('pageshow', syncProjectScope);
syncProjectScope();`;

const tokenCopyScript = `document.querySelector('#copy-token').addEventListener('click',async()=>{
    const field=document.querySelector('#issued-token');try{await navigator.clipboard.writeText(field.value);
    document.querySelector('#copy-status').hidden=false;}catch{field.focus();field.select();}});`;

const addressCopyScript = `document.getElementById('copy-connection-address').addEventListener('click', async () => {
  const address = document.getElementById('connection-address');
  const status = document.getElementById('connection-copy-status');
  try {
    await navigator.clipboard.writeText(address.value);
    status.textContent = status.dataset.copied;
  } catch {
    address.focus();
    address.select();
    status.textContent = status.dataset.manual;
  }
});`;

function html(send, response, status, locale, title, content, callbackOrigin, pageScript = '', referrerPolicy = 'same-origin') {
  const styles = 'body{max-width:43rem;margin:clamp(.75rem,5vw,3rem) auto;padding:0 1rem;background:#f4f0e8;color:#262d26;font:1rem/1.5 system-ui,sans-serif}' +
    'main{background:#fffefa;border:1px solid #ded6c6;border-radius:1rem;padding:clamp(1rem,5vw,2rem)}' +
    'h1,h2{line-height:1.2}h1{margin-block-start:0}form,fieldset,li{margin-block:.9rem}' +
    'fieldset{min-inline-size:0;padding:1rem;border:1px solid #d8cfbd;border-radius:.65rem}legend{font-weight:650}' +
    '.saved-changes-fields select{box-sizing:border-box;max-inline-size:100%;margin-inline-end:0}' +
    '.saved-changes-report bdi{overflow-wrap:anywhere}' +
    '.comparison{background:#f1f6f2;border:1px solid #c8dacf;border-radius:.75rem;padding:1rem;margin-block:1rem;overflow-wrap:anywhere}' +
    '.comparison h2{margin:0;color:#184e3b;font-size:1.16rem;scroll-margin-block-start:2rem}.comparison p{margin:.6rem 0}' +
    '.comparison form:last-child{margin:0}.comparison button,.comparison select{border:1px solid #939e94;border-radius:.4rem;background:#fff;color:#1d4839}' +
    '.comparison button{margin-inline-end:0;max-width:100%;overflow-wrap:anywhere}.comparison button:focus-visible{outline:3px solid #27694b;outline-offset:3px}' +
    '.comparison~form:has(input[value=revoke-connection]) button{border:0;background:transparent;color:#92382b;text-decoration:underline;text-underline-offset:.2em;padding-inline:0}' +
    'input,button,select{font:inherit}button,select{padding:.45rem .65rem;margin-block:.25rem;margin-inline-end:.45rem}button{cursor:pointer}' +
    'label{display:block;overflow-wrap:anywhere}label.choice{margin-block:.4rem}a{color:#1d5d47}input{accent-color:#23664e}button.primary,button[value=approve]' +
    '{background:#1e624b;color:#fff;border:1px solid #1e624b;border-radius:.4rem}input[type=text],input[type=url]{box-sizing:border-box;max-width:100%;padding:.35rem}' +
    'nav{display:flex;flex-wrap:wrap;gap:1rem;border-bottom:1px solid #b8aa98;padding-block-end:.65rem}nav [aria-current=page]{font-weight:700}' +
    '.connection-setup{margin-block:1rem;padding:.9rem 1rem;border:1px solid #d8cfbd;border-radius:.75rem;background:#faf7ef}' +
    '.connection-setup summary{font-weight:700;cursor:pointer}.connection-setup ol{padding-inline-start:1.35rem}' +
    '.connection-setup p{margin:.35rem 0}.connection-address{display:flex;flex-wrap:wrap;gap:.45rem;align-items:center}' +
    '.connection-address input{flex:1 1 14rem;min-inline-size:0}.connection-address button{margin:0;min-block-size:44px}' +
    '.connection-hosts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.5rem;padding:0;list-style:none}' +
    '.connection-hosts li{margin:.25rem 0;padding:.55rem;border:1px solid #ded6c6;border-radius:.5rem;background:#fffefa;overflow-wrap:anywhere}' +
    '.connection-check form,.connection-status,.connection-usage{margin:.45rem 0}.connection-check time{white-space:nowrap}' +
    '.project-connection-controls{margin-block:.85rem;padding:.5rem .75rem;background:#f7f5ee;border:1px solid #d6cebc;border-radius:.5rem}' +
    '.project-connection-controls p{margin:.25rem 0}.project-connection-controls form{margin:0}' +
    'ul.access-list{list-style:none;padding:0}ul.access-list>li{border:1px solid #b8aa98;border-radius:.5rem;padding:.85rem 1rem}' +
    '.connection-approvals>summary{cursor:pointer}.connection-approvals>summary,ul.access-list>li>strong{overflow-wrap:anywhere}' +
    '.project-scope:has(input[value=all]:checked) .selected-projects,' +
    '.project-scope:has(input[value=all]:checked)~.advanced-permissions .selected-project-permissions,' +
    '.project-scope:not(:has(.selected-projects input:checked))~.advanced-permissions .selected-project-permissions,' +
    '.project-scope:has(.selected-projects input:checked:not([data-project-role=owner],[data-project-role=editor]))~.advanced-permissions .selected-project-permissions,' +
    '.project-scope:has(.selected-projects input:checked:not([data-project-role=owner]))~.advanced-permissions .history-permission{display:none}' +
    'form:has(.project-scope input[value=selected]:checked) .project-create-permission{display:none}' +
    '#selection-error{color:#8c241c;background:#fff2ed;padding:.65rem;border-inline-start:3px solid currentColor}' +
    '#comments-preset{font-weight:600;border-radius:1.2rem;color:#125943;border:1px solid #9bcdbf;background:#e6f9f1;' +
    'max-inline-size:100%;padding:.45rem .9rem;overflow-wrap:anywhere}#comments-preset:focus-visible{outline:2px solid #176550;outline-offset:2px}' +
    '#comments-preset[data-selected]::before{content:"";display:inline-block;width:.6em;height:.3em;border:solid currentColor;border-width:0 0 2px 2px;transform:translateY(-.23em) rotate(-45deg);margin-inline-end:.55em}' +
    '.advanced-permissions{margin-block:.9rem}.advanced-permissions>summary{cursor:pointer;font-weight:650}' +
    '.approval-replacement select{max-inline-size:100%}' +
    '.selected-project-permissions{border:0;margin:0;padding:0}.selected-project-permissions:disabled{opacity:.72}' +
    '.permission-description{margin-block:.15rem .8rem;margin-inline-start:1.4rem}' +
    '#oauth-continue{display:inline-block;background:#176550;color:white;border-radius:.5rem;padding:.65rem 1rem;font-weight:600;text-decoration:none;overflow-wrap:anywhere}' +
    '#decision-pending{color:#176550;font-weight:600}#decision-stalled{color:#862e3f}h1{overflow-wrap:anywhere}' +
    '.consent-expiry{font-size:.9em;color:#536560}form[aria-busy=true] button[name=decision]{opacity:.65;cursor:progress}' +
    '.credential{display:block;width:100%;font-family:ui-monospace,monospace}.token-status{margin-inline-start:.4rem}';
  const nonce = pageScript ? randomBytes(18).toString('base64') : null;
  const script = nonce ? `<script nonce="${nonce}">${pageScript}</script>` : '';
  const body = '<!doctype html><html lang="' + locale.tag + '" dir="' + locale.dir +
    '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + title + ' · FellowEra</title><style>' + styles + '</style><main><h1>' + title + '</h1>' + content + '</main>' + script + '</html>';
  // Browsers can apply form-action to the redirect after submitting to this API.
  const formSources = callbackOrigin ? "'self' " + callbackOrigin : "'self'";
  return send(response, status, Buffer.from(body), {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Language': locale.tag,
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action " + formSources + "; frame-ancestors 'none'; base-uri 'none'" +
      (nonce ? "; script-src 'nonce-" + nonce + "'" : ''),
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    // Native form submissions keep their same-origin Origin and omit the referrer on external navigation.
    'Referrer-Policy': referrerPolicy,
  });
}

export function createLatexMcpOAuth({
  api, site, workbenchPath, clients, snapshots, sessions, send, readBody, clientMetadata, now, savedChanges, compileRequests,
  enableProjectExclusions = false, clientAddress = () => undefined, onTokenFailure,
}) {
  const grants = snapshots.mcpOAuthGrants;
  const personal = snapshots.mcpPersonalTokens;
  const authorization = grants.authorization;
  const resource = api + latexMcpConnectionPath;
  const workbench = locale => site + workbenchPath + '?' + new URLSearchParams({ view: 'account', lang: locale.id });
  const protectedMetadata = {
    resource, authorization_servers: [api], bearer_methods_supported: ['header'], scopes_supported: scopes, resource_name: 'FellowEra',
  };
  const metadata = {
    issuer: api, authorization_response_iss_parameter_supported: true,
    authorization_endpoint: api + authorizePath, token_endpoint: api + tokenPath,
    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: clientMetadata ? ['private_key_jwt', 'none'] : ['none'],
    ...(clientMetadata && { client_id_metadata_document_supported: true, token_endpoint_auth_signing_alg_values_supported: CLIENT_ASSERTION_ALGORITHMS }),
    scopes_supported: scopes,
  };
  let activeForms = 0;
  // Only fixed categories leave this adapter. Never log a form, grant, claim or error object.
  const nextReport = new Map();
  function reportExchange(stage) {
    if (!onTokenFailure) return;
    const time = now();
    if (time < (nextReport.get(stage) ?? 0)) return;
    nextReport.set(stage, time + 60_000);
    onTokenFailure(stage);
  }

  function signInPage(response, locale, path, requestId, view, activitySelection) {
    const text = languageText(locale);
    const selection = activitySelection ?? (view ? { view } : {});
    const returnPath = requestId ? resume(requestId, locale) : localizedPath(path, locale, selection);
    const login = '/api/latex/auth/login?' + new URLSearchParams({ lang: locale.base, locale: locale.id, return: returnPath });
    return html(send, response, 401, locale, text('signIn'),
      languagePicker(locale, path, requestId ? hidden('request_id', requestId) :
        Object.entries(selection).map(([key, entry]) => hidden(key, entry)).join('')) +
      '<p>' + text('chooseAccount') + '</p><p><a href="' + escape(login) + '">' + text('google') + '</a></p>' +
      '<p><a href="' + escape(workbench(locale)) + '" target="_blank" rel="noopener">' + text('email') +
      '</a>. ' + text('emailReturn') + '</p>');
  }
  const projectsFor = (principal, ownedOnly = false) => snapshots.listMcpProjectChoices(principal, { ownedOnly });
  const projectTitle = project => project.title || project.id;
  const clientLabel = ({ clientId, clientMetadataName }) => clientMetadataName
    ? '<bdi>' + escape(clientMetadataName) + '</bdi> <bdi dir="ltr">(' + escape(new URL(clientId).host) + ')</bdi>'
    : escape(clients.get(clientId)?.name ?? clientId);
  const verifiedClient = ({ clientId, clientMetadataName }) =>
    clientMetadataName ? Boolean(clientMetadata) && !clients.has(clientId) : clients.has(clientId);
  const projectPicker = (locale, projects, selected, path, fields = '') => {
    const text = languageText(locale);
    if (!projects.length) return '<p>' + text('ownerSourceAccess') + '</p>';
    return '<form method="get" action="' + path + '">' + fields + hidden('locale', locale.id) + '<label for="project">' +
      text('project') + '</label><select id="project" name="project_id">' +
      projects.map(project => '<option value="' + escape(project.id) + '"' + (selected?.id === project.id ? ' selected' : '') + '>' +
        escape(projectTitle(project)) + '</option>').join('') + '</select><button type="submit">' + text('openProject') + '</button></form>';
  };
  const projectChoices = (text, projects, { projectIds = [], allProjects = false } = {}, selectedOptions = '') =>
    '<fieldset class="project-scope"><legend>' + text('projectAccess') + '</legend>' +
    '<label class="choice"><input type="radio" name="project_scope" value="selected"' + (allProjects ? '' : ' checked') +
    '> ' + text('selectedProjects') + '</label><label class="choice"><input type="radio" name="project_scope" value="all"' +
    (allProjects ? ' checked' : '') + '> ' + text('allProjects') + ' · ' + text('allProjectsDescription') + '</label>' +
    '<div class="selected-projects"><p>' + (projects.length ? text('projectLimit', { limit: maxPersonalMcpProjects }) : text('noOwnedProjects')) +
    '</p>' + projects.map(project => '<label class="choice"><input type="checkbox" name="project_id" value="' + escape(project.id) + '"' +
      (project.role ? ' data-project-role="' + escape(project.role) + '"' : '') + (projectIds.includes(project.id) ? ' checked' : '') + '> <bdi>' + escape(projectTitle(project)) + '</bdi>' +
      (project.role ? ' · ' + text(project.role) : '') + '</label>').join('') + selectedOptions + '</div></fieldset>';
  const proposalChoice = (text, enabled) => hidden('proposal_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_proposals" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('proposalConsent') + '</label>';
  const evidenceChoice = (text, enabled) => hidden('evidence_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_evidence" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('evidenceConsent') + '</label>';
  const evidenceProposalChoice = (text, enabled) => hidden('evidence_proposal_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_evidence_proposals" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('evidenceProposalConsent') + '</label>';
  const commentsChoice = (text, enabled) => hidden('comments_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_comments" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('projectCommentsConsent') + '</label>';
  const reviewReplyChoice = (text, enabled) => hidden('review_replies_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_review_replies" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('reviewReplyConsent') + '</label>';
  const commentConsent = (text, read) => text('createCommentConsent') + (read ? ' ' + text('commentReplyDescription') : '');
  const tokenCommentConsent = (text, entry) => commentConsent(text, entry.permissions.includes(latexMcpReadCommentsScope));
  const createCommentChoice = (text, enabled, read) => hidden('create_comment_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_create_comment" value="1"' + (enabled ? ' checked' : '') +
    '> ' + commentConsent(text, read) + '</label>';
  const historyChoice = (text, descriptionId, enabled) => hidden('history_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_history" value="1" aria-describedby="' + escape(descriptionId) +
    '"' + (enabled ? ' checked' : '') + '> ' + text('historyConsent') + '</label><p id="' + escape(descriptionId) + '">' +
    text('historyDescription') + '</p>';
  const workingDraftChoice = (text, enabled) => hidden('working_draft_choice', '1') +
    '<label class="choice"><input type="checkbox" name="allow_working_draft" value="1"' + (enabled ? ' checked' : '') +
    '> ' + text('workingDraftConsent') + '</label>';
  const projectMutationChoice = (text, kind, context, { enabled = false, personal = false } = {}) => {
    const create = kind === 'create';
    const key = create ? 'projectCreate' : 'projectWrite';
    const scope = create ? latexMcpProjectCreateScope : latexMcpProjectWriteScope;
    const name = personal ? 'permission' : 'allow_project_' + kind;
    const value = personal ? scope : '1';
    const id = 'mcp-project-' + kind + '-' + context;
    const description = id + (personal ? ' pat-mutation-source' : '');
    return '<div class="project-' + kind + '-permission">' + (personal ? '' : hidden('project_' + kind + '_choice', '1')) +
      '<label class="choice"><input type="checkbox" name="' + name + '" value="' + value + '" aria-describedby="' + escape(description) +
      '"' + (enabled ? ' checked' : '') + '> ' + text(key + 'Consent') + '</label>' +
      '<p class="permission-description" id="' + escape(id) + '">' + text(key + 'Description') + '</p></div>';
  };
  const advancedPermissions = (text, { workingDraft, history, granular = '' }) =>
    '<details class="advanced-permissions"><summary>' + text('advancedPermissions') + '</summary>' +
    '<p>' + text('advancedProjectAccess') + '</p>' + (workingDraft || history
      ? '<fieldset class="selected-project-permissions" aria-label="' + text('selectedProjects') + '">' + workingDraft +
        (history ? '<div class="history-permission">' + history + '</div>' : '') + '</fieldset>'
      : '') + granular + '</details>';
  function replacementChoice(text, grants, projects) {
    if (!grants?.length) return '';
    const titles = new Map(projects.map(project => [project.id, projectTitle(project)]));
    return '<div class="approval-replacement"><label for="replace-approval">' + text('replacePreviousApproval') + '</label>' +
      '<select name="replace_grant_id" id="replace-approval" aria-describedby="replace-approval-description">' +
      '<option value="">' + text('keepPreviousApprovals') + '</option>' + grants.map(grant => {
        const projectLabel = id => escape(titles.get(id) ?? id);
        const scope = grant.allProjects ? text('allProjects') : grant.projectIds?.map(projectLabel).join(' · ') ??
          text('limitedAccess') + ' · ' + projectLabel(grant.projectId);
        return '<option dir="auto" value="' + escape(grant.grantId) + '">' + scope + ' · ' +
          latexMcpOAuthApprovalReference(grant.grantId) + ' · ' + text('ends') + ' ' + escape(grant.expiresAt.slice(0, 10)) + '</option>';
      }).join('') + '</select><p id="replace-approval-description">' + text('replaceApprovalDescription') + '</p></div>';
  }
  function projectScope(params) {
    const type = value(params, 'project_scope');
    if (type === 'all') return { projectIds: [], allProjects: true };
    if (type === 'selected' || type === null) return { projectIds: params.getAll('project_id') };
    throw Object.assign(new Error('Invalid project scope'), { code: 'mcp-authorization-input' });
  }
  const errorPage = (response, status, locale, title, message, path) => {
    const text = languageText(locale);
    return html(send, response, status, locale, text(title),
      '<p>' + text(message) + '</p>' + (path ? '<p><a href="' + escape(path) + '">' + text('back') + '</a></p>' : ''));
  };
  const callback = (request, response, locale, result) => {
    if (result.canceled) return send(response, 303, null, { Location: localizedPath(connectionsPath, locale) });
    const params = result.code ? new URLSearchParams({ code: result.code }) : new URLSearchParams({ error: result.error });
    if (result.state !== null) params.set('state', result.state);
    params.set('iss', metadata.issuer);
    const query = result.redirectUri.indexOf('?');
    const separator = query === -1 ? '?' : query === result.redirectUri.length - 1 ? '' : '&';
    const destination = result.redirectUri + separator + params;
    // A native POST followed by two redirects can leave the form stuck in Chromium.
    // End the submission here. Navigate separately to the exact registered callback so
    // the client can finish its own redirect chain without widening our form policy.
    if (request.headers['sec-fetch-mode'] === 'navigate' && request.headers.accept?.includes('text/html')) {
      const origin = new URL(result.redirectUri).origin;
      const text = languageText(locale);
      return html(send, response, 200, locale, escape(copyValue(locale, 'callbackTitle').replace('{origin}', origin)),
        '<p>' + text('callbackHelp') + '</p><a id="oauth-continue" rel="noreferrer" href="' + escape(destination) + '">' +
        text('callbackContinue', { origin }) + '</a>', undefined,
        "window.location.replace(document.getElementById('oauth-continue').href);", 'no-referrer');
    }
    return send(response, 303, null, { Location: destination });
  };
  function accountName(locale, token) {
    const { displayName, verifiedEmail } = sessions.accountProfile(token) ?? {};
    if (displayName && verifiedEmail && displayName !== verifiedEmail) return displayName + ' · ' + verifiedEmail;
    return displayName || verifiedEmail || copy[locale.id].account || copy.en.account;
  }

  function currentSettingsSession(token) {
    const session = sessions.principal(token);
    return session && { ...session, checkpointOwner: accountCheckpointOwner(token, session) };
  }

  function projectConsentPage(response, locale, requestId, token, principal) {
    const projects = projectsFor(principal);
    const allowHistory = projects.some(({ role }) => role === 'owner');
    const allowWorkingDraft = allowHistory || projects.some(({ role }) => role === 'editor');
    const opened = authorization.open(requestId, token, { projectIds: projects.map(project => project.id),
      allowAllProjects: true, allowProposals: true, allowWorkingDraft, allowEvidenceProposals: true, allowComments: true, allowReviewReplies: true, allowHistory,
      allowProjectCreate: true, allowProjectWrite: true, allowCreateComment: true });
    const callbackOrigin = new URL(opened.redirectUri).origin;
    const text = languageText(locale);
    const requestField = hidden('request_id', requestId);
    const advanced = localizedPath(authorizePath, locale, { request_id: requestId, scope_mode: 'selected' });
    return html(send, response, 200, locale, text('projectAccessTitle'),
      languagePicker(locale, authorizePath, requestField) + '<p><strong dir="auto">' + clientLabel(opened) +
      '</strong> <bdi dir="ltr">(' + escape(callbackOrigin) + ')</bdi><br>' +
      text('settingsAccount', { account: accountName(locale, token) }) + '</p><p id="mcp-project-access-description">' +
      text('projectAccessDescription') + '</p><p>' + text(opened.offlineAccess ? 'rollingAccess' : 'short') + ' ' + text('revocable') + '</p>' +
      '<form id="mcp-project-consent" method="post" action="' + authorizePath + '">' + requestField + hidden('confirmation', opened.confirmation) +
      hidden('locale', locale.id) + hidden('scope_mode', 'projects') +
      projectChoices(text, projects, { allProjects: true }) +
      selectionWarning(text(projects.length ? 'projectSelectionError' : 'noOwnedProjects'),
        text('projectLimit', { limit: maxMcpOAuthProjects })) +
      '<fieldset class="project-permissions" aria-describedby="mcp-project-access-description"><legend>' + text('tokenPermissions') + '</legend>' +
      '<button type="button" hidden id="comments-preset">' + text('commentsPreset') + '</button>' +
      commentsChoice(text, true) + reviewReplyChoice(text, true) + createCommentChoice(text, true, true) + evidenceChoice(text, true) +
      evidenceProposalChoice(text, true) + proposalChoice(text, true) +
      projectMutationChoice(text, 'create', 'consent', { enabled: true }) +
      projectMutationChoice(text, 'write', 'consent', { enabled: true }) + '</fieldset>' +
      (projects.length ? advancedPermissions(text, {
        workingDraft: allowWorkingDraft ? workingDraftChoice(text, false) : '',
        history: allowHistory ? historyChoice(text, 'mcp-history-consent', false) : '',
        granular: '<p><a href="' + escape(advanced) + '">' + text('granularLink') + '</a></p>',
      }) : '') + replacementChoice(text, opened.replacementGrants, projects) +
      consentDeadline(text, opened) + '<button name="decision" value="approve">' + text('allow') + '</button>' +
      '<button name="decision" value="deny">' + text('deny') + '</button></form>', callbackOrigin, projectConsentScript);
  }

  function consentPage(response, locale, requestId, params, token, principal) {
    const projects = projectsFor(principal, true);
    const projectId = value(params, 'project_id');
    const project = projectId === null ? projects[0] : projects.find(item => item.id === projectId);
    if (projectId !== null && !project) return errorPage(response, 403, locale, 'projectUnavailable', 'chooseOwned', resume(requestId, locale));
    const tasks = [];
    if (project) {
      let after = 0;
      while (tasks.length < maxLatexProjectTasks) {
        const page = snapshots.readAiTasks(principal, project.id, after, null);
        tasks.push(...page.tasks.filter(task => task.status !== 'canceled'));
        if (!page.hasMore) break;
        after = page.tasks.at(-1).id;
      }
    }
    const offer = project ? { projectId: project.id, taskIds: tasks.map(task => task.id) } : null;
    const opened = authorization.open(requestId, token, offer);
    const callbackOrigin = new URL(opened.redirectUri).origin;
    const text = languageText(locale);
    const account = accountName(locale, token);
    const requestField = hidden('request_id', requestId);
    const offeredTasks = tasks.filter(task => opened.taskIds.includes(task.id));
    const taskOptions = offeredTasks.map(task => {
      const prefix = previewPointPrefix(task.instructions, 160);
      const preview = prefix === task.instructions ? prefix : prefix + '…';
      return '<label><input type="checkbox" name="task_id" value="' + task.id + '"> ' + text('task', { id: task.id }) +
        ' · <bdi>' + escape(preview) + '</bdi></label>';
    }).join('');
    const fileOptions = (opened.sourceFiles ?? []).map((path, index) =>
      '<label><input type="checkbox" name="source_file" value="' + index + '"> <bdi>' + escape(path) + '</bdi></label>').join('');
    return html(send, response, 200, locale, text('connect'),
      languagePicker(locale, authorizePath, requestField + hidden('scope_mode', 'selected') + (project ? hidden('project_id', project.id) : '')) +
      '<p><strong dir="auto">' + clientLabel(opened) + '</strong> ' + text('request', { origin: callbackOrigin, account }) + '</p>' +
      '<p>' + text('scope') + ' ' + (fileOptions ? text('fileScope') + ' ' : '') +
      text(opened.offlineAccess ? 'offline' : 'short') + ' ' + text('revocable') + '</p>' +
      projectPicker(locale, projects, project, authorizePath, requestField + hidden('scope_mode', 'selected')) +
      '<form method="post" action="' + authorizePath + '">' +
      requestField + hidden('confirmation', opened.confirmation) + hidden('locale', locale.id) +
      selectionWarning(text('chooseReviewItems'), project ? text('selection', { limit: maxProjectHostTasks, project: projectTitle(project) }) : '') +
      (offeredTasks.length ? '<fieldset><legend>' + text('selection', { limit: maxProjectHostTasks, project: projectTitle(project) }) + '</legend>' +
        taskOptions + '</fieldset>' : '<p>' + text('emptyTasks') + '</p>') +
      (fileOptions ? '<fieldset><legend>' + text('fileChoices') + '</legend>' + fileOptions + '</fieldset>' : '') +
      consentDeadline(text, opened) + (offeredTasks.length || fileOptions ? '<button name="decision" value="approve">' + text('allow') + '</button>' : '') +
      '<button name="decision" value="deny">' + text('deny') + '</button></form><p><a href="' +
      escape(resume(requestId, locale)) + '">' + text('projectModeLink') + '</a></p>', callbackOrigin, consentScript);
  }

  const tokenPathFor = locale => localizedPath(connectionsPath, locale, { view: 'tokens' });
  const settingsForm = (locale, confirmation, action) => '<form method="post" action="' + connectionsPath + '">' +
    hidden('locale', locale.id) + hidden('confirmation', confirmation) + hidden('action', action);
  const expiresText = (text, expiresAt) => text('ends') + ' <time dir="ltr" datetime="' + escape(expiresAt) + '">' +
    escape(expiresAt.slice(0, 10)) + '</time>';
  const connectionReference = (text, grantId) => '<p>' + text('connectionApprovalReference') + ' <bdi dir="ltr">' +
    latexMcpOAuthApprovalReference(grantId) + '</bdi></p>';
  const unavailableConnection = (response, locale) => errorPage(response, 404, locale, 'connectionUnavailable', 'unknownConnection',
    localizedPath(connectionsPath, locale));
  const addressField = text => '<label for="connection-address">' + text('address') + '</label>' +
    '<input id="connection-address" dir="ltr" type="url" size="34" value="' + escape(resource) + '" readonly>';

  function editConnectionProjects(text, locale, confirmation, grant, projects) {
    const hasConsentPermission = grant.allowComments || grant.allowReviewReplies || grant.allowEvidenceProposals ||
      grant.allowProjectCreate || grant.allowProjectWrite || grant.allowCreateComment;
    return '<details><summary>' + text('editProjects') + '</summary>' + settingsForm(locale, confirmation, 'update-connection') +
      hidden('grant_id', grant.grantId) + projectChoices(text, projects, grant, workingDraftChoice(text, grant.allowWorkingDraft) +
        (grant.allowHistory ? historyChoice(text, 'mcp-history-' + grant.grantId, true) +
          '<p>' + text('historyReconnect') + '</p>' : '')) +
      evidenceChoice(text, grant.allowEvidence) + proposalChoice(text, grant.allowProposals) +
      (grant.allowComments ? commentsChoice(text, true) : '') +
      (grant.allowReviewReplies ? reviewReplyChoice(text, true) : '') +
      (grant.allowCreateComment ? createCommentChoice(text, true, grant.allowComments) : '') +
      (grant.allowEvidenceProposals ? evidenceProposalChoice(text, true) : '') +
      (grant.allowProjectCreate ? projectMutationChoice(text, 'create', grant.grantId, { enabled: true }) : '') +
      (grant.allowProjectWrite ? projectMutationChoice(text, 'write', grant.grantId, { enabled: true }) : '') +
      (hasConsentPermission ? '<p>' + text('projectMutationSelection') + '</p>' : '') +
      '<button type="submit">' + text('saveProjects') + '</button></form></details>';
  }

  function projectExclusionControls(text, locale, confirmation, grant, projectId, fields = '') {
    if (!enableProjectExclusions || !grant.allProjects) return '';
    return '<div class="project-connection-controls">' +
      (grant.projectExcluded ? '<p>' + text('projectConnectionExcluded') + '</p>' : '') +
      settingsForm(locale, confirmation, grant.projectExcluded ? 'restore-project-connection' : 'remove-project-connection') +
      hidden('grant_id', grant.grantId) + hidden('project_id', projectId) + fields + '<button type="submit">' +
      text(grant.projectExcluded ? 'restoreProjectConnection' : 'removeProjectConnection') + '</button></form></div>';
  }

  function settingsHeader(locale, view, token, selection = '') {
    const text = languageText(locale);
    return languagePicker(locale, connectionsPath, view === 'tokens' ? hidden('view', 'tokens') : selection) +
      '<p>' + text('settingsAccount', { account: accountName(locale, token) }) + '</p><nav>' +
      '<a href="' + escape(localizedPath(connectionsPath, locale)) + '"' + (view === 'apps' ? ' aria-current="page"' : '') + '>' +
      text('connectedApps') + '</a><a href="' + escape(tokenPathFor(locale)) + '"' + (view === 'tokens' ? ' aria-current="page"' : '') + '>' +
      text('personalTokens') + '</a></nav>' + (view === 'tokens' ? '<p>' + addressField(text) + '</p>' : '');
  }

  function connectionSetup(text, open) {
    const hosts = [
      ['Claude', 'setupClaude', 'claude'],
      ['ChatGPT', 'setupChatGPT', 'chatgpt'],
      [null, 'setupOther', 'connect'],
    ];
    const cards = hosts.map(([name, prompt, anchor]) => {
      const label = name ?? text('setupOtherClients');
      return '<li><strong>' + label + '</strong><p>' + text(prompt) + '</p>' +
        '<a href="' + escape(site + '/latex-mcp/#' + anchor) + '" hreflang="en" target="_blank" rel="noopener noreferrer" aria-label="' +
        label + ' · ' + text('setupDocs') + ' (English)">' + text('setupDocs') + ' <span lang="en">(English)</span></a></li>';
    }).join('');
    return '<details class="connection-setup"' + (open ? ' open' : '') + '><summary>' + text('setupHeading') + '</summary><ol>' +
      '<li><div class="connection-address">' + addressField(text) +
      '<button class="primary" id="copy-connection-address" type="button">' + text('copyServerAddress') + '</button></div>' +
      '<p role="status" id="connection-copy-status" data-copied="' + text('serverAddressCopied') +
      '" data-manual="' + text('serverAddressCopyManual') + '"></p></li>' +
      '<li><strong>' + text('setupAdd') + '</strong><ul class="connection-hosts">' + cards + '</ul></li>' +
      '<li>' + text('setupAuthorize') + '</li><li>' + text('setupTest', { tool: 'get_connection_info' }) + '</li></ol></details>';
  }

  function showTokens(response, locale, token, principal) {
    const text = languageText(locale);
    const confirmation = accountCheckpointOwner(token, principal);
    const projects = projectsFor(principal);
    const titles = new Map(projects.map(project => [project.id, projectTitle(project)]));
    const projectLabel = id => '<bdi>' + escape(titles.get(id) ?? id) + '</bdi>';
    const permissionLabel = { source: 'tokenSource', review: 'tokenReview', propose: 'tokenPropose', evidence: 'evidenceConsent',
      'working-draft': 'workingDraftConsent', 'propose-evidence': 'evidenceProposalConsent', [latexMcpReadCommentsScope]: 'projectCommentsConsent',
      [latexMcpHistoryScope]: 'historyConsent', [latexMcpProjectCreateScope]: 'projectCreateConsent', [latexMcpProjectWriteScope]: 'projectWriteConsent',
      [latexMcpReplyScope]: 'reviewReplyConsent' };
    const permissionEntry = (entry, permission) => '<li>' +
      (permission === latexMcpCreateCommentScope ? tokenCommentConsent(text, entry) : text(permissionLabel[permission])) +
      (permission === latexMcpHistoryScope && entry.historyProjectIds?.length ? ' · ' + entry.historyProjectIds.map(projectLabel).join(' · ') : '') + '</li>';
    const tokenDetails = entry => entry.discoveryOnly ? text('tokenDiscoveryOnly')
      : expiresText(text, entry.expiresAt) + '<p>' + (entry.allProjects ? text('allProjects') + ' · ' + text('allProjectsDescription')
        : entry.projectIds.map(projectLabel).join(' · ')) +
      '</p><ul>' + entry.permissions.map(permission => permissionEntry(entry, permission)).join('') + '</ul>';
    const entries = personal.list(principal).map(entry => '<li><strong dir="auto">' + escape(entry.name) + '</strong> · ' +
      tokenDetails(entry) +
      settingsForm(locale, confirmation, 'revoke-token') + hidden('token_id', entry.id) +
      '<button type="submit">' + text('tokenRevoke') + '</button></form></li>').join('');
    const history = projects.some(project => project.role === 'owner')
      ? '<label class="choice"><input type="checkbox" name="permission" value="' + latexMcpHistoryScope +
        '" aria-describedby="pat-history-description"> ' + text('historyConsent') + '</label>' +
        '<p id="pat-history-description">' + text('historyDescription') + '</p>'
      : '';
    const workingDraft = projects.some(({ role }) => role === 'owner' || role === 'editor')
      ? '<label class="choice"><input type="checkbox" name="permission" value="working-draft"> ' + text('workingDraftConsent') + '</label>' : '';
    const create = settingsForm(locale, confirmation, 'create-token') +
      hidden('operation_id', randomBytes(32).toString('base64url')) +
      '<label for="token-name">' + text('tokenName') + '</label><input name="name" id="token-name" required type="text" maxlength="80">' +
      '<p><label for="token-days">' + text('tokenLifetime') + '</label><select name="days" id="token-days">' +
      [7, 30, 90].map(days => '<option value="' + days + '"' + (days === 30 ? ' selected' : '') + '>' + text('tokenDays', { days }) + '</option>').join('') +
      '</select></p>' + projectChoices(text, projects) +
      '<fieldset><legend>' + text('tokenPermissions') + '</legend>' +
      '<label class="choice"><input type="checkbox" name="permission" value="source" checked> ' + text('tokenSource') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="review"> ' + text('tokenReview') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="' + latexMcpReadCommentsScope + '"> ' +
      text('projectCommentsConsent') + ' ' + text('projectCommentsNeedReview') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="' + latexMcpReplyScope + '"> ' +
      text('reviewReplyConsent') + ' ' + text('projectCommentsNeedReview') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="' + latexMcpCreateCommentScope +
      '" aria-describedby="pat-create-comment-prerequisite"> ' + commentConsent(text, true) + '</label>' +
      '<p class="permission-description" id="pat-create-comment-prerequisite">' + text('tokenCreateCommentPrerequisite') + '</p>' +
      '<label class="choice"><input type="checkbox" name="permission" value="evidence"> ' + text('evidenceConsent') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="propose"> ' + text('tokenPropose') + '</label>' +
      '<label class="choice"><input type="checkbox" name="permission" value="propose-evidence"> ' + text('evidenceProposalConsent') + '</label>' +
      projectMutationChoice(text, 'create', 'pat', { personal: true }) + projectMutationChoice(text, 'write', 'pat', { personal: true }) +
      '<p id="pat-mutation-source">' + text('projectMutationNeedSource') + '</p></fieldset>' +
      (workingDraft || history ? advancedPermissions(text, { workingDraft, history }) : '') +
      '<button class="primary" type="submit">' + text('tokenCreate') + '</button></form>';
    return html(send, response, 200, locale, text('personalTokens'), settingsHeader(locale, 'tokens', token) + '<p>' + text('tokenDescription') + '</p>' +
      '<p>' + text('tokenPermissionHelp') + '</p>' +
      create + (entries ? '<ul class="access-list">' + entries + '</ul>' : '<p>' + text('noTokens') + '</p>') +
      '<p><a href="' + escape(workbench(locale)) + '">' + text('openWorkbench') + '</a></p>');
  }

  function showIssuedToken(response, locale, entry) {
    const text = languageText(locale);
    const commentPermission = entry.permissions?.includes(latexMcpCreateCommentScope) ? '<p>' + tokenCommentConsent(text, entry) + '</p>' : '';
    return html(send, response, 201, locale, text('tokenReady'), '<p>' + text('tokenOnce') + '</p><p><bdi>' + escape(entry.name) +
      '</bdi> · ' + expiresText(text, entry.expiresAt) + '</p>' + commentPermission + '<label for="issued-token">' + text('tokenReady') + '</label>' +
      '<input dir="ltr" class="credential" id="issued-token" type="text" autocomplete="off" spellcheck="false" readonly value="' + escape(entry.token) + '">' +
      '<button class="primary" id="copy-token" type="button">' + text('tokenCopy') + '</button>' +
      '<span class="token-status" role="status" hidden id="copy-status">' + text('tokenCopied') + '</span><p><a href="' +
      escape(tokenPathFor(locale)) + '">' + text('back') + '</a></p>', undefined, tokenCopyScript);
  }

  function savedChangesSettingsPath(locale, projectId, grantId, after) {
    return localizedPath(connectionsPath, locale, { project_id: projectId, saved_changes: grantId, ...(after && { after }) }) + '#saved-changes';
  }

  function compileSettingsPath(locale, projectId, grantId, after) {
    return localizedPath(connectionsPath, locale, { project_id: projectId, browser_compile: grantId, ...(after && { after }) }) +
      '#browser-compile-' + grantId;
  }

  function teamCompileControls(text, locale, browser, projectId, after) {
    const { enabled, available } = compileRequests.readTeamApproval(browser, { projectId });
    const form = enabled || available
      ? settingsForm(locale, browser.confirmation, enabled ? 'withdraw-team-browser-compile' : 'approve-team-browser-compile') +
        hidden('project_id', projectId) + (after ? hidden('after', after) : '') +
        '<button type="submit">' + text(enabled ? 'browserCompileTeamWithdraw' : 'browserCompileTeamApprove') + '</button></form>'
      : '';
    return '<section id="browser-compile-team"><h2>' + text('browserCompileTeamLabel') + '</h2><p>' +
      text(available ? 'browserCompileTeamDescription' : 'browserCompileUnavailable') + '</p>' + form + '</section>';
  }

  function compileControls(text, locale, browser, projectId, grantId, after, opened, isOwner) {
    let approval;
    try { approval = compileRequests.readApproval(browser, { projectId, grantId }); }
    catch (error) {
      if (error.code === 'access-denied' || error.code === 'sign-in-required') return '';
      throw error;
    }
    const action = approval.enabled ? 'withdraw-browser-compile' : 'approve-browser-compile';
    const form = approval.enabled || approval.available
      ? settingsForm(locale, browser.confirmation, action) + hidden('project_id', projectId) + hidden('grant_id', grantId) +
        (after ? hidden('after', after) : '') + '<button type="submit">' +
        text(approval.enabled ? 'browserCompileWithdraw' : 'browserCompileApprove') + '</button></form>'
      : '';
    const description = approval.available ? 'browserCompileDescription' : approval.waitingForOwner
      ? 'browserCompileTeamRequired' : 'browserCompileUnavailable';
    const pdf = isOwner && compileRequests.readPdfPageApproval?.(browser, { projectId, grantId });
    const pageControls = pdf?.available ? '<h3>' + text('trustedPdfPagesLabel') + '</h3><p>' + text('trustedPdfPagesDescription') + '</p>' +
      settingsForm(locale, browser.confirmation, pdf.enabled ? 'withdraw-trusted-pdf' : 'approve-trusted-pdf') +
      hidden('project_id', projectId) + hidden('grant_id', grantId) + hidden('approval_generation', pdf.generation) +
      (after ? hidden('after', after) : '') +
      '<button type="submit">' + text(pdf.enabled ? 'trustedPdfPagesWithdraw' : 'trustedPdfPagesApprove') + '</button></form>' : '';
    return '<details id="browser-compile-' + grantId + '"' + (opened ? ' open' : '') + '><summary>' + text('browserCompileLabel') + '</summary>' +
      '<p>' + text(description) + '</p>' + form + pageControls + '</details>';
  }

  const savedChangesMessage = code => code === 'saved-changes-aborted' ? 'savedChangesCanceled' :
    code === 'revision-conflict' ? 'savedChangesStale' : code === 'saved-changes-busy' ? 'savedChangesBusy' : 'savedChangesUnavailable';

  async function savedChangesControls(text, locale, browser, selection, after) {
    const { projectId, grantId } = selection;
    let options;
    try { options = await savedChanges.options(browser, selection); }
    catch (error) {
      const status = savedChangesStatuses.get(error.code);
      if (!status) throw error;
      return '<p role="status">' + text(savedChangesMessage(error.code)) + '</p>';
    }
    if (!options) return '<p>' + text('savedChangesUnavailable') + '</p>';
    const startForm = action => settingsForm(locale, browser.confirmation, action) + hidden('project_id', projectId) +
      hidden('grant_id', grantId) + (after ? hidden('after', after) : '');
    const withdrawal = startForm('withdraw-saved-changes') + '<button type="submit">' + text('savedChangesWithdraw') + '</button></form>';
    if (options.preparing) return '<p role="status">' + text('savedChangesPreparing') + '</p>' + withdrawal;
    const { headRevision, toSave, fromSaves, toSaves, files, report } = options;
    const numbers = new Intl.NumberFormat(locale.tag);
    const dates = new Intl.DateTimeFormat(locale.tag, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric',
      minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });
    const date = value => escape(dates.format(new Date(value)));
    const reportControls = report ? '<p class="saved-changes-report">' + text('savedChangesReport', {
      path: report.path, from: numbers.format(report.fromSave), to: numbers.format(report.toSave),
    }) + ' · ' + text('ends') + ' <time dir="auto" datetime="' + escape(report.expiresAt) + '">' + date(report.expiresAt) + '</time></p>' +
      (report.includeDiffText === true ? '<p>' + text('savedChangesDiffTextActive') + '</p>' : '') +
      withdrawal : '';
    const versions = toSaves ?? fromSaves;
    if (versions.length < (toSaves ? 2 : 1) || !files.length) return reportControls + '<p>' + text('savedChangesUnavailable') + '</p>';
    const versionOptions = selected => versions.map(({ save, savedAt }) =>
      '<option value="' + escape(save) + '"' + (save === selected ? ' selected' : '') + '>' +
      escape(numbers.format(save)) + ' · ' + date(savedAt) + '</option>').join('');
    const targetField = toSaves ? '<label for="saved-changes-target">' + text('savedChangesToVersion') +
      '</label><select id="saved-changes-target" name="to_save" required>' + versionOptions(toSave) + '</select>' : '';
    return reportControls + '<p>' + text('savedChangesDuration') + '</p>' +
      startForm('approve-saved-changes') + (toSaves ? '' : hidden('to_save', toSave)) + hidden('expected_revision', headRevision) +
      '<fieldset class="saved-changes-fields"><legend>' + text('savedChangesTo', { save: numbers.format(toSave) }) + '</legend>' +
      '<label for="saved-changes-file">' + text('savedChangesFile') + '</label><select id="saved-changes-file" name="path" required>' +
      '<option value="" disabled selected>' + text('savedChangesChooseFile') + '</option>' +
      files.map(path => '<option dir="auto" value="' + escape(path) + '">' + escape(path) + '</option>').join('') + '</select>' +
      '<label for="saved-changes-base">' + text('savedChangesFrom') + '</label><select id="saved-changes-base" name="from_save" required>' +
      '<option value="" disabled selected>' + text('savedChangesChooseFrom') + '</option>' +
      versionOptions() + '</select>' + targetField +
      '<label class="choice"><input type="checkbox" name="include_diff_text" value="1" autocomplete="off"> ' +
      text('savedChangesIncludeDiffText') + '</label>' +
      '</fieldset><button class="primary" type="submit">' + text('savedChangesApprove') + '</button></form>';
  }

  async function showConnections(response, locale, params, token, principal) {
    const projects = projectsFor(principal);
    const projectId = value(params, 'project_id');
    const role = projectId === null ? null : snapshots.projectRole(principal, projectId);
    const comparison = projectId === null || !savedChanges ? null : value(params, 'saved_changes');
    if (projectId !== null && (!['owner', 'editor', 'viewer'].includes(role) || (comparison !== null && role !== 'owner'))) {
      return errorPage(response, 403, locale, 'projectUnavailable', 'chooseOwned', localizedPath(connectionsPath, locale));
    }
    const selected = projectId === null ? null : projects.find(({ id }) => id === projectId) ?? { id: projectId, role };
    const filterChoices = selected && !projects.includes(selected) ? [...projects, selected] : projects;
    const titles = new Map(filterChoices.map(project => [project.id, projectTitle(project)]));
    const confirmation = accountCheckpointOwner(token, principal);
    const after = value(params, 'after') ?? '';
    const current = () => ({ ...principal, checkpointOwner: confirmation });
    const ownedProject = savedChanges && role === 'owner';
    const manageProjectExclusions = enableProjectExclusions && selected !== null;
    const page = grants.listOwned(confirmation, current, after, projectId, { showExcluded: manageProjectExclusions });
    const shownGrants = page.grants;
    const projectGrant = grant => Boolean(grant.projectIds || grant.allProjects);
    const testGrantId = value(params, 'test_connection');
    const testGrant = testGrantId === null ? null : shownGrants.find(grant =>
      grant.grantId === testGrantId && projectGrant(grant) && !grant.projectExcluded);
    const testUnavailable = testGrantId !== null && !testGrant;
    // A different GET URL refreshes the signed status even when the browser is already at the result fragment.
    const testAttempt = randomBytes(9).toString('base64url');
    const showProjectPicker = filterChoices.length > 0 && (selected || shownGrants.length > 0 ||
      projects.some(project => project.role === 'owner' || project.role === 'editor'));
    const firstAccountPage = projectId === null && !after;
    const returnGrant = firstAccountPage || manageProjectExclusions ? value(params, 'return_grant') : null;
    const restoreFocus = connectionIdPattern.test(returnGrant ?? '');
    const focusedGrant = restoreFocus ? shownGrants.find(grant => grant.grantId === returnGrant) : undefined;
    const returnId = ' id="' + connectionReturnAnchor + '"';
    const returnTarget = returnId + ' tabindex="-1"';
    const openedSavedChanges = ownedProject ? comparison : null;
    const manageCompile = compileRequests && ['owner', 'editor'].includes(role);
    const openedCompile = manageCompile ? value(params, 'browser_compile') : null;
    const text = languageText(locale);
    const verificationDate = new Intl.DateTimeFormat(locale.tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
    const canOfferSavedChanges = grant => savedChanges && grant.allowHistory === true && !grant.allProjects;
    const hasSavedChanges = grant => ownedProject && canOfferSavedChanges(grant) && grant.projectIds?.includes(projectId);
    const opened = shownGrants.find(grant => grant.grantId === openedSavedChanges && hasSavedChanges(grant));
    let openedControls;
    if (opened) {
      openedControls = await savedChangesControls(text, locale, { token, confirmation }, { projectId, grantId: opened.grantId }, after);
      const session = current();
      if (session?.checkpointOwner !== confirmation) return errorPage(response, 409, locale, 'accountChanged', 'restartFromApp');
      if (snapshots.projectRole(session, projectId) !== 'owner') {
        return errorPage(response, 403, locale, 'projectUnavailable', 'chooseOwned', localizedPath(connectionsPath, locale));
      }
    }
    const timestamp = (label, value) => text(label) + ' <time datetime="' + escape(value) + '">' +
      escape(verificationDate.format(new Date(value))) + ' UTC</time>';
    const connectionEntry = (grant, { returnGrantId, focused } = {}) => {
      const grantField = hidden('grant_id', grant.grantId);
      const usesProjectScope = projectGrant(grant);
      const scope = usesProjectScope ? '<p>' + (grant.allProjects ? text('allProjects') + ' · ' + text('allProjectsDescription')
        : grant.projectIds.map(id => '<bdi>' + escape(titles.get(id) ?? id) + '</bdi>').join(' · ')) +
        '</p>' + (grant.allowComments ? '<p>' + text('projectCommentsActive') + '</p>' : '') +
        (grant.allowReviewReplies ? '<p>' + text('reviewReplyConsent') + '</p>' : '') +
        (grant.allowCreateComment ? '<p>' + commentConsent(text, grant.allowComments) + '</p>' : '') +
        (grant.allowHistory ? '<p>' + text('historyActive') + '</p>' : '') +
        (grant.allowProjectCreate ? '<p>' + text('projectCreateActive') + '</p>' : '') +
        (grant.allowProjectWrite ? '<p>' + text('projectWriteActive') + '</p>' : '') +
        editConnectionProjects(text, locale, confirmation, grant, projects)
        : '<p><bdi>' + escape(titles.get(grant.projectId) ?? grant.projectId) + '</bdi> · ' +
          (grant.taskIds.length ? text('sharedTasks', { ids: grant.taskIds.join(', ') }) : text('noActiveTasks')) + '</p>' +
          (grant.sourceFiles?.length ? '<details><summary>' + text('approvedFiles') + '</summary><ul>' +
            grant.sourceFiles.map(({ path }) => '<li><bdi>' + escape(path) + '</bdi></li>').join('') + '</ul></details>' : '');
      const projectExclusion = manageProjectExclusions
        ? projectExclusionControls(text, locale, confirmation, grant, projectId, after ? hidden('after', after) : '') : '';
      let changes = '';
      if (hasSavedChanges(grant)) {
        changes = opened === grant
          ? '<section class="comparison" aria-labelledby="saved-changes"><h2 id="saved-changes">' +
            text('savedChangesLabel') + '</h2>' + openedControls + '</section>'
          : '<p><a href="' + escape(savedChangesSettingsPath(locale, projectId, grant.grantId, after)) + '">' + text('savedChangesLabel') + '</a></p>';
      }
      const compile = manageCompile && !grant.allProjects && grant.projectIds?.includes(projectId)
        ? compileControls(text, locale, { token, confirmation }, projectId, grant.grantId, after, openedCompile === grant.grantId, role === 'owner') : '';
      const verified = Number.isFinite(Date.parse(grant.lastVerifiedAt)) ? grant.lastVerifiedAt : null;
      const used = Number.isFinite(Date.parse(grant.lastUsedAt)) ? grant.lastUsedAt : null;
      const checked = grant === testGrant;
      const usageStatus = used ? '<p class="connection-usage">' + timestamp('connectionLastUsed', used) + '</p>' : '';
      const verificationStatus = !used || verified || checked ? '<p class="connection-status"' +
        (checked ? ' id="' + connectionTestAnchor + '" tabindex="-1" role="status"' : '') + '>' +
        (verified ? text('connectionVerified') + ' · ' + timestamp('connectionLastVerified', verified) : text('connectionAwaitingProbe')) +
        '</p>' : '';
      const connectionCheck = usesProjectScope && !grant.projectExcluded ? '<div class="connection-check">' + usageStatus +
        verificationStatus + '<form method="get" action="' + connectionsPath + '#' + connectionTestAnchor +
        '">' + hidden('locale', locale.id) + hidden('test_connection', grant.grantId) + hidden('check_attempt', testAttempt) +
        (projectId === null ? '' : hidden('project_id', projectId)) + (after ? hidden('after', after) : '') +
        '<button type="submit">' + text('testConnection') + '</button></form></div>' : '';
      return '<li' + (focused ? returnTarget : '') + '><strong dir="auto">' + clientLabel(grant) + '</strong> · ' + text(usesProjectScope ? 'projectAccess' : 'limitedAccess') +
        ' · ' + expiresText(text, grant.expiresAt) + connectionCheck + scope + connectionReference(text, grant.grantId) + projectExclusion + changes + compile +
        settingsForm(locale, confirmation, 'revoke-connection') + grantField +
        (projectId !== null ? hidden('project_id', projectId) : '') + (returnGrantId ? hidden('return_grant', returnGrantId) : '') +
        '<button type="submit">' + text(projectExclusion || opened === grant ? 'revokeEntireConnection' : 'revoke') + '</button></form></li>';
    };
    const groups = Map.groupBy(shownGrants, grant => {
      if (!firstAccountPage) return grant;
      // The metadata name is persisted only for signed approvals of a verified metadata client.
      return verifiedClient(grant) ? grant.clientId : grant;
    });
    const entries = [...groups.values()].map(group => {
      if (group.length === 1) return connectionEntry(group[0], { focused: group[0] === focusedGrant });
      const focused = group.includes(focusedGrant);
      return '<li><details class="connection-approvals"' + (focused || group.includes(testGrant) ? ' open' : '') + '><summary' + (focused ? returnId : '') +
        '><strong dir="auto">' + clientLabel(group[0]) + '</strong> · ' +
        text('connectionApprovals', { count: group.length.toLocaleString(locale.tag) }) + '</summary><ul class="access-list">' +
        group.map((grant, index) => connectionEntry(grant, { returnGrantId: (group[index + 1] ?? group[index - 1]).grantId })).join('') +
        '</ul></details></li>';
    }).join('');
    const selectedProject = projectId === null ? {} : { project_id: projectId };
    const next = page.next && localizedPath(connectionsPath, locale, { ...selectedProject, after: page.next });
    const selection = (projectId !== null ? hidden('project_id', projectId) : '') + (after ? hidden('after', after) : '') +
      (openedSavedChanges ? hidden('saved_changes', openedSavedChanges) : '');
    const fallbackTarget = restoreFocus && !focusedGrant ? returnTarget : '';
    return html(send, response, testUnavailable ? 404 : 200, locale, text('aiConnections'), settingsHeader(locale, 'apps', token, selection) +
      connectionSetup(text, !shownGrants.length) +
      (showProjectPicker ? projectPicker(locale, filterChoices, selected, connectionsPath) : '') +
      (testUnavailable ? '<p id="' + connectionTestAnchor + '" class="connection-status" tabindex="-1" role="status">' +
        text('connectionCheckUnavailable') + '</p>' : '') +
      (manageCompile && role === 'owner' ? teamCompileControls(text, locale, { token, confirmation }, projectId, after) : '') +
      (projects.length ? '' : '<p>' + text('ownerSourceAccess') + '</p>') +
      (shownGrants.length ? '<p>' + text('projectMutationReconnect') + '</p>' : '') +
      (entries ? '<ul class="access-list"' + fallbackTarget + '>' + entries + '</ul>' : '<p' + fallbackTarget + '>' + text('emptyConnections') + '</p>') +
      (next ? '<p><a href="' + escape(next) + '">' + text('more') + '</a></p>' : '') +
      '<p><a href="' + escape(workbench(locale)) + '">' + text('openWorkbench') + '</a></p>', undefined, addressCopyScript);
  }

  function showActivityConnection(response, locale, selection, token, principal) {
    const { project_id: projectId, activity_connection: activityConnection } = selection;
    const confirmation = accountCheckpointOwner(token, principal);
    const current = () => currentSettingsSession(token);
    const grant = grants.ownedActivityConnections(confirmation, current, projectId, [activityConnection],
      { showExcluded: enableProjectExclusions }).get(activityConnection);
    if (!grant) return unavailableConnection(response, locale);
    const projects = projectsFor(principal);
    const text = languageText(locale);
    const project = projects.find(({ id }) => id === projectId) ?? { id: projectId };
    const context = hidden('project_id', projectId) + hidden('activity_connection', activityConnection);
    const controls = grant.allProjects
      ? projectExclusionControls(text, locale, confirmation, grant, projectId, hidden('activity_connection', activityConnection))
      : editConnectionProjects(text, locale, confirmation, grant, projects);
    return html(send, response, 200, locale, text('aiConnections'), settingsHeader(locale, 'apps', token, context) +
      '<p>' + text('project') + ' · <bdi>' + escape(projectTitle(project)) + '</bdi></p>' +
      '<ul class="access-list"><li id="' + connectionReturnAnchor + '" tabindex="-1"><strong dir="auto">' + clientLabel(grant) +
      '</strong> · ' + text(grant.allProjects ? 'allProjects' : 'selectedProjects') + ' · ' + expiresText(text, grant.expiresAt) +
      connectionReference(text, grant.grantId) + controls + '</li></ul>' +
      '<p><a href="' + escape(workbench(locale)) + '">' + text('openWorkbench') + '</a></p>');
  }

  function resourceBinding(params) {
    const clientId = value(params, 'client_id');
    const target = value(params, 'resource');
    // This issuer has one protected resource. Some CIMD clients omit the optional
    // RFC 8707 indicator. Keep explicit values intact for exact audience checks.
    const useDefault = target === null && clientMetadata && !clients.has(clientId);
    return { clientId, resource: useDefault ? resource : target };
  }

  async function servePage(response, url, locale, token, principal, address) {
    const params = url.searchParams;
    if (url.pathname === connectionsPath) {
      const view = value(params, 'view');
      if (view !== null && view !== 'tokens') throw Object.assign(new Error('Invalid settings view'), { code: 'mcp-authorization-input' });
      const activityConnection = value(params, 'activity_connection');
      if (activityConnection !== null) {
        const projectId = value(params, 'project_id');
        if (!requestIdPattern.test(activityConnection) || !validMcpOAuthProjects([projectId], 1, 1) ||
            [...params.keys()].some(key => !['project_id', 'activity_connection', 'locale', 'account-status'].includes(key))) {
          throw Object.assign(new Error('Invalid activity connection selection'), { code: 'mcp-authorization-input' });
        }
        const selection = { project_id: projectId, activity_connection: activityConnection };
        if (!principal) return signInPage(response, locale, connectionsPath, undefined, undefined, selection);
        return showActivityConnection(response, locale, selection, token, principal);
      }
      if (!principal) return signInPage(response, locale, connectionsPath, undefined, view);
      return view === 'tokens' ? showTokens(response, locale, token, principal) : showConnections(response, locale, params, token, principal);
    }
    const requestId = value(params, 'request_id');
    if (requestId !== null) {
      if (!requestIdPattern.test(requestId)) throw Object.assign(new Error('Invalid request ID'), { code: 'mcp-authorization-input' });
      if (!principal) return signInPage(response, locale, authorizePath, requestId);
      const mode = value(params, 'scope_mode');
      return mode === 'selected' || params.has('project_id') ? consentPage(response, locale, requestId, params, token, principal)
        : projectConsentPage(response, locale, requestId, token, principal);
    }
    const input = {
      ...resourceBinding(params), redirectUri: value(params, 'redirect_uri'), scope: value(params, 'scope'),
      responseType: value(params, 'response_type'), codeChallenge: value(params, 'code_challenge'),
      codeChallengeMethod: value(params, 'code_challenge_method'), state: value(params, 'state'),
    };
    const candidate = clientMetadata && !clients.has(input.clientId) && input.resource === resource && input.responseType === 'code' &&
      input.codeChallengeMethod === 'S256' && requestIdPattern.test(input.codeChallenge) ? await clientMetadata.client(input.clientId, { source: address }) : null;
    const started = authorization.start(input, candidate, { clientAddress: address, accountId: sessions.principal(token)?.accountId });
    return send(response, 303, null, { Location: resume(started.requestId, locale) });
  }

  async function exchange(request, response, params) {
    const grantType = value(params, 'grant_type');
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
      reportExchange('grant-type');
      return send(response, 400, { error: 'unsupported_grant_type' });
    }
    const binding = resourceBinding(params);
    const input = grantType === 'authorization_code'
      ? { ...binding, redirectUri: value(params, 'redirect_uri'), code: value(params, 'code'), codeVerifier: value(params, 'code_verifier') }
      : { ...binding, refreshToken: value(params, 'refresh_token'), scope: value(params, 'scope') };
    // RFC 6749 §3.2 treats a parameter without a value as omitted. Still reject duplicates.
    const assertion = value(params, 'client_assertion') || null;
    const assertionType = value(params, 'client_assertion_type') || null;
    const unexpectedCredentials = request.headers.authorization !== undefined || Boolean(value(params, 'client_secret'));
    const invalidClient = oauthStage => { throw Object.assign(new Error('MCP client authentication failed.'), { code: 'mcp-invalid-client', oauthStage }); };
    let authenticated;
    if (clientMetadata && !clients.has(input.clientId)) {
      const source = clientAddress(request);
      authenticated = authorization.metadataForToken(input, grantType);
      let profile;
      try { profile = await clientMetadata.client(authenticated.clientId, { source }); }
      catch (error) {
        if (error.code === 'mcp-client-metadata-id-mismatch') authorization.withdrawMetadataRefresh(authenticated);
        throw error;
      }
      if (!profile.redirectUris.has(authenticated.redirectUri) ||
          (grantType === 'refresh_token' && !profile.canRefresh)) invalidClient('metadata');
      if (unexpectedCredentials) invalidClient('credentials');
      // Never retry a partial or invalid assertion as a public request. A public
      // exchange needs an explicit client ID and the same callback and S256 proof.
      const signed = assertion !== null || assertionType !== null;
      const method = signed ? 'private_key_jwt' : 'none';
      if (!profile.authMethods.includes(method) || !authenticated.authMethod.split(' ').includes(method)) {
        invalidClient(signed ? 'assertion-type' : 'assertion-omitted');
      }
      authenticated.selectedMethod = method;
      if (signed) {
        if (!assertion || assertionType !== CLIENT_ASSERTION_TYPE) invalidClient(assertion ? 'assertion-type' : 'assertion-omitted');
        await verifyClientAssertion({
          assertion, clientId: profile.clientId, issuer: api, tokenEndpoint: metadata.token_endpoint,
          jwks: profile.jwks, jwksUri: profile.jwksUri, signingAlg: profile.signingAlg,
          fetchJwks: (url, options) => clientMetadata.jwks(url, { ...options, source }), consumeJti: authorization.consumeAssertionId, now,
        });
      } else if (!input.clientId) invalidClient('client');
      input.clientId = authenticated.clientId;
    } else if (unexpectedCredentials || assertion !== null || assertionType !== null) invalidClient('credentials');
    const tokens = grantType === 'authorization_code' ? authorization.exchange(input, authenticated) : authorization.refresh(input, authenticated);
    return send(response, 200, tokens, { Pragma: 'no-cache' });
  }

  function savedChangesFailure(response, locale, error, target) {
    const status = savedChangesStatuses.get(error.code);
    if (!status) throw error;
    const text = languageText(locale);
    return html(send, response, status, locale, text('savedChangesLabel'),
      '<p role="status">' + text(savedChangesMessage(error.code)) + '</p><p><a href="' +
      escape(target) + '">' + text('connectedApps') + '</a></p>');
  }

  async function submitSavedChanges(request, response, locale, params, action, principal, browser) {
    const grantId = value(params, 'grant_id');
    const projectId = value(params, 'project_id');
    const after = value(params, 'after') ?? '';
    const settings = localizedPath(connectionsPath, locale);
    if (!projectId || !connectionIdPattern.test(grantId ?? '') || (after && !connectionIdPattern.test(after))) {
      return errorPage(response, 400, locale, 'checkRequest', 'savedChangesUnavailable', settings);
    }
    if (!projectsFor(principal, true).some(project => project.id === projectId && project.role === 'owner')) {
      return errorPage(response, 403, locale, 'accessUnavailable', 'chooseOwned', settings);
    }

    const target = savedChangesSettingsPath(locale, projectId, grantId, after);
    const selection = { projectId, grantId };
    const redirect = () => send(response, 303, null, { Location: target });
    if (request.aborted || response.destroyed) return;
    if (action === 'withdraw-saved-changes') {
      try {
        return savedChanges.withdraw(browser, selection) ? redirect()
          : errorPage(response, 404, locale, 'checkRequest', 'savedChangesUnavailable', target);
      } catch (error) { return savedChangesFailure(response, locale, error, target); }
    }

    function savedNumber(key) {
      const parameter = value(params, key) ?? '';
      const number = Number(parameter);
      return /^[1-9]\d*$/u.test(parameter) && Number.isSafeInteger(number) ? number : null;
    }
    const fromSave = savedNumber('from_save');
    const toSave = savedNumber('to_save');
    const expectedRevision = savedNumber('expected_revision');
    const diffTextChoice = value(params, 'include_diff_text');
    let path;
    try { path = projectPath(value(params, 'path')); } catch { /* Rejected below. */ }
    if (!fromSave || !toSave || !expectedRevision || Math.max(fromSave, toSave) > expectedRevision ||
        (diffTextChoice !== null && diffTextChoice !== '1') || !path?.isWellFormed() || !/\.(?:tex|bib)$/iu.test(path)) {
      return errorPage(response, 400, locale, 'checkRequest', 'savedChangesUnavailable', target);
    }
    if (fromSave === toSave) return errorPage(response, 400, locale, 'checkRequest', 'savedChangesDistinct', target);

    const controller = new AbortController();
    const disconnected = () => controller.abort();
    request.once('aborted', disconnected);
    response.once('close', disconnected);
    try {
      await savedChanges.approve(browser, { ...selection, path, fromSave, toSave, expectedRevision,
        ...(diffTextChoice === '1' && { includeDiffText: true }) }, controller.signal);
      if (!controller.signal.aborted && !response.destroyed) return redirect();
    } catch (error) {
      if (controller.signal.aborted || response.destroyed) return;
      return savedChangesFailure(response, locale, error, target);
    } finally {
      request.off('aborted', disconnected);
      response.off('close', disconnected);
    }
  }

  function submitSettings(request, response, locale, params, token) {
    const principal = sessions.principal(token);
    if (!principal) throw Object.assign(new Error('Account settings require sign-in'), { code: 'sign-in-required' });
    const confirmation = value(params, 'confirmation');
    const expected = accountCheckpointOwner(token, principal);
    if (!requestIdPattern.test(confirmation ?? '') || !timingSafeEqual(Buffer.from(confirmation), Buffer.from(expected))) {
      throw Object.assign(new Error('Account session changed'), { code: 'review-session-changed' });
    }
    const action = value(params, 'action');
    const afterWrite = (location) => send(response, 303, null, { Location: location });
    if (savedChanges && (action === 'approve-saved-changes' || action === 'withdraw-saved-changes')) {
      return submitSavedChanges(request, response, locale, params, action, principal, { token, confirmation });
    }
    const teamCompileAction = action === 'approve-team-browser-compile' || action === 'withdraw-team-browser-compile';
    const pdfAction = compileRequests?.setPdfPageApproval && (action === 'approve-trusted-pdf' || action === 'withdraw-trusted-pdf');
    if (compileRequests && (teamCompileAction || pdfAction || action === 'approve-browser-compile' || action === 'withdraw-browser-compile')) {
      const projectId = value(params, 'project_id');
      const grantId = value(params, 'grant_id');
      const after = value(params, 'after') ?? '';
      const settings = localizedPath(connectionsPath, locale);
      if (!projectId || (teamCompileAction ? grantId !== null : !connectionIdPattern.test(grantId ?? '')) ||
          (after && !connectionIdPattern.test(after))) {
        return errorPage(response, 400, locale, 'checkRequest', 'browserCompileUnavailable', settings);
      }
      try {
        const browser = { token, confirmation };
        if (teamCompileAction) {
          compileRequests.setTeamApproval(browser, { projectId, enabled: action === 'approve-team-browser-compile' });
          return afterWrite(localizedPath(connectionsPath, locale, { project_id: projectId, ...(after && { after }) }) + '#browser-compile-team');
        }
        if (pdfAction) {
          compileRequests.setPdfPageApproval(browser, { projectId, grantId, enabled: action === 'approve-trusted-pdf',
            generation: value(params, 'approval_generation') });
          return afterWrite(compileSettingsPath(locale, projectId, grantId, after));
        }
        // Withdrawal in this form still refers to the signed account's eligible connection.
        compileRequests.readApproval(browser, { projectId, grantId });
        compileRequests.setApproval(browser, { projectId, grantId, enabled: action === 'approve-browser-compile' });
      } catch (error) {
        if (error.code === 'trusted-pdf-approval-changed') return errorPage(response, 409, locale, 'checkRequest',
          'trustedPdfPagesChanged', compileSettingsPath(locale, projectId, grantId, after));
        if (error.code === 'access-denied') return errorPage(response, 403, locale, 'accessUnavailable', 'browserCompileUnavailable', settings);
        if (error.code === 'compile-team-approval-required') return errorPage(response, 403, locale, 'accessUnavailable', 'browserCompileTeamRequired', settings);
        if (error.code === 'compile-request-input') return errorPage(response, 400, locale, 'checkRequest', 'browserCompileUnavailable', settings);
        throw error;
      }
      return afterWrite(compileSettingsPath(locale, projectId, grantId, after));
    }
    if (action === 'create-token') {
      const scope = projectScope(params);
      const entry = personal.create(principal, {
        name: value(params, 'name'), days: Number(value(params, 'days')),
        ...scope, permissions: params.getAll('permission').filter(permission =>
          scope.allProjects ? permission !== 'working-draft' && permission !== latexMcpHistoryScope : permission !== latexMcpProjectCreateScope),
        operationId: value(params, 'operation_id') ?? undefined,
      });
      return showIssuedToken(response, locale, entry);
    }
    if (action === 'revoke-token') {
      return personal.revoke(principal, value(params, 'token_id')) ? afterWrite(tokenPathFor(locale))
        : errorPage(response, 404, locale, 'connectionUnavailable', 'unknownConnection', tokenPathFor(locale));
    }
    const current = () => currentSettingsSession(token);
    const grantId = value(params, 'grant_id');
    const settings = localizedPath(connectionsPath, locale);
    if (action === 'remove-project-connection' || action === 'restore-project-connection') {
      if (!enableProjectExclusions) return unavailableConnection(response, locale);
      const projectId = value(params, 'project_id');
      const after = value(params, 'after') ?? '';
      const activityConnection = value(params, 'activity_connection');
      if ((after && !connectionIdPattern.test(after)) || (activityConnection !== null && (after || !requestIdPattern.test(activityConnection)))) {
        return errorPage(response, 400, locale, 'checkRequest', 'projectSelectionError', settings);
      }
      if (!grants.setProjectExcluded(grantId, projectId, confirmation, current, action === 'remove-project-connection', activityConnection)) {
        return unavailableConnection(response, locale);
      }
      const destination = activityConnection === null ? { ...(after && { after }), return_grant: grantId }
        : { activity_connection: activityConnection };
      return afterWrite(localizedPath(connectionsPath, locale, { project_id: projectId, ...destination }) + '#' + connectionReturnAnchor);
    }
    if (action === 'update-connection') {
      const scope = projectScope(params);
      const proposals = value(params, 'allow_proposals') === '1';
      const evidence = value(params, 'allow_evidence') === '1';
      const workingDraft = value(params, 'allow_working_draft') === '1' && !scope.allProjects;
      const evidenceProposals = value(params, 'allow_evidence_proposals') === '1';
      const comments = value(params, 'allow_comments') === '1';
      const reviewReplies = value(params, 'allow_review_replies') === '1';
      const createComment = value(params, 'allow_create_comment') === '1';
      const history = value(params, 'allow_history') === '1' && !scope.allProjects;
      const projectCreate = value(params, 'allow_project_create') === '1' && scope.allProjects === true;
      const projectWrite = value(params, 'allow_project_write') === '1';
      const updated = grants.updateProjects(grantId, scope.projectIds, confirmation, current, { allProjects: scope.allProjects === true,
        ...((proposals || value(params, 'proposal_choice') === '1') && { allowProposals: proposals }),
        ...((evidence || value(params, 'evidence_choice') === '1') && { allowEvidence: evidence }),
        ...((workingDraft || value(params, 'working_draft_choice') === '1') && { allowWorkingDraft: workingDraft }),
        ...((evidenceProposals || value(params, 'evidence_proposal_choice') === '1') && { allowEvidenceProposals: evidenceProposals }),
        ...((comments || value(params, 'comments_choice') === '1') && { allowComments: comments }),
        ...((reviewReplies || value(params, 'review_replies_choice') === '1') && { allowReviewReplies: reviewReplies }),
        ...((createComment || value(params, 'create_comment_choice') === '1') && { allowCreateComment: createComment }),
        ...((history || value(params, 'history_choice') === '1') && { allowHistory: history }),
        ...((projectCreate || value(params, 'project_create_choice') === '1') && { allowProjectCreate: projectCreate }),
        ...((projectWrite || value(params, 'project_write_choice') === '1') && { allowProjectWrite: projectWrite }) });
      return updated ? afterWrite(settings) : errorPage(response, 404, locale, 'connectionUnavailable', 'unknownConnection', settings);
    }
    if (action !== null && action !== 'revoke-connection') {
      throw Object.assign(new Error('Invalid settings action'), { code: 'mcp-authorization-input' });
    }
    const projectId = value(params, 'project_id');
    const returnGrant = projectId === null ? value(params, 'return_grant') : null;
    if (!grants.revoke(grantId, confirmation, current)) {
      return errorPage(response, 404, locale, 'connectionUnavailable', 'unknownConnection', settings);
    }
    if (projectId) return afterWrite(localizedPath(connectionsPath, locale, { project_id: projectId }));
    if (returnGrant !== grantId && connectionIdPattern.test(returnGrant ?? '')) {
      return afterWrite(localizedPath(connectionsPath, locale, { return_grant: returnGrant }) + '#' + connectionReturnAnchor);
    }
    return afterWrite(settings);
  }

  async function submit(request, response, path, locale, token) {
    const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (path !== tokenPath && request.headers.origin !== api) return early(403, 'request-origin');
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      return early(415, 'invalid_request');
    }
    if (Number(request.headers['content-length']) > maxFormBytes) return early(413, 'invalid_request');
    if (activeForms >= 8) return send(response, 503, { error: 'temporarily_unavailable' }, { Connection: 'close', 'Retry-After': '1' });
    // Only reading a settings form occupies a form slot. A waiting comparison
    // must leave capacity for other owners and for explicit withdrawals.
    let params;
    activeForms++;
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const bytes = await readBody(request, maxFormBytes);
      if (!bytes) return early(413, 'invalid_request');
      try { params = new URLSearchParams(utf8.decode(bytes)); }
      catch { return early(400, 'invalid_request'); }
      if (path === tokenPath) return await exchange(request, response, params);
    } finally { activeForms--; }
    locale = selectedLocale(value(params, 'locale'), locale);
    try {
      if (path === authorizePath) {
        const requestId = value(params, 'request_id');
        const mode = value(params, 'scope_mode');
        if (mode !== null && mode !== 'projects' && mode !== 'selected') {
          throw Object.assign(new Error('Invalid approval scope'), { code: 'mcp-authorization-input' });
        }
        const scope = mode === 'projects' ? projectScope(params) : null;
        const result = authorization.decide(requestId, token, {
          confirmation: value(params, 'confirmation'), decision: value(params, 'decision'),
          allowEvidenceProposals: value(params, 'allow_evidence_proposals') === '1',
          allowComments: value(params, 'allow_comments') === '1',
          allowCreateComment: value(params, 'allow_create_comment') === '1',
          allowHistory: value(params, 'allow_history') === '1' && scope?.allProjects !== true,
          ...(scope && { ...scope, allowProposals: value(params, 'allow_proposals') === '1',
            allowReviewReplies: value(params, 'allow_review_replies') === '1', replaceGrantId: value(params, 'replace_grant_id') || null,
            allowEvidence: value(params, 'allow_evidence') === '1', allowWorkingDraft: value(params, 'allow_working_draft') === '1' && !scope.allProjects,
            allowProjectCreate: value(params, 'allow_project_create') === '1' && scope.allProjects === true,
            allowProjectWrite: value(params, 'allow_project_write') === '1' }),
          taskIds: params.getAll('task_id').map(id => /^[1-9]\d*$/u.test(id) ? Number(id) : NaN),
          sourceFileIndexes: params.getAll('source_file').map(index => /^(?:0|[1-9]\d*)$/u.test(index) ? Number(index) : NaN),
        });
        return callback(request, response, locale, result);
      }
      return await submitSettings(request, response, locale, params, token);
    } catch (error) {
      return reportFailure(response, path, locale, error);
    }
  }

  function reportFailure(response, path, locale, error) {
    if (path === tokenPath) {
      reportExchange(tokenFailureStages.has(error.oauthStage) ? error.oauthStage :
        error.code === 'mcp-invalid-grant' ? 'grant' : error.code === 'mcp-authorization-input' ? 'parameters' :
          String(error.code).startsWith('mcp-client-metadata-') ? 'metadata' : 'exchange');
    }
    if (error.code === 'mcp-client-metadata-unavailable') {
      if (path === tokenPath) return send(response, 503, { error: 'temporarily_unavailable' }, { 'Retry-After': '5' });
      return errorPage(response, 503, locale, 'checkRequest', 'restartFromApp');
    }
    if (['mcp-invalid-client', 'mcp-client-metadata-invalid', 'mcp-client-metadata-id-mismatch'].includes(error.code)) {
      if (path === tokenPath) return send(response, 400, { error: 'invalid_client' });
      return errorPage(response, 400, locale, 'checkRequest', 'restartFromApp');
    }
    if (path === tokenPath && ['mcp-invalid-grant', 'mcp-authorization-input'].includes(error.code)) {
      return send(response, 400, { error: error.code === 'mcp-invalid-grant' ? 'invalid_grant' : 'invalid_request' });
    }
    if (error.code === 'mcp-oauth-start-limit') {
      return send(response, 429, { error: 'temporarily_unavailable' }, { 'Retry-After': String(error.retryAfterSeconds) });
    }
    if (error.code === 'mcp-personal-input') return errorPage(response, 400, locale, 'checkRequest', 'tokenInvalid', tokenPathFor(locale));
    if (error.code === 'mcp-personal-limit' || error.code === 'mcp-personal-operation-limit') {
      return errorPage(response, 429, locale, 'checkRequest', 'tokenLimit', tokenPathFor(locale));
    }
    if (error.code === 'mcp-personal-already-created') return errorPage(response, 409, locale, 'checkRequest', 'tokenAlreadyCreated', tokenPathFor(locale));
    if (error.code === 'sign-in-required') return errorPage(response, 401, locale, 'signInExpired', 'restartSignIn');
    if (error.code === 'review-session-changed') return errorPage(response, 409, locale, 'accountChanged', 'restartFromApp');
    if (error.code === 'mcp-authorization-unavailable') return errorPage(response, 410, locale, 'expired', 'requestAgain');
    if (error.code === 'access-denied') return errorPage(response, 403, locale, 'accessUnavailable', 'chooseOwned');
    if (error.code === 'mcp-history-selection') {
      return errorPage(response, 400, locale, 'checkRequest', 'historyReconnect', localizedPath(connectionsPath, locale));
    }
    if (['mcp-authorization-input', 'mcp-confirmation-required', 'mcp-grant-input', 'mcp-grant-task-unavailable',
      'mcp-grant-file-unavailable', 'mcp-project-grant-input'].includes(error.code)) {
      return errorPage(response, 400, locale, 'checkRequest', path === connectionsPath ? 'projectSelectionError' : 'reviewFileSelection',
        path === connectionsPath ? localizedPath(connectionsPath, locale) : undefined);
    }
    throw error;
  }

  async function serveWorkbenchConnections(request, response, url, token, binding) {
    const session = currentSettingsSession(token);
    if (!session) return send(response, 401, { error: 'sign-in-required' }, { Connection: 'close' });
    if (binding !== session.checkpointOwner) return send(response, 409, { error: 'review-session-changed' }, { Connection: 'close' });
    const current = () => currentSettingsSession(token);
    try {
      if (request.method === 'POST') {
        const reject = (status, error) => send(response, status, { error }, { Connection: 'close' });
        if (request.headers.origin !== site) return reject(403, 'request-origin');
        if (url.search) return reject(400, 'mcp-grant-input');
        if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
          return reject(415, 'review-media-type');
        }
        const payload = await readBody(request, 2048);
        if (!payload) return reject(413, 'review-payload-too-large');
        let data;
        try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)); }
        catch { return payload.byteLength > 256 ? reject(413, 'review-payload-too-large') : reject(400, 'mcp-grant-input'); }
        if (data && Object.keys(data).length === 2 && Object.hasOwn(data, 'unusedGrantIds') && Object.hasOwn(data, 'group')) {
          grants.revokeUnused(data.unusedGrantIds, data.group, binding, current);
          return send(response, 204, null);
        }
        if (payload.byteLength > 256) return reject(413, 'review-payload-too-large');
        if (!data || typeof data.grantId !== 'string' || !connectionIdPattern.test(data.grantId) || Object.keys(data).length !== 1) {
          return reject(400, 'mcp-grant-input');
        }
        if (!grants.revoke(data.grantId, binding, current)) return reject(404, 'connection-unavailable');
        return send(response, 204, null);
      }

      const params = url.searchParams;
      if ([...params.keys()].some(key => !['after', 'locale'].includes(key) || params.getAll(key).length !== 1)) {
        return send(response, 400, { error: 'mcp-grant-input' });
      }
      const after = params.get('after') ?? '';
      if (after && !connectionIdPattern.test(after)) return send(response, 400, { error: 'mcp-grant-input' });
      const locale = selectedLocale(params.get('locale'), english);
      const text = key => copyValue(locale, key);
      const page = grants.listOwned(binding, current, after);
      const titles = new Map(projectsFor(session).map(project => [project.id, projectTitle(project)]));
      function grantPermissions(grant) {
        const entries = [];
        function add(detail, label = detail) {
          entries.push([text(detail), text(label)]);
        }
        if (grant.projectIds) {
          add('tokenSource', 'workbenchReadSource');
          add('tokenReview', 'workbenchReadTasks');
        }
        if (grant.allowProposals) add('proposalConsent', 'workbenchPropose');
        if (grant.allowEvidence) add('evidenceConsent', 'workbenchReadEvidence');
        if (grant.allowWorkingDraft) add('workingDraftConsent', 'workbenchReadDraft');
        if (grant.allowEvidenceProposals) add('evidenceProposalConsent', 'workbenchSuggestEvidence');
        if (grant.allowComments) add('projectCommentsConsent', 'workbenchReadComments');
        if (grant.allowReviewReplies) add('reviewReplyConsent', 'workbenchReply');
        if (grant.allowCreateComment) entries.push([commentConsent(text, grant.allowComments),
          text(grant.allowComments ? 'workbenchCommentAndReply' : 'workbenchComment')]);
        if (grant.allowHistory) add('historyConsent');
        if (grant.allowProjectCreate) add('projectCreateConsent');
        if (grant.allowProjectWrite) add('projectWriteConsent');
        return { permissions: entries.map(([detail]) => detail), permissionLabels: entries.map(([, label]) => label) };
      }
      const labels = {
        projects: text('project'), permissions: text('tokenPermissions'),
        allProjects: text('allProjects'), lastUsed: text('connectionLastUsed'), lastVerified: text('connectionLastVerified'),
        revoke: text('revoke'), reference: text('connectionApprovalReference'), expires: text('ends'),
        revokeScope: text('workbenchConnectionRevokeScope'), advanced: text('workbenchConnectionAdvanced'),
        more: text('workbenchConnectionMore'), empty: text('workbenchConnectionEmpty'),
        noActivity: text('workbenchConnectionNoActivity'), clean: text('workbenchConnectionClean'),
        cleanConfirm: text('workbenchConnectionCleanConfirm'), changed: text('workbenchConnectionChanged'),
        renewal: text('workbenchConnectionRenewal'),
      };
      return send(response, 200, { labels, next: page.next, grants: page.grants.map(grant => ({
        id: grant.grantId,
        group: verifiedClient(grant) ? latexMcpConnectionGroup(grant.clientId) : grant.grantId,
        name: grant.clientMetadataName ? grant.clientMetadataName + ' (' + new URL(grant.clientId).host + ')'
          : clients.get(grant.clientId)?.name ?? 'FellowEra client',
        reference: latexMcpOAuthApprovalReference(grant.grantId),
        allProjects: Boolean(grant.allProjects),
        projects: (grant.projectIds ?? (grant.projectId ? [grant.projectId] : [])).map(id => titles.get(id) ?? id),
        ...grantPermissions(grant),
        accessLabel: text(grant.projectIds ? 'projectAccess' : 'limitedAccess'),
        expiresAt: grant.expiresAt,
        ...(grant.lastUsedAt && { lastUsedAt: grant.lastUsedAt }),
        ...(grant.lastVerifiedAt && { lastVerifiedAt: grant.lastVerifiedAt }),
        ...(grant.cleanupEligible && { cleanupEligible: true }),
        ...(grant.renewable && { renewable: true }),
      })) });
    } catch (error) {
      if (error.code === 'sign-in-required') return send(response, 401, { error: error.code });
      if (error.code === 'review-session-changed' || error.code === 'connection-cleanup-changed') return send(response, 409, { error: error.code });
      if (error.code === 'mcp-grant-input') return send(response, 400, { error: error.code });
      throw error;
    }
  }

  const discovery = new Map([[resourceMetadata, protectedMetadata], [resourceMetadata + latexMcpConnectionPath, protectedMetadata], [issuerMetadata, metadata]]);
  return {
    match: path => discovery.has(path) || [authorizePath, tokenPath, connectionsPath].includes(path),
    serveWorkbenchConnections,
    authenticate: (credential, use, mutating) => authorization.authenticate(credential, resource, use, mutating),
    clientName: scope => scope.clientMetadataName ?? clients.get(scope.clientId)?.name ?? 'FellowEra client',
    challenge: credential => 'Bearer resource_metadata="' + api + resourceMetadata + latexMcpConnectionPath + '"' +
      (credential ? ', error="invalid_token"' : ''),
    async serve(request, response, url, token) {
      const path = url.pathname;
      if (discovery.has(path)) {
        if (request.method !== 'GET') return send(response, 405, { error: 'method-not-allowed' }, { Allow: 'GET' });
        return url.search ? send(response, 400, { error: 'invalid_request' }) : send(response, 200, discovery.get(path));
      }
      let locale = path === tokenPath ? english : browserLocale(request.headers['accept-language']);
      try {
        if (url.href.length > maxFormBytes) return send(response, 400, { error: 'invalid_request' });
        if (request.method === 'GET' && path !== tokenPath) {
          if (path === connectionsPath || url.searchParams.has('request_id')) {
            locale = selectedLocale(value(url.searchParams, 'locale'), locale);
          }
          return await servePage(response, url, locale, token, sessions.principal(token), clientAddress(request));
        }
        if (request.method === 'POST') {
          return url.search ? send(response, 400, { error: 'invalid_request' }) : await submit(request, response, path, locale, token);
        }
        return send(response, 405, { error: 'method-not-allowed' }, { Allow: path === tokenPath ? 'POST' : 'GET, POST' });
      } catch (error) {
        if (request.method === 'GET' && path === authorizePath && error.code === 'mcp-authorization-input') {
          return errorPage(response, 400, locale, 'checkRequest', 'restartFromApp');
        }
        return reportFailure(response, path, locale, error);
      }
    },
  };
}
