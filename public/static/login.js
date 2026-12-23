import { $, api } from './common.js';

let mode = 'in';
const nextUrl = (() => {
  const n = new URLSearchParams(location.search).get('next') || '/';
  return /^\/(?![/\\])/.test(n) ? n : '/';
})();

function setMode(m) {
  mode = m;
  const up = m === 'up';
  $('#tab-in').classList.toggle('on', !up);
  $('#tab-up').classList.toggle('on', up);
  $('#name-wrap').hidden = !up;
  $('#code-wrap').hidden = !up;
  $('#pw-hint').hidden = !up;
  $('#name').required = up;
  $('#code').required = false; // not needed if a site admin has invited your email
  $('#code').placeholder = 'Leave empty if you were invited by email';
  $('#pw').autocomplete = up ? 'new-password' : 'current-password';
  $('#go').textContent = up ? 'Create account' : 'Log in';
  $('#err').textContent = '';
}
$('#tab-in').onclick = () => setMode('in');
$('#tab-up').onclick = () => setMode('up');

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#go');
  btn.disabled = true;
  $('#err').textContent = '';
  try {
    if (mode === 'in') {
      await api('/api/login', { method: 'POST', body: { email: $('#email').value, password: $('#pw').value } });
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
