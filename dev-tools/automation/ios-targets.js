// Both Appium's XML and a local Inspector export use logical screen points.
const RossiIOS = (() => {
  'use strict';

  function collector() {
    const nodes = [];
    const names = new Map();
    let app, hidden = 0, secure = 0, count = 0;
    function enter(tag, attrs) {
      const type = attrs.type || tag;
      if (++count > 20000) throw new Error('화면 요소가 너무 많습니다.');
      if (type === 'XCUIElementTypeApplication') {
        if (app) throw new Error('앱 한 개의 화면만 선택하세요.');
        app = attrs;
      }
      if (hidden || attrs.visible === 'false' || attrs.enabled === 'false') hidden++;
      if (secure || type === 'XCUIElementTypeSecureTextField') secure++;
      if (!app || !/^XCUIElementType[A-Za-z]+$/.test(type)) return;
      const name = attrs.name;
      if (!name || name.length > 256 || name !== name.trim() || /[\r\n\0]/.test(name)) return;
      names.set(name, (names.get(name) || 0) + 1);
      if (secure || hidden || attrs === app) return;
      const input = /(?:TextField|TextView|SearchField)$/.test(type);
      if (input && name === attrs.value) return;
      const kind = input ? 'input' : /(?:Button|Switch|Cell|Link|Key|Segment|Slider)$/.test(type) ? 'click' : 'check';
      nodes.push({ name, kind, x: Number(attrs.x), y: Number(attrs.y), w: Number(attrs.width), h: Number(attrs.height) });
    }
    function leave() {
      if (hidden) hidden--;
      if (secure) secure--;
    }
    function result() {
      const width = Number(app?.width), height = Number(app?.height);
      if (!(width > 0 && width <= 16384 && height > 0 && height <= 16384)) {
        throw new Error('XCUITest의 네이티브 앱 화면 XML을 확인하세요.');
      }
      const items = [];
      for (const node of nodes) {
        if (names.get(node.name) !== 1) continue;
        const left = node.x - Number(app.x || 0), top = node.y - Number(app.y || 0);
        const x = Math.max(0, left), y = Math.max(0, top);
        const w = Math.min(width, left + node.w) - x, h = Math.min(height, top + node.h) - y;
        if (!(w > 0 && h > 0)) continue;
        items.push({ x, y, w, h, selectorType: 'accessibility', selector: node.name,
          title: node.name.slice(0, 80), kind: node.kind });
        if (items.length === 500) break;
      }
      return { width, height, items };
    }
    return { enter, leave, result };
  }

  return { collector };
})();

if (typeof module !== 'undefined') module.exports = RossiIOS;
