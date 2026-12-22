import { html, mount, $, formData, showFieldErrors, setBusy } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t, getLang } from '../core/i18n.js';
import { state, emit } from '../core/state.js';
import { api } from '../core/api.js';
import { loadSession } from '../core/session.js';
import { isDark, toggleTheme } from '../core/theme.js';
import { navigate } from '../core/router.js';

export default function loginView({ container, query }) {
  const cfg = state.authConfig || {};
  const domain = cfg.domains?.[0] || 'aivancity.education';

  mount(container, authLayout(html`
        <div class="auth-card">
          <span class="eyebrow"><span class="dot"></span>${t('login.eyebrow')}</span>
          <h2 style="margin-top:12px">${t('login.title')}</h2>
          <p>${t('login.subtitle')}</p>

          ${query.error ? html`<div class="notice notice-danger" style="margin-bottom:16px">${icon('alert')}<div>${query.error}</div></div>` : ''}
          ${query.reset === 'ok' ? html`<div class="notice notice-ok" style="margin-bottom:16px" role="status">${icon('check')}<div>${t(query.created ? 'password.created' : 'password.done')}</div></div>` : ''}

          ${cfg.microsoft ? html`
            <a class="btn btn-primary btn-lg btn-block" href="/api/auth/microsoft">
              <svg viewBox="0 0 21 21" width="18" height="18" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>
              ${t('login.microsoft')}
            </a>
            ${cfg.localLogin ? html`<div class="divider">${t('login.or')}</div>` : ''}` : ''}

          ${cfg.localLogin ? html`
            <form novalidate data-form>
              <div class="field">
                <label for="email">${t('login.email')}</label>
                <input class="input" id="email" name="email" type="email" autocomplete="username" inputmode="email" placeholder="prenom.nom@${domain}" required autofocus>
              </div>
              <div class="field">
                <label for="password">${t('login.password')}</label>
                <input class="input" id="password" name="password" type="password" autocomplete="current-password" minlength="8" maxlength="128" required>
                <span class="hint">${t('login.passwordHint')}</span>
                ${cfg.passwordReset ? html`<a class="auth-forgot" href="#/password" data-forgot>${t('password.forgotLink')}</a>` : ''}
              </div>
              ${cfg.signup === 'invite' ? html`
              <div class="field">
                <label for="invite">${t('login.invite')} <span class="faint">(${t('login.inviteWhen')})</span></label>
                <input class="input mono" id="invite" name="invite" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="100">
                <span class="hint">${t('login.inviteHint')}</span>
              </div>` : ''}
              <div class="field">
                <label for="name">${t('login.name')} <span class="faint">(${t('common.optional')})</span></label>
                <input class="input" id="name" name="name" type="text" autocomplete="name" placeholder="${t('login.namePh')}" maxlength="80">
                <span class="hint">${t('login.nameHint')}</span>
              </div>
              <button class="btn ${cfg.microsoft ? '' : 'btn-primary'} btn-lg btn-block" type="submit">${t('login.submit')} ${icon('arrowRight')}</button>
            </form>
            <div class="notice" style="margin-top:20px">${icon('info')}<div class="muted">${t('login.privacy')}</div></div>` : ''}

          ${!cfg.localLogin && !cfg.microsoft ? html`<div class="notice notice-warn">${icon('alert')}<div>${t('login.noMethod')}</div></div>` : ''}
        </div>`));
  bindAuthChrome(container);

  // « Mot de passe oublié ? » carries the address already typed (never in the URL).
  $('[data-forgot]', container)?.addEventListener('click', () => {
    try { sessionStorage.setItem('ah:forgot-email', $('#email', container)?.value.trim() || ''); } catch { /* private mode */ }
  });

  const form = $('[data-form]', container);
  form?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    setBusy(btn, true);
    try {
      const res = await api.post('/auth/login', formData(form));
      if (res.verify) { // new account: confirmed from the mailbox (REQUIRE_EMAIL_VERIFICATION)
        mount(form, html`<div class="notice notice-ok" role="status">${icon('mail')}<div>${t('login.verify')}</div></div>`);
        return;
      }
      await loadSession();
      let next = '/';
      try { next = sessionStorage.getItem('ah:after-login') || '/'; sessionStorage.removeItem('ah:after-login'); } catch { /* ignore */ }
      navigate(/^\/[\w/-]*$/.test(next) ? next : '/');
    } catch (err) {
      showFieldErrors(form, err.details || { email: err.message });
    } finally {
      setBusy(btn, false);
    }
  });
}


/** Shared by the sign-in and password screens: campus hero + language/theme switches around a card. */
export function authLayout(card) {
  return html`
    <div class="auth">
      <section class="auth-hero">
        <div class="auth-grid"></div>
        <div class="auth-orb"></div>
        <a class="brand" href="#/login" aria-label="aivancity hub"><span class="brand-word"><span>ai</span>vancity</span><span class="brand-tag">hub</span></a>
        <h1>${t('login.heroA')} <em>${t('login.heroB')}</em></h1>
        <p class="lede">${t('login.lede')}</p>
        <ul class="auth-features">
          ${['planning', 'ai', 'rooms', 'jobs', 'points', 'events'].map(k => html`<li>${t(`login.features.${k}`)}</li>`)}
        </ul>
      </section>

      <section class="auth-panel">
        <div class="auth-top">
          <div class="segmented" role="group" aria-label="${t('settings.language')}">
            <button data-lang="fr" aria-pressed="${getLang() === 'fr'}">FR</button>
            <button data-lang="en" aria-pressed="${getLang() === 'en'}">EN</button>
          </div>
          <button class="btn btn-ghost icon-btn" data-theme-toggle aria-label="${t('settings.theme')}">${isDark() ? icon('sun') : icon('moon')}</button>
        </div>

        ${card}

        <p class="auth-foot">${t('login.footer')}</p>
      </section>
    </div>`;
}

export function bindAuthChrome(container) {
  container.addEventListener('click', e => {
    const lang = e.target.closest('[data-lang]')?.dataset.lang;
    if (lang && lang !== getLang()) emit('lang', lang);
    if (e.target.closest('[data-theme-toggle]')) {
      toggleTheme();
      mount($('[data-theme-toggle]', container), isDark() ? icon('sun') : icon('moon'));
    }
  });
}
