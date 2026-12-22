// Small helpers for building the page.

export const $ = (selector) => document.querySelector(selector);

const AS_PROPERTY = new Set(['value', 'disabled', 'selected', 'checked', 'open']);

// Builds an element. Strings become text nodes, so titles from the web can't inject HTML.
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (AS_PROPERTY.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    el.append(child);
  }
  return el;
}

const ICONS = { close: 'M6 6l12 12M18 6 6 18', download: 'M12 4v11m-5-5 5 5 5-5M6 20h12' };
const SVG = 'http://www.w3.org/2000/svg';

export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const spinner = () => h('span', { class: 'spinner' });

// Shows a spinner on the button while `work` runs, then puts its label back.
export async function whileBusy(button, label, work) {
  const idle = [...button.childNodes];
  button.disabled = true;
  button.replaceChildren(spinner(), label);
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.replaceChildren(...idle);
  }
}

export function toast(text) {
  const el = h('div', { class: 'toast' }, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 5000);
}

// A row of buttons where exactly one is pressed.
export function segments({ name, label, options, selected, onSelect }) {
  return h('fieldset', { class: 'segments' },
    h('legend', { class: 'sr-only' }, label),
    options.map(([value, text]) =>
      h('label', {}, h('input', { type: 'radio', name, value, checked: value === selected, onchange: () => onSelect(value) }), text)));
}
