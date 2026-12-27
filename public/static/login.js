import { $, api } from './common.js';

let mode = 'in';
const nextUrl = (() => {
  const n = new URLSearchParams(location.search).get('next') || '/';
  return /^\/(?![/\\])/.test(n) ? n : '/';
})();

function setMode(m) {
  mode = m;
  const up = m === 'up';
  const reset = m === 'reset';
  $('#tab-in').classList.toggle('on', !up && !reset);
  $('#tab-up').classList.toggle('on', up);
  $('#name-wrap').hidden = !up;
  $('#code-wrap').hidden = !up && !reset;
  $('#pw-hint').hidden = !up && !reset;
  $('#forgot').hidden = reset;
  $('#code-wrap label').replaceChildren(reset ? 'Reset code (from a site admin, or the owner code)' : 'Join code (a site’s join code, or the owner code)');
  $('#name').required = up;
  $('#code').required = false; // not needed if a site admin has invited your email
  $('#code').placeholder = reset ? '' : 'Leave empty if you were invited by email';
  $('#code').required = reset;
  $('#pw').autocomplete = up || reset ? 'new-password' : 'current-password';
  $('label[for=pw]').firstChild.textContent = reset ? 'New password ' : 'Password ';
  $('#go').textContent = reset ? 'Set new password' : up ? 'Create account' : 'Log in';
  $('#err').textContent = '';
}
$('#tab-in').onclick = () => setMode('in');
$('#tab-up').onclick = () => setMode('up');
$('#forgot').onclick = () => setMode('reset');

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#go');
  btn.disabled = true;
  $('#err').textContent = '';
  try {
    if (mode === 'in') {
      await api('/api/login', { method: 'POST', body: { email: $('#email').value, password: $('#pw').value } });
    } else if (mode === 'reset') {
      await api('/api/reset', { method: 'POST', body: { email: $('#email').value, password: $('#pw').value, code: $('#code').value } });
    } else {
      await api('/api/register', { method: 'POST', body: {
        email: $('#email').value, name: $('#name').value, password: $('#pw').value, joinCode: $('#code').value,
      } });
    }
    location.href = nextUrl;
  } catch (ex) {
    $('#err').textContent = ex.message;
    btn.disabled = false;
  }
});
