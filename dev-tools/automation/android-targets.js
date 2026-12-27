// Shared by the browser's offline XML import and the ADB preview. Do not
// retain the original XML, password subtrees or the contents of input fields.
const RossiAndroid = (() => {
  'use strict';

  function collector(pkg, web = false) {
    const nodes = [], stack = [];
    const counts = new Map(), packages = new Set();
    let count = 0;
    function enter(tag, a) {
      if (++count > 20000 || stack.length > 200) throw new Error('화면 요소가 너무 많거나 구조가 너무 깊습니다.');
      if (!stack.length && tag !== 'hierarchy') throw new Error('Android UIAutomator 화면 XML을 확인하세요.');
      const parent = stack.at(-1);
      const type = a.class || tag;
      const field = /EditText$/.test(type) || a.editable === 'true';
      const insideWebView = parent?.insideWebView || type === 'android.webkit.WebView';
      const click = parent?.click || a.clickable === 'true';
      const secure = parent?.secure || a.password === 'true';
      const hidden = parent?.hidden || a.enabled === 'false' || a.displayed === 'false' || a['visible-to-user'] === 'false';
      const editing = parent?.editing || field;
      stack.push({ insideWebView, click, secure, hidden, editing });
      if (!a.package || (pkg && pkg !== a.package) || (web && !insideWebView)) return;
      packages.add(a.package);
      if (secure || (editing && !field)) return;
      const candidates = {
        id: web ? '' : a['resource-id'],
        accessibility: web || field ? '' : a['content-desc'],
        text: field ? '' : a.text,
      };
      for (const [kind, attr] of Object.entries(candidates)) {
        if (attr) counts.set(kind + ':' + attr, (counts.get(kind + ':' + attr) || 0) + 1);
      }
      if (hidden || (!field && !candidates.text && !candidates.accessibility && a.clickable !== 'true')) return;
      const bounds = a.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
      if (!bounds) return;
      const [, x, y, right, bottom] = bounds.map(Number);
      if (!(x < right && y < bottom && right <= 16384 && bottom <= 16384)) return;
      nodes.push({ x, y, w: right - x, h: bottom - y, field, click, candidates });
    }
    function leave() { stack.pop(); }
    function result() {
      if (packages.size > 1) throw new Error('여러 앱이 있습니다. Android 패키지명을 먼저 입력한 뒤 다시 여세요.');
      const items = [];
      for (const { x, y, w, h, field, click, candidates } of nodes) {
        const match = Object.entries(candidates).find(([type, attr]) =>
          attr && attr.trim() && attr.length <= 256 && !/[\r\n\0]/.test(attr) && counts.get(type + ':' + attr) === 1);
        if (!match) continue;
        const [selectorType, selector] = match;
        items.push({ x, y, w, h, selectorType, selector,
          title: (candidates.text || candidates.accessibility || selector).slice(0, 80),
          kind: field ? 'input' : click ? 'click' : 'check' });
        if (items.length === 500) break;
      }
      return { appPackage: packages.values().next().value, items };
    }
    return { enter, leave, result };
  }

  return { collector };
})();

if (typeof module !== 'undefined') module.exports = RossiAndroid;
