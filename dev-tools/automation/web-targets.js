// Runs inside the temporary page. Return only visible geometry and selector
// suggestions. Never read a form control's value or export the document HTML.
function inspect({ width, height }) {
  const controls = 'a[href],button,input,textarea,select,[contenteditable=true],[role=button],[role=link]';
  const labels = '[data-testid],label,h1,h2,h3,h4,h5,h6,p,li,td,th,summary,span,img,[role=heading]';
  const items = [];
  function selector(el) {
    for (const key of ['data-testid', 'id', 'name', 'aria-label']) {
      const value = el.getAttribute(key);
      if (!value || value.length > 128 || /[\r\n\0]/.test(value)) continue;
      // getByTestId searches every tag. A tag-qualified selector can seem
      // unique in preview yet fail in the downloaded script.
      const css = key === 'id' ? '#' + CSS.escape(value)
        : (key === 'data-testid' ? '' : el.localName) + '[' + key + '="' + CSS.escape(value) + '"]';
      if (document.querySelectorAll(css).length === 1) {
        return { css, ...(key === 'data-testid' ? { testId: value } : {}) };
      }
    }
    const parts = [];
    for (let node = el; node; node = node.parentElement) {
      const tag = CSS.escape(node.localName);
      const siblings = node.parentElement ? [...node.parentElement.children].filter(s => s.localName === node.localName) : [];
      parts.unshift(siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag);
      const css = parts.join(' > ');
      if (css.length > 512) break;
      if (document.querySelectorAll(css).length === 1) return { css };
    }
  }
  for (const query of [controls, labels]) {
    for (const el of [...document.querySelectorAll(query)].slice(0, 1800)) {
      if (el.matches('input[type=password],input[type=hidden]')) continue;
      if (items.length >= 500) break;
      if (query === labels && el.closest(controls)) continue;
      const box = el.getBoundingClientRect();
      const x = Math.max(0, box.left), y = Math.max(0, box.top);
      const w = Math.min(box.right, width) - x, h = Math.min(box.bottom, height) - y;
      if (w < 3 || h < 3 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (y + h / 2 < innerHeight && !el.contains(document.elementFromPoint(x + w / 2, y + h / 2))) continue;
      const locator = selector(el);
      if (!locator) continue;
      const text = el.matches('input,textarea,select,[contenteditable=true]') || el.querySelector('input,textarea,select,[contenteditable=true]') ? ''
        : (el.innerText || '').trim().replace(/\s+/g, ' ');
      const title = text || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.alt || el.localName;
      const entry = el.matches('textarea,[contenteditable=true],input:not([type]),input:is([type=text],[type=email],[type=tel],[type=search],[type=url],[type=number])');
      items.push({ ...locator, x, y, w, h, title: title.slice(0, 80), text: text.length <= 512 ? text : '',
        kind: entry ? 'input' : query === controls ? 'click' : 'check' });
    }
  }
  return items;
}

if (typeof module !== 'undefined') module.exports = inspect;
