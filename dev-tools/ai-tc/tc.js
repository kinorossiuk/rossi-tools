(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const cases = $('cases'), dialog = $('import'), needs = $('ai-needs'), prompt = $('ai-prompt');
  const fields = [...$('case').content.querySelectorAll('[name]')];
  const limit = 100;
  const examples = [
    { title:'등록된 주문 번호 조회', priority:'P1', precondition:'테스트 주문 QA-1024가 있다.',
      steps:'주문 조회 화면을 연다.\nQA-1024를 입력하고 조회를 누른다.', expected:'해당 주문의 상세 정보가 표시된다.' },
    { title:'주문 번호를 비우고 조회', priority:'P2', precondition:'주문 조회 화면이 열려 있다.',
      steps:'주문 번호를 비운다.\n조회를 누른다.', expected:'입력 안내가 표시되고 조회 요청은 전송되지 않는다.' },
  ];
  function prepare() {
    $('feedback').textContent = '';
    $('ai-copy').disabled = !needs.value.trim();
    prompt.value = [
      '아래 요구사항의 정상, 예외, 경계값 테스트 케이스를 한국어로 작성해 줘.',
      '명시되지 않은 조건은 사전 조건에 가정으로 표시해. 중복을 빼고 최대 30개로 작성해.',
      '예시와 동일한 키를 사용해. priority는 P1, P2, P3 중 하나, 나머지 필드는 문자열로 작성해.',
      '설명이나 코드 블록 없이 JSON 배열만 반환해.', JSON.stringify(examples.slice(0, 1), null, 2),
      '요구사항', needs.value.trim(),
    ].join('\n');
  }
  needs.oninput = prepare;
  prepare();
  $('ai-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(prompt.value);
      $('feedback').textContent = '복사했습니다. AI에서 받은 JSON을 가져오세요.';
    } catch {
      $('preview').open = true;
      prompt.select();
      $('feedback').textContent = '선택된 프롬프트를 직접 복사하세요.';
    }
  };
  function update() {
    const count = cases.childElementCount;
    $('count').textContent = count + '개';
    $('empty').hidden = count > 0;
    $('save').disabled = !count;
    $('add').disabled = count >= limit;
    $('example').disabled = count + examples.length > limit;
    [...cases.children].forEach((row, i) => {
      row.querySelector('b').textContent = 'TC-' + String(i + 1).padStart(3, '0');
    });
  }
  function append(items) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const row = $('case').content.firstElementChild.cloneNode(true);
      for (const field of row.querySelectorAll('[name]')) {
        if (item) field.value = item[field.name] ?? '';
      }
      row.querySelector('button').onclick = () => {
        if ([...row.querySelectorAll('input,textarea')].some(el => el.value)) {
          if (!confirm('이 테스트 케이스를 삭제할까요?')) return;
        }
        row.remove();
        update();
      };
      fragment.append(row);
    }
    const first = fragment.querySelector('input');
    cases.append(fragment);
    update();
    first.focus();
  }
  $('example').onclick = $('sample').onclick = () => {
    if (!needs.value.trim()) {
      needs.value = '주문 번호를 입력하고 조회하면 주문 상세 정보가 보인다. 빈 번호로 조회하면 요청 없이 입력 안내가 나타난다.';
      prepare();
    }
    append(examples);
  };
  $('add').onclick = () => append([null]);
  $('open').onclick = $('ai-result').onclick = () => {
    $('file').value = $('error').textContent = $('json').value = '';
    $('json').placeholder = JSON.stringify(examples.slice(0, 1), null, 2);
    dialog.showModal();
  };
  $('close').onclick = () => dialog.close();
  // Covers 100 cases even when every character needs a JSON escape.
  const maxBytes = 8 * 1024 * 1024;
  $('file').onchange = async () => {
    const file = $('file').files[0];
    if (!file) return;
    $('json').value = '';
    if (file.size > maxBytes) {
      $('error').textContent = '8MB 이내의 JSON 파일을 선택하세요.';
      return;
    }
    try {
      const text = await file.text();
      if (file === $('file').files[0] && !$('json').value) {
        $('json').value = text;
        $('error').textContent = '';
      }
    } catch { $('error').textContent = '파일을 읽을 수 없습니다.'; }
  };
  $('load').onclick = () => {
    try {
      const text = $('json').value.trim();
      if (new TextEncoder().encode(text).length > maxBytes) throw Error('8MB 이내의 JSON을 사용하세요.');
      const items = JSON.parse(text);
      if (!Array.isArray(items) || !items.length) throw Error('테스트 케이스를 JSON 배열로 입력하세요.');
      if (items.length + cases.childElementCount > limit) throw Error('한 탭에 100개까지 추가할 수 있습니다.');
      for (const [index, item] of items.entries()) {
        for (const field of fields) {
          const value = item?.[field.name];
          if (field.name === 'precondition' && value == null) continue;
          if (field.name === 'priority' ? !['P1','P2','P3'].includes(value)
              : typeof value !== 'string' || (field.required && !value.trim()) || value.length > field.maxLength
                || (field.name === 'title' && /[\r\n]/.test(value))) {
            throw Error((index + 1) + '번째 TC의 ' + field.name + ' 값을 확인하세요.');
          }
        }
      }
      dialog.close();
      append(items);
    } catch (error) {
      $('error').textContent = error instanceof SyntaxError ? '설명과 코드 블록을 뺀 JSON 배열을 붙여넣으세요.' : error.message;
    }
  };
  $('save').onclick = () => {
    const items = [];
    for (const row of cases.children) {
      const item = {};
      for (const field of row.querySelectorAll('[name]')) {
        if (field.required && !field.value.trim()) {
          field.value = '';
          field.reportValidity();
          return;
        }
        item[field.name] = field.value;
      }
      items.push(item);
    }
    const file = new Blob([JSON.stringify(items, null, 2)], { type:'application/json' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(file);
    anchor.download = 'rossi-tc.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
  };
})();
