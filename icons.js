// Carregado no <head>: protege contra frames e aplica o tema antes de a página aparecer.

// A CSP em <meta> ignora frame-ancestors, então a proteção é feita aqui.
if (window.top !== window.self) {
  document.documentElement.hidden = true;
  throw new Error('FlashMail não pode ser exibido em frame');
}

(function () {
  let saved = null;
  try { saved = localStorage.getItem('flashmail:theme'); } catch (e) { /* storage indisponível */ }
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = saved || (dark ? 'oled' : 'papel');
})();

const ICONS = {
  bolt: 'M13 2 4 14h7l-1 8 10-13h-7z',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  check: 'M4 12l5 5L20 6',
  plus: 'M12 5v14 M5 12h14',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M19 5l-1.5 1.5 M6.5 17.5 5 19',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
  refresh: 'M20 11a8 8 0 0 0-14-4L4 9 M4 4v5h5 M4 13a8 8 0 0 0 14 4l2-2 M20 20v-5h-5',
  x: 'M6 6l12 12 M18 6 6 18',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v5l3 2'
};

// Monta o SVG com createElementNS (sem innerHTML).
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const k in attrs) svg.setAttribute(k, attrs[k]);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
