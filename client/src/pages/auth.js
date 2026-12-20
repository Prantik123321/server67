// Sign in / register / password reset screens.
import { h, button, debounce } from '../components/ui.js';
import { describeError } from '../services/api.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,24}$/;

export function renderAuth(root, ctx, onAuthed) {
  const { api, session } = ctx;
  const card = h('div', { class: 'auth-card' });
  root.replaceChildren(h('div', { class: 'auth' }, card));

  const brand = (sub) => h('div', { class: 'auth-brand' }, h('img', { src: '/assets/icons/logo.svg', alt: '' }), h('div', {}, h('h1', {}, 'NodeShare'), h('div', { class: 'muted' }, sub)));
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint || null);
  const notice = (kind, text) => h('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text);
  const input = (type, name, extra = {}) => h('input', { type, name, required: true, autocomplete: extra.autocomplete || 'off', ...extra });

  async function finish() {
    try { await onAuthed(); } catch (e) { await session.clear(); show('login', notice('error', describeError(e))); }
  }

  function login(msg) {
    const email = input('email', 'email', { autocomplete: 'email' }); const pw = input('password', 'password', { autocomplete: 'current-password' });
    const holder = h('div'); if (msg) holder.append(msg);
    const submit = button('Sign in', { variant: 'primary', type: 'submit' });
    const form = h('form', { onSubmit: async (e) => {
      e.preventDefault(); holder.replaceChildren(); submit.disabled = true;
      try { const r = await api.login({ email: email.value.trim(), password: pw.value }); await session.set(r.session); await finish(); } catch (err) {
        const n = notice('error', describeError(err));
        if (err.code === 'email_not_confirmed') n.append(' ', h('a', { class: 'link', onClick: async () => { try { await api.resendVerification(email.value.trim()); n.textContent = 'Verification email sent. Check your inbox.'; } catch (e2) { n.textContent = describeError(e2); } } }, 'Resend verification email'));
        holder.replaceChildren(n); submit.disabled = false;
      }
    } }, holder, field('Email', email), field('Password', pw), submit);
    card.replaceChildren(brand('Sign in to continue'), form, h('div', { class: 'auth-links' }, h('a', { class: 'link', onClick: () => show('forgot') }, 'Forgot password?'), h('a', { class: 'link', onClick: () => show('register') }, 'Create account')));
    email.focus();
  }

  function register() {
    const email = input('email', 'email', { autocomplete: 'email' }); const username = input('text', 'username', { maxlength: 24 }); const display = h('input', { type: 'text', maxlength: 50, autocomplete: 'off' });
    const pw = input('password', 'password', { minlength: 8, maxlength: 72, autocomplete: 'new-password' }); const pw2 = input('password', 'password2', { autocomplete: 'new-password' });
    const uHint = h('div', { class: 'hint' }, '3-24 letters, numbers or underscores'); const holder = h('div');
    const check = debounce(async () => {
      const v = username.value.trim();
      if (!USERNAME_RE.test(v)) { uHint.className = 'hint bad'; uHint.textContent = '3-24 letters, numbers or underscores'; return; }
      try { const { available } = await api.usernameAvailable(v); uHint.className = `hint ${available ? 'good' : 'bad'}`; uHint.textContent = available ? 'Username is available' : 'Username is already taken'; } catch { uHint.className = 'hint'; uHint.textContent = ''; }
    }, 400);
    username.addEventListener('input', check);
    const submit = button('Create account', { variant: 'primary', type: 'submit' });
    const form = h('form', { onSubmit: async (e) => {
      e.preventDefault(); holder.replaceChildren();
      const fail = (t) => holder.replaceChildren(notice('error', t));
      if (!USERNAME_RE.test(username.value.trim())) return fail('Username must be 3-24 letters, numbers or underscores.');
      if (pw.value.length < 8) return fail('Password must be at least 8 characters.');
      if (pw.value !== pw2.value) return fail('Passwords do not match.');
      submit.disabled = true;
      try {
        const r = await api.register({ email: email.value.trim(), password: pw.value, username: username.value.trim(), displayName: display.value.trim() || undefined });
        if (r.session) { await session.set(r.session); await finish(); } else show('login', notice('ok', 'Account created. Check your email and click the verification link, then sign in.'));
      } catch (err) { fail(describeError(err)); submit.disabled = false; }
    } }, holder, field('Email', email), field('Username', username, uHint), field('Display name (optional)', display), field('Password', pw), field('Confirm password', pw2), submit);
    card.replaceChildren(brand('Create your account'), form, h('div', { class: 'auth-links' }, h('a', { class: 'link', onClick: () => show('login') }, 'Back to sign in')));
    email.focus();
  }

  function forgot() {
    const email = input('email', 'email', { autocomplete: 'email' }); const holder = h('div'); const submit = button('Send reset link', { variant: 'primary', type: 'submit' });
    const form = h('form', { onSubmit: async (e) => {
      e.preventDefault(); submit.disabled = true;
      try { await api.resetPassword(email.value.trim()); holder.replaceChildren(notice('ok', 'If an account exists for that address, a reset link is on its way.')); } catch (err) { holder.replaceChildren(notice('error', describeError(err))); }
      submit.disabled = false;
    } }, holder, field('Email', email), submit);
    card.replaceChildren(brand('Reset your password'), form, h('div', { class: 'auth-links' }, h('a', { class: 'link', onClick: () => show('login') }, 'Back to sign in')));
    email.focus();
  }

  function show(view, msg) { ({ login, register, forgot })[view](msg); }
  show('login');
}
