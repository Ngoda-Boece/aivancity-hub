import { html, mount, $, formData, showFieldErrors, setBusy } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state } from '../core/state.js';
import { api } from '../core/api.js';
import { navigate } from '../core/router.js';
import { authLayout, bindAuthChrome } from './login.js';

/**
 * « Mot de passe oublié » in two steps, on one public screen:
 *  - #/password            → ask for a link by e-mail (same answer whether the account exists or not);
 *  - #/password?t=<token>  → choose a new password (link from the e-mail, single use, 30 min).
 * The token is read once, then removed from the address bar and the history.
 */
let pendingToken = null;

export default function passwordView({ container, query }) {
  if (query.t) {
    pendingToken = query.t;
    history.replaceState(null, '', '#/password?mode=reset');
    return resetStep(container, pendingToken);
  }
  if (query.mode === 'reset' && pendingToken) return resetStep(container, pendingToken);
  return requestStep(container);
}

function requestStep(container, sentTo = null) {
  const cfg = state.authConfig || {};
  const domain = cfg.domains?.[0] || 'aivancity.education';
  let typed = '';
  try { typed = sessionStorage.getItem('ah:forgot-email') || ''; sessionStorage.removeItem('ah:forgot-email'); } catch { /* private mode */ }

  mount(container, authLayout(html`
    <div class="auth-card">
      <span class="eyebrow"><span class="dot"></span>${t('login.eyebrow')}</span>
      <h2 style="margin-top:12px">${sentTo ? t('password.sentTitle') : t('password.forgotTitle')}</h2>
      ${sentTo ? html`
        <div class="notice notice-ok" role="status" style="margin:16px 0">${icon('mail')}<div>${t('password.sent', { email: sentTo })}</div></div>
        <p class="muted">${t('password.sentHint')}</p>
        <div class="auth-actions">
          <button class="btn btn-block" type="button" data-again>${t('password.again')}</button>
          <a class="btn btn-primary btn-block" href="#/login">${t('password.back')}</a>
        </div>` : cfg.passwordReset === false ? html`
        <div class="notice notice-warn" style="margin:16px 0">${icon('alert')}<div>${t('password.unavailable')}</div></div>
        <a class="btn btn-block" href="#/login">${t('password.back')}</a>` : html`
        <p>${t('password.forgotLede')}</p>
        <form novalidate data-form>
          <div class="field">
            <label for="email">${t('login.email')}</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username" inputmode="email" placeholder="prenom.nom@${domain}" value="${typed}" required autofocus>
          </div>
          <button class="btn btn-primary btn-lg btn-block" type="submit">${t('password.send')} ${icon('arrowRight')}</button>
        </form>
        <div class="auth-actions"><a class="btn btn-ghost btn-block" href="#/login">${t('password.back')}</a></div>`}
    </div>`));
  bindAuthChrome(container);

  $('[data-again]', container)?.addEventListener('click', () => {
    try { sessionStorage.setItem('ah:forgot-email', sentTo); } catch { /* private mode */ }
    requestStep(container);
  });

  const form = $('[data-form]', container);
  form?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    const { email } = formData(form);
    setBusy(btn, true);
    try {
      await api.post('/auth/forgot', { email });
      requestStep(container, email.toLowerCase());
    } catch (err) {
      showFieldErrors(form, err.details || { email: err.message });
    } finally {
      setBusy(btn, false);
    }
  });
}

function resetStep(container, token) {
  mount(container, authLayout(html`
    <div class="auth-card">
      <span class="eyebrow"><span class="dot"></span>${t('login.eyebrow')}</span>
      <h2 style="margin-top:12px">${t('password.resetTitle')}</h2>
      <p>${t('password.resetLede')}</p>
      <div data-expired hidden class="notice notice-warn" style="margin-bottom:16px">${icon('alert')}<div>${t('password.expired')} <a href="#/password">${t('password.newLink')}</a></div></div>
      <form novalidate data-form>
        <div class="field">
          <label for="password">${t('password.next')}</label>
          <input class="input" id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required autofocus>
          <span class="hint">${t('password.rule')}</span>
        </div>
        <div class="field">
          <label for="confirm">${t('password.confirm')}</label>
          <input class="input" id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
        </div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">${t('password.save')} ${icon('arrowRight')}</button>
      </form>
      <div class="auth-actions"><a class="btn btn-ghost btn-block" href="#/login">${t('password.back')}</a></div>
    </div>`));
  bindAuthChrome(container);

  const form = $('[data-form]', container);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const { password, confirm } = formData(form);
    if (password !== confirm) return showFieldErrors(form, { confirm: t('password.mismatch') });
    const btn = $('button[type=submit]', form);
    setBusy(btn, true);
    try {
      const res = await api.post('/auth/reset', { token, password });
      pendingToken = null;
      navigate(res.created ? '/login?reset=ok&created=1' : '/login?reset=ok', { replace: true });
    } catch (err) {
      if (err.code === 'reset_invalid') {
        pendingToken = null;
        $('[data-expired]', container).hidden = false;
        form.hidden = true;
      } else {
        showFieldErrors(form, err.details || { password: err.message });
      }
    } finally {
      setBusy(btn, false);
    }
  });
}
