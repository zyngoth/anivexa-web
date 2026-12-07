import { h } from '../utils.js';
import {
  getAuth, isAdmin, loadAuth, login, logout, register, resendOtp,
  subscribe, verifyOtp,
} from '../auth.js';

let instanceCount = 0;

function messageOf(error) {
  const message = error && typeof error.message === 'string' ? error.message.trim() : '';
  return message || 'Something went wrong. Please try again.';
}

function createdDate(value) {
  if (value == null || value === '') return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return { text: date.toLocaleDateString(), iso: date.toISOString() };
}

/**
 * Render the account surface into `container`.
 * Returns { destroy() } — callers own the container and the subscription.
 */
export function renderAccount(container, options = {}) {
  if (!container) return { destroy() {} };

  instanceCount += 1;
  const uid = instanceCount;
  const ids = {
    title: `account-title-${uid}`,
    name: `auth-name-${uid}`,
    email: `auth-email-${uid}`,
    password: `auth-password-${uid}`,
    error: `auth-error-${uid}`,
    admin: `account-admin-${uid}`,
    otpCode: `auth-otp-code-${uid}`,
    otpHint: `auth-otp-hint-${uid}`,
    otpError: `auth-otp-error-${uid}`,
  };

  let destroyed = false;
  let tab = 'login';
  let pendingAction = null;
  let formError = '';
  // Email challenges stay local until verify-otp commits the user/session.
  let otp = null;
  let otpCode = '';
  let otpError = '';
  let focusOtp = false;
  let resendTimer = null;
  let resendCooldownUntil = 0;
  // Keep field values across re-renders (submit/pending and auth changes).
  const draft = { name: '', email: '', password: '' };
  let unsubscribe = () => {};

  function cooldownSeconds() {
    return Math.max(0, Math.ceil((resendCooldownUntil - Date.now()) / 1000));
  }

  function stopResendCooldown() {
    if (resendTimer !== null) clearInterval(resendTimer);
    resendTimer = null;
    resendCooldownUntil = 0;
  }

  function startResendCooldown(seconds = 30) {
    stopResendCooldown();
    resendCooldownUntil = Date.now() + Math.max(0, seconds) * 1000;
    if (destroyed) return;
    resendTimer = setInterval(() => {
      if (destroyed) {
        stopResendCooldown();
        return;
      }
      if (cooldownSeconds() === 0) {
        stopResendCooldown();
        render();
        return;
      }
      if (pendingAction === 'resend') return;
      const button = container.querySelector('[data-action="resend-otp"]');
      if (button) button.textContent = `Resend code in ${cooldownSeconds()}s`;
    }, 1000);
  }

  function clearOtpState() {
    otp = null;
    otpCode = '';
    otpError = '';
    focusOtp = false;
    stopResendCooldown();
  }

  function updateOtpError() {
    const errorEl = container.querySelector('.auth-otp .auth-error');
    const input = container.querySelector('.auth-otp__code');
    if (errorEl) {
      errorEl.textContent = otpError;
      errorEl.hidden = !otpError;
    }
    if (input) {
      if (otpError) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function header() {
    return h('header', { class: 'section__head' },
      h('p', { class: 'eyebrow' }, 'Your profile'),
      h('h1', { class: 'section__title', id: ids.title }, 'Account'),
      h('p', { class: 'section__meta' }, 'Sign in to manage your Anivexa account and admin tools.'),
    );
  }

  function loadingCard() {
    return h('section', { class: 'account-card account-card--loading', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'account-card__head' },
        h('h2', { class: 'account-card__title' }, 'Account'),
        h('p', { class: 'account-card__sub muted' }, 'Checking your session…'),
      ),
      h('div', { class: 'account-skeleton', 'aria-hidden': 'true' },
        h('span', { class: 'account-skeleton__line account-skeleton__line--title' }),
        h('span', { class: 'account-skeleton__line' }),
        h('span', { class: 'account-skeleton__line account-skeleton__line--short' }),
      ),
    );
  }

  function field(labelText, attrs) {
    return h('div', { class: 'auth-field' },
      h('label', { class: 'auth-field__label', for: attrs.id }, labelText),
      h('input', { class: 'input auth-field__input', ...attrs }),
    );
  }

  function authCard() {
    const registering = tab === 'register';
    const pending = pendingAction === 'login' || pendingAction === 'register';
    const tabs = h('div', { class: 'auth-tabs', role: 'group', 'aria-label': 'Account access' },
      h('button', {
        class: 'auth-tab', type: 'button', 'aria-pressed': String(!registering),
        disabled: pending, dataset: { tab: 'login' },
      }, 'Sign in'),
      h('button', {
        class: 'auth-tab', type: 'button', 'aria-pressed': String(registering),
        disabled: pending, dataset: { tab: 'register' },
      }, 'Create account'),
    );

    const fields = [];
    if (registering) {
      fields.push(field('Display name', {
        id: ids.name, name: 'name', type: 'text', autocomplete: 'name',
        placeholder: 'Your name', value: draft.name, required: true, disabled: pending,
      }));
    }
    fields.push(field('Email address', {
      id: ids.email, name: 'email', type: 'email', autocomplete: 'email',
      inputmode: 'email', placeholder: 'you@example.com',
      value: draft.email, required: true, disabled: pending,
    }));
    fields.push(field('Password', {
      id: ids.password, name: 'password', type: 'password',
      autocomplete: registering ? 'new-password' : 'current-password',
      placeholder: 'At least 8 characters', minlength: 8,
      value: draft.password, required: true, disabled: pending,
    }));

    const submit = h('button', {
      class: 'btn btn--primary auth-submit', type: 'submit', disabled: pending,
    }, pending
      ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Working…']
      : (registering ? 'Create account' : 'Sign in'));

    return h('section', { class: 'account-card auth-card', 'aria-labelledby': ids.title },
      h('div', { class: 'account-card__head' },
        h('h2', { class: 'account-card__title' }, registering ? 'Create your account' : 'Welcome back'),
        h('p', { class: 'account-card__sub muted' }, registering
          ? 'A name, an email and a password — that is all it takes.'
          : 'Sign in with your Anivexa account to continue.'),
      ),
      tabs,
      h('form', {
        class: 'auth-form', dataset: { authForm: registering ? 'register' : 'login' },
        'aria-describedby': ids.error,
      },
        ...fields,
        h('p', {
          class: 'auth-error', id: ids.error, role: 'alert',
          'aria-live': 'assertive', hidden: !formError,
        }, formError),
        submit,
      ),
    );
  }

  function otpCard() {
    const verifying = pendingAction === 'verify';
    const resending = pendingAction === 'resend';
    const busy = verifying || resending;
    const email = String(otp?.email ?? '');
    const seconds = cooldownSeconds();
    const minutes = Math.max(1, Math.round((Number(otp?.expiresIn) || 600) / 60));
    const purpose = otp?.purpose === 'register' ? 'Create account' : 'Sign in';

    return h('section', { class: 'account-card auth-card auth-otp', 'aria-labelledby': ids.title },
      h('div', { class: 'account-card__head' },
        h('p', { class: 'eyebrow' }, purpose),
        h('h2', { class: 'account-card__title' }, 'Check your email'),
        h('p', { class: 'account-card__sub muted' }, email),
      ),
      otp?.devOtp
        ? h('p', { class: 'auth-otp__notice', role: 'status' },
          'SMTP is not configured — the code was printed in the server terminal.')
        : null,
      h('form', {
        class: 'auth-form auth-otp__form',
        dataset: { otpForm: 'verify' },
        'aria-describedby': `${ids.otpHint} ${ids.otpError}`,
      },
        h('div', { class: 'auth-field' },
          h('label', { class: 'auth-field__label', for: ids.otpCode }, 'Verification code'),
          h('p', { class: 'auth-otp__hint muted', id: ids.otpHint },
            'Enter the 6-digit code sent to ',
            email ? h('span', {}, email) : 'your email',
            '. It expires in ',
            h('span', { class: 'mono' }, `${minutes} minutes`),
            '.'),
          h('input', {
            id: ids.otpCode,
            class: 'input auth-otp__code mono',
            name: 'code',
            type: 'text',
            inputmode: 'numeric',
            autocomplete: 'one-time-code',
            pattern: '\\d{6}',
            maxlength: 6,
            required: true,
            autocapitalize: 'none',
            spellcheck: 'false',
            autocorrect: 'off',
            enterkeyhint: 'done',
            'aria-describedby': `${ids.otpHint} ${ids.otpError}`,
            ...(otpError ? { 'aria-invalid': 'true' } : {}),
            value: otpCode,
            disabled: busy,
          }),
        ),
        h('p', {
          class: 'auth-error', id: ids.otpError, role: 'alert',
          'aria-live': 'assertive', hidden: !otpError,
        }, otpError),
        h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' },
          verifying ? 'Verifying your code…' : (resending ? 'Sending a new code…' : '')),
        h('div', { class: 'auth-otp__actions' },
          h('button', {
            class: 'btn btn--primary auth-otp__verify', type: 'submit', disabled: busy,
          }, verifying
            ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Verifying…']
            : 'Verify code'),
          h('button', {
            class: 'btn btn--ghost', type: 'button',
            disabled: busy || seconds > 0, dataset: { action: 'resend-otp' },
          }, resending
            ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Sending…']
            : (seconds > 0 ? `Resend code in ${seconds}s` : 'Resend code')),
          h('button', {
            class: 'btn btn--ghost', type: 'button', disabled: busy,
            dataset: { action: 'use-different-email' },
          }, 'Use a different email'),
        ),
      ),
    );
  }

  function detail(label, valueNode) {
    return h('div', { class: 'account-detail' },
      h('dt', { class: 'account-detail__label' }, label),
      h('dd', { class: 'account-detail__value' }, valueNode),
    );
  }

  function profileCard(user) {
    const admin = isAdmin();
    const signingOut = pendingAction === 'logout';
    const created = createdDate(user.createdAt);
    const details = [
      detail('Name', String(user.name ?? '')),
      detail('Email', String(user.email ?? '')),
      detail('Role', h('span', {
        class: ['role-pill', admin ? 'role-pill--admin' : 'role-pill--member'],
      }, admin ? 'Admin' : 'Member')),
    ];
    if (created) {
      details.push(detail('Member since', h('time', { class: 'mono', datetime: created.iso }, created.text)));
    }

    return h('section', { class: 'account-card profile-card', 'aria-labelledby': ids.title },
      h('div', { class: 'account-card__head' },
        h('h2', { class: 'account-card__title' }, String(user.name || 'Your account')),
        h('p', { class: 'account-card__sub muted' }, 'Your Anivexa profile and access level.'),
      ),
      h('dl', { class: 'account-details' }, ...details),
      admin ? null : h('p', { class: 'account-note muted' }, 'Motion controls are available to admins only.'),
      h('div', { class: 'account-actions' },
        h('button', {
          class: 'btn btn--ghost account-signout', type: 'button',
          disabled: signingOut, dataset: { action: 'logout' },
        }, signingOut
          ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Working…']
          : 'Sign out'),
      ),
    );
  }

  function adminCard(user) {
    return h('section', { class: 'account-card admin-card', 'aria-labelledby': ids.admin },
      h('div', { class: 'account-card__head' },
        h('p', { class: 'eyebrow' }, 'Restricted'),
        h('h2', { class: 'account-card__title', id: ids.admin }, 'Admin controls'),
        h('p', { class: 'account-card__sub muted' },
          'Motion controls are admin-only. More admin tools are coming later.'),
      ),
      h('dl', { class: 'admin-stats' },
        h('div', { class: 'admin-stat' },
          h('dt', {}, 'Role'),
          h('dd', { class: 'mono' }, String(user.role ?? '')),
        ),
        h('div', { class: 'admin-stat' },
          h('dt', {}, 'Account id'),
          h('dd', { class: 'mono' }, String(user.id ?? '')),
        ),
      ),
    );
  }

  function render() {
    if (destroyed) return;
    const state = getAuth();
    const cards = [];
    if (state.user) {
      cards.push(profileCard(state.user));
      if (isAdmin()) cards.push(adminCard(state.user));
    } else if (otp) {
      // A pending challenge must survive auth notifications that settle with
      // no committed user (e.g. the initial session probe).
      cards.push(otpCard());
    } else if (!state.loaded) {
      cards.push(loadingCard());
    } else {
      cards.push(authCard());
    }

    container.replaceChildren(
      h('section', { class: 'section account-view', 'aria-labelledby': ids.title },
        header(),
        h('div', { class: 'account-layout' }, ...cards),
      ),
    );

    if (focusOtp && otp && !state.user) {
      const input = container.querySelector('.auth-otp__code');
      if (input) input.focus();
      focusOtp = false;
    }
  }

  function handleInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.name === 'name') draft.name = target.value;
    else if (target.name === 'email') draft.email = target.value;
    else if (target.name === 'password') draft.password = target.value;
    else if (target.name === 'code') {
      const cleaned = target.value.replace(/\D/g, '').slice(0, 6);
      if (target.value !== cleaned) target.value = cleaned;
      otpCode = cleaned;
      if (otpError) {
        otpError = '';
        updateOtpError();
      }
    }
  }

  function handleFocusOut(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.name !== 'code') return;
    const value = target.value.replace(/\D/g, '');
    // Only validate a field the user actually edited; native `required`
    // handles an untouched empty field on submit.
    if (value && !/^\d{6}$/.test(value)) {
      otpError = 'Enter all 6 digits of the verification code.';
      updateOtpError();
    }
  }

  async function handleSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (pendingAction) return;

    const kind = form.dataset.authForm;
    if (kind === 'login' || kind === 'register') {
      formError = '';
      pendingAction = kind;
      render();

      try {
        const challenge = kind === 'login'
          ? await login({ email: draft.email, password: draft.password })
          : await register({ name: draft.name, email: draft.email, password: draft.password });

        if (!challenge || typeof challenge.challengeId !== 'string' || !challenge.challengeId) {
          throw new Error('Email verification could not be started. Please try again.');
        }

        pendingAction = null;
        otp = {
          challengeId: challenge.challengeId,
          email: String(challenge.email ?? ''),
          purpose: kind,
          expiresIn: challenge.expiresIn,
          devOtp: Boolean(challenge.devOtp),
        };
        otpCode = '';
        otpError = '';
        formError = '';
        draft.password = '';
        focusOtp = true;
        startResendCooldown(30);
        render();
      } catch (error) {
        if (destroyed) return;
        pendingAction = null;
        formError = messageOf(error);
        render();
      }
      return;
    }

    if (form.dataset.otpForm !== 'verify' || !otp) return;
    const input = form.elements.namedItem('code');
    const code = input instanceof HTMLInputElement
      ? input.value.replace(/\D/g, '').slice(0, 6)
      : otpCode;
    if (!/^\d{6}$/.test(code)) {
      otpError = 'Enter the 6-digit code from your email.';
      focusOtp = true;
      render();
      return;
    }

    const purpose = otp.purpose;
    const challengeId = otp.challengeId;
    otpError = '';
    pendingAction = 'verify';
    render();

    try {
      await verifyOtp({ challengeId, code });
      if (destroyed) return;
      clearOtpState();
      formError = '';
      draft.password = '';
      if (typeof options.toast === 'function') {
        options.toast(
          purpose === 'register'
            ? 'Account created. Welcome to Anivexa.'
            : 'Signed in successfully.',
          { type: 'info' },
        );
      }
    } catch (error) {
      if (destroyed) return;
      otpError = messageOf(error);
      focusOtp = true;
    } finally {
      pendingAction = null;
      if (!destroyed) render();
    }
  }

  async function handleClick(event) {
    const target = event.target instanceof Element
      ? event.target.closest('[data-tab], [data-action]')
      : null;
    if (!target || !container.contains(target)) return;

    if (target.dataset.tab) {
      if (pendingAction) return;
      const next = target.dataset.tab === 'register' ? 'register' : 'login';
      if (next === tab) return;
      tab = next;
      formError = '';
      render();
      return;
    }

    if (target.dataset.action === 'resend-otp' && otp && !pendingAction) {
      const purpose = otp.purpose;
      const fallbackEmail = String(otp.email ?? '');
      otpError = '';
      pendingAction = 'resend';
      render();
      try {
        const challenge = await resendOtp({ challengeId: otp.challengeId });
        if (destroyed) return;
        if (!challenge || typeof challenge.challengeId !== 'string' || !challenge.challengeId) {
          throw new Error('A new code could not be sent. Please try again.');
        }
        otp = {
          challengeId: challenge.challengeId,
          email: String(challenge.email ?? fallbackEmail),
          purpose,
          expiresIn: challenge.expiresIn,
          devOtp: Boolean(challenge.devOtp),
        };
        otpCode = '';
        otpError = '';
        startResendCooldown(30);
        if (typeof options.toast === 'function') options.toast('New code sent.', { type: 'info' });
      } catch (error) {
        if (destroyed) return;
        otpError = messageOf(error);
        focusOtp = true;
      } finally {
        pendingAction = null;
        if (!destroyed) render();
      }
      return;
    }

    if (target.dataset.action === 'use-different-email' && otp && !pendingAction) {
      const purpose = otp.purpose;
      clearOtpState();
      tab = purpose === 'register' ? 'register' : 'login';
      formError = '';
      render();
      return;
    }

    if (target.dataset.action === 'logout' && !pendingAction) {
      pendingAction = 'logout';
      render();
      try {
        await logout();
        if (!destroyed && typeof options.toast === 'function') {
          options.toast('Signed out.', { type: 'info' });
        }
      } catch {
        // auth.js clears local state even when the request fails; the view
        // still switches to signed-out through the subscription.
      } finally {
        pendingAction = null;
        if (!destroyed) render();
      }
    }
  }

  container.addEventListener('input', handleInput);
  container.addEventListener('click', handleClick);
  container.addEventListener('submit', handleSubmit);
  unsubscribe = subscribe(render);
  loadAuth().catch(() => {});

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
      stopResendCooldown();
      container.removeEventListener('input', handleInput);
      container.removeEventListener('focusout', handleFocusOut);
      container.removeEventListener('click', handleClick);
      container.removeEventListener('submit', handleSubmit);
    },
  };
}
