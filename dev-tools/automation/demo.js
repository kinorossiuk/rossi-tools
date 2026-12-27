// Rehearse only the bundled order form. Selectors live in a detached document
// so an imported scenario cannot interact with the editor or execute scripts.
const RossiDemo = (() => {
  'use strict';

  const dialog = document.getElementById('demo');
  const card = document.getElementById('demo-card');
  const list = document.getElementById('demo-steps');
  const result = document.getElementById('demo-result');
  const normalize = s => s.trim().replace(/\s+/g, ' ');
  let timer;

  function locate(doc, step) {
    const selector = step.selector;
    let matches;
    try {
      if (step.selectorType === 'testId') {
        matches = [...doc.querySelectorAll('[data-testid]')].filter(e => e.dataset.testid === selector);
      } else if (step.selectorType === 'text') {
        matches = [...doc.querySelectorAll('main > *')].filter(e => normalize(e.textContent) === normalize(selector));
      } else if (/^(?:\/\/|\.\/\/|xpath=)/.test(selector)) {
        const found = doc.evaluate(selector.replace(/^xpath=/, ''), doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
        matches = Array.from({ length: found.snapshotLength }, (_, i) => found.snapshotItem(i));
      } else {
        matches = [...doc.querySelectorAll(selector.replace(/^css=/, ''))];
      }
    } catch {
      throw new Error('예시 화면에서 사용할 CSS 또는 XPath를 확인하세요.');
    }
    if (matches.length > 1) throw new Error('여러 요소가 일치합니다. 하나만 선택하세요.');
    if (!matches[0]?.matches?.('main > *')) throw new Error('주문 조회 화면에서 대상을 찾을 수 없습니다.');
    return matches[0];
  }

  function show(doc, selected) {
    // Avoid duplicating IDs that also exist in the editor.
    const view = doc.querySelector('main').cloneNode(true);
    for (const el of view.querySelectorAll('[id]')) el.removeAttribute('id');
    if (selected) view.children[[...selected.parentNode.children].indexOf(selected)].className = 'current';
    card.replaceChildren(view);
  }

  function perform(doc, step) {
    if (step.type === 'wait') return;
    const target = locate(doc, step);
    if (step.type === 'type') {
      if (target.localName !== 'input') throw new Error('입력 동작에는 주문 번호 입력란을 선택하세요.');
      target.value = step.value;
    } else if (step.type === 'click' && target.localName === 'button') {
      doc.getElementById('status').textContent = RossiScenario.demoSuccess;
    }
    show(doc, target);
    if (step.type === 'assertText' && normalize(target.textContent) !== normalize(step.value)) {
      throw new Error('기대 문구와 화면의 문구가 다릅니다.');
    }
  }

  function run(project) {
    const { config, steps } = RossiScenario.validate(project);
    if (config.tool !== 'playwright' || config.url !== RossiScenario.demoUrl || dialog.open) return;
    const doc = new DOMParser().parseFromString(RossiScenario.demoForm, 'text/html');
    show(doc);
    list.replaceChildren();
    result.className = '';
    dialog.showModal();
    dialog.scrollTop = 0;
    let index = 0;
    function next() {
      if (!dialog.open) return;
      const step = steps[index];
      const row = document.createElement('li');
      const label = RossiScenario.actions[step.type].label;
      row.textContent = label + ' · ' + (step.type === 'wait' ? step.seconds + '초' : step.selector);
      list.append(row);
      list.scrollTop = list.scrollHeight;
      result.textContent = (index + 1) + ' / ' + steps.length + ' 단계 확인 중';
      timer = setTimeout(() => {
        if (!dialog.open) return;
        try {
          perform(doc, step);
          row.textContent += ' · 통과';
          if (++index < steps.length) next();
          else result.textContent = steps.length + '단계 모두 통과했습니다.';
        } catch (error) {
          row.className = result.className = 'error';
          row.textContent += ' · 실패';
          result.textContent = (index + 1) + '번 단계에서 중단했습니다. ' + error.message;
        }
      }, step.type === 'wait' ? Math.round(step.seconds * 1000) : 350);
    }
    next();
  }

  document.getElementById('demo-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    clearTimeout(timer);
    card.replaceChildren();
    list.replaceChildren();
    result.textContent = '';
  });
  return { run };
})();
