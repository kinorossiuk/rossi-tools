  // Included in the pinned editor closure. Practice and work never share a draft.
  const examples = new Map();

  function switchExample(config) {
    const saved = examples.get(key(config));
    if (!saved) return false;
    if (draft === saved) {
      activate(config);
      status('작성하던 내용으로 돌아왔습니다.');
    } else {
      activate(config, null, examples);
      status('이 탭에서 연습하던 예시를 열었습니다.');
    }
    return true;
  }

  function resetExample(config) {
    if (draft !== examples.get(key(config))) return false;
    if (window.confirm('예시에서 바꾼 내용을 지우고 내 작업으로 돌아갈까요?')) {
      examples.delete(key(config));
      activate(config);
    }
    return true;
  }

  function selectDraft(config, replacement, store) {
    const id = key(config);
    if (replacement || !store.has(id)) {
      store.set(id, { config, steps: replacement || [], editing: -1, form: {} });
    }
    const practice = store === examples;
    byId('example').textContent = practice ? '내 작업으로' : '예시로 시작';
    byId('example').title = practice ? '예시를 닫고 작성하던 내용으로 돌아갑니다.' : '작성 중인 내용은 그대로 두고 예시를 엽니다.';
    byId('reset').textContent = practice ? '예시 초기화' : '초기화';
    return store.get(id);
  }
