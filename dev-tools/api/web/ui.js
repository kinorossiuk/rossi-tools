const ApiUI = (() => {
  'use strict';
  const M = ApiModel;
  const $ = id => document.getElementById(id);
  function el(tag, text, classes) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (classes) node.className = classes;
    return node;
  }
  function container(classes, ...children) {
    const node = el('div', undefined, classes);
    node.append(...children);
    return node;
  }
  function button(label, action, classes, title) {
    const b = el('button', label, classes);
    b.type = 'button';
    if (title) {
      b.title = title;
      b.setAttribute('aria-label', title);
    }
    b.onclick = action;
    return b;
  }
  function input(name, value, type = 'text') {
    const node = el('input');
    node.type = type;
    node.setAttribute('aria-label', name);
    node.spellcheck = false;
    node.autocomplete = type === 'password' ? 'new-password' : 'off';
    if (type === 'checkbox') node.checked = !!value;
    else node.value = value || '';
    return node;
  }
  function label(name, field) {
    const node = el('label');
    if (field.type === 'checkbox') {
      node.className = 'inline';
      node.append(field, name);
    } else node.append(name, field);
    return node;
  }
  let timer;
  function toast(message, error = false) {
    clearTimeout(timer);
    const node = $('toast');
    node.textContent = message;
    node.classList.toggle('danger', error);
    node.hidden = false;
    timer = setTimeout(() => { node.hidden = true; }, error ? 5700 : 3000);
  }
  function showError(error) {
    toast(error.message, true);
  }
  function ask(title, content, action, submit, hideBack = false) {
    const dialog = $('modal');
    if (dialog.open) return Promise.resolve(false);
    $('dialog-title').textContent = title;
    $('dialog-content').replaceChildren(...content);
    $('dialog-error').textContent = '';
    $('back').hidden = hideBack;
    $('confirm').textContent = action;
    return new Promise(resolve => {
      let busy = false;
      let accepted = false;
      $('dialog-form').onsubmit = async event => {
        event.preventDefault();
        if (busy) return;
        $('dialog-error').textContent = '';
        $('confirm').disabled = busy = true;
        try {
          if (submit) await submit();
          accepted = true;
          dialog.close();
        } catch (error) {
          $('dialog-error').textContent = error.message;
          $('dialog-error').scrollIntoView({ block: 'nearest' });
        } finally { $('confirm').disabled = busy = false; }
      };
      $('close').onclick = $('back').onclick = () => { if (!busy) dialog.close(); };
      dialog.oncancel = e => { if (busy) e.preventDefault(); };
      dialog.onclose = () => {
        $('dialog-content').replaceChildren();
        $('dialog-form').onsubmit = dialog.onclose = $('close').onclick = $('back').onclick = dialog.oncancel = null;
        resolve(accepted);
      };
      dialog.showModal();
      dialog.scrollTop = 0;
      const first = dialog.querySelector('#dialog-content input:not([type=checkbox]):not([type=file]),textarea');
      if (first && !first.readOnly) first.focus({ preventScroll: true });
      else ($('back').hidden ? $('confirm') : $('back')).focus({ preventScroll: true });
    });
  }

  // The trailing empty input in a name/value table is not part of the model
  // until the user edits it, so rendering a tab does not change its request.
  function table(host, kind, items, change) {
    const checks = kind === 'checks';
    const env = kind === 'env';
    const names = checks ? ['검증 항목', '경로 또는 헤더', '기대값']
      : env ? ['변수 이름', '값', '숨김'] : [kind === 'headers' ? '헤더 이름' : '이름', '값'];
    const limit = checks || kind === 'headers' ? 100 : 500;
    const grid = container('kv ' + (checks ? 'checks' : env ? 'env-vars' : ''));
    const header = container('kv-head', ...names.map(s => el('span', s)));
    const add = button('＋ ' + (checks ? '검증 추가' : env ? '변수 추가' : '행 추가'), () => {
      if (items.length >= limit) return;
      items.push(checks ? M.check('status', '200') : M.row());
      change();
      draw();
      grid.lastChild.querySelector('select,input[type=text]')?.focus();
    });
    const line = container('add-line', add);
    if (checks) line.append(el('span', '경로 예시  $.items[0].name  ·  문자열 숫자는 "123"처럼 입력'));
    if (env) line.append(el('span', document.body.dataset.mode === 'browser'
      ? '숨김 값은 설정 공유에서 제외합니다.' : '숨김은 값 표시만 가립니다.'));
    host.replaceChildren(grid, line);

    function draw() {
      grid.replaceChildren(header);
      add.disabled = items.length >= limit;
      grid.hidden = !items.length && checks;
      (items.length || checks ? items : [M.row()]).forEach((item, index) => {
        const row = container('');
        const update = () => {
          if (index === items.length) items.push(item);
          change();
        };
        if (!env) {
          const enabled = input((index + 1) + '행 사용', item.on, 'checkbox');
          enabled.onchange = () => { item.on = enabled.checked; update(); };
          row.append(enabled);
        }
        const key = input(checks ? names[1] : names[0], item.key);
        const value = input(checks ? names[2] : names[1], item.value, item.secret ? 'password' : 'text');
        key.oninput = () => { item.key = key.value; update(); };
        value.oninput = () => { item.value = value.value; update(); };
        if (checks) {
          const select = el('select');
          select.setAttribute('aria-label', '검증 항목');
          for (const [op, name] of Object.entries(M.tests)) select.add(new Option(name, op));
          select.value = item.op;
          select.onchange = () => {
            Object.assign(item, M.check(select.value, { status: '200', time: '1000' }[select.value]), { on: item.on });
            change();
            draw();
            grid.children[index + 1].querySelector('input[type=text]:enabled')?.focus();
          };
          key.disabled = !['exists', 'equals', 'header'].includes(item.op);
          value.disabled = item.op === 'exists';
          key.placeholder = item.op === 'header' ? 'Content-Type' : key.disabled ? '' : '$.status';
          value.placeholder = value.disabled ? '' : '기대값';
          row.append(select);
        } else {
          key.placeholder = env ? 'baseUrl' : '이름';
          value.placeholder = env && item.key === 'baseUrl' ? 'https://qa.example' : '값';
        }
        row.append(key, value);
        if (env) {
          const secret = input('값 숨김', item.secret, 'checkbox');
          secret.onchange = () => {
            item.secret = secret.checked;
            value.type = item.secret ? 'password' : 'text';
            update();
          };
          row.append(secret);
        }
        row.append(button('×', () => {
          items.splice(index, 1);
          change();
          draw();
        }, 'icon', (index + 1) + '행 삭제'));
        grid.append(row);
      });
    }
    draw();
    if (checks && !items.length) line.lastChild.textContent = '상태 코드, 응답 시간, JSON 필드 등을 확인합니다.';
  }

  function renderBody(output, body, pretty) {
    const pre = el('pre');
    output.append(pre);
    if (!body) {
      pre.append(el('span', '본문이 없습니다.', 'hint'));
      return body;
    }
    // Keep numeric literals and duplicate keys intact in the response viewer.
    let json = pretty && body.length <= 120000;
    if (json) {
      try { JSON.parse(body); } catch { json = false; }
    }
    if (!json) {
      pre.textContent = body;
      return body;
    }
    const tokens = body.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
    if (tokens.length > 14000) {
      pre.textContent = body;
      return body;
    }
    let level = 0;
    let line = el('span', '', 'line');
    const lines = [];
    const newline = () => {
      lines.push(line.textContent);
      pre.append(line);
      line = el('span', '  '.repeat(Math.min(32, level)), 'line');
    };
    for (let i = 0; i < tokens.length; i++) {
      const part = tokens[i];
      if (part === '{' || part === '[') {
        line.append(part);
        if (['}', ']'].includes(tokens[i + 1])) line.append(tokens[++i]);
        else { level++; newline(); }
      } else if (part === '}' || part === ']') {
        level--;
        newline();
        line.append(part);
      } else if (part === ',') {
        line.append(',');
        newline();
      } else if (part === ':') line.append(': ');
      else {
        const type = part[0] === '"' ? (tokens[i + 1] === ':' ? 'key' : 'str') : /^[tfn]/.test(part) ? 'bool' : 'num';
        line.append(el('span', part, type));
      }
    }
    newline();
    return lines.join('\n');
  }

  function output(view, response, results) {
    const host = $('output');
    host.replaceChildren();
    host.scrollTop = 0;
    if (view === 'headers') {
      for (const [name, value] of response.headers) {
        host.append(container('result-line', el('strong', name), el('span', value)));
      }
      return response.headers.map(h => h.join(': ')).join('\n');
    }
    if (view === 'checks') {
      if (!results.length) host.append(el('p', '요청의 검증 탭에서 항목을 추가하세요. 이 응답에도 바로 적용됩니다.', 'hint'));
      for (const item of results) {
        host.append(container('result-line verdict', el('b', item.pass ? '통과' : '실패', 'outcome ' + (item.pass ? 'good' : 'bad')),
          container('', el('strong', item.label), el('small', item.detail))));
      }
      return results.map(r => [r.pass ? '통과' : '실패', r.label, r.detail].join('  ')).join('\n');
    }
    return renderBody(host, response.body, view === 'pretty');
  }
  function format(body) {
    JSON.parse(body);
    return renderBody(el('div'), body, true);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('클립보드에 복사했습니다.');
    } catch { throw Error('클립보드 권한을 확인하거나 직접 선택해 복사하세요.'); }
  }
  function download(name, text) {
    const type = name.endsWith('.json') ? 'application/json' : 'text/plain';
    const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return { $, el, container, button, input, label, toast, showError, ask, table, output, format, copy, download };
})();
