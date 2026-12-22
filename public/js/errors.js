// The red box that explains what went wrong and how to fix it.

import { h, toast } from './dom.js';
import { BROWSERS, getSettings, saveSettings } from './settings.js';

const NEEDS_SIGN_IN = ['login', 'private', 'cookies'];

/**
 * @param {{ code?: string, message: string, hint?: string, details?: string }} error
 * @param {{ retry?: () => unknown }} [options]   Offers to sign in and try again, when that could help
 */
export function errorBox({ code, message, hint, details }, { retry } = {}) {
  return h('div', { class: 'error-box', role: 'alert' },
    h('p', { class: 'error-title' }, message || 'Something went wrong.'),
    hint && h('p', { class: 'error-hint' }, hint),
    retry && NEEDS_SIGN_IN.includes(code) && signInRow(code, retry),
    details && h('details', {}, h('summary', {}, 'Technical details'), h('pre', {}, details)));
}

function signInRow(code, retry) {
  const { cookiesBrowser } = getSettings();
  const select = h('select', { id: 'retry-browser' },
    code === 'cookies' && h('option', { value: '' }, 'Off'),
    Object.entries(BROWSERS).map(([value, name]) => h('option', { value, selected: value === cookiesBrowser }, name)));
  const button = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    button.disabled = true;
    try {
      await saveSettings({ cookiesBrowser: select.value });
      await retry();
    } catch (err) {
      toast(err.message);
    } finally {
      button.disabled = false;
    }
  } }, 'Try again');
  return h('div', { class: 'cookie-row' }, h('label', { for: 'retry-browser' }, 'Use my sign-in from'), select, button);
}
