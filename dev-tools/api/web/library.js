/* Only an explicitly saved collection and environments go into local storage. */
const ApiLibrary = (() => {
  'use strict';
  const slot = 'rossi.ai-api.library.v1';
  const minLength = 8, maxLength = 128;
  const passwordRange = minLength + '~' + maxLength + '자';
  const changed = '다른 창에서 보관함이 변경되었습니다. 다시 열어 확인하세요.';
  const utf8 = new TextEncoder();
  const random = length => crypto.getRandomValues(new Uint8Array(length));
  let key, salt, revision;
  const encode = bytes => {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  };
  const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  function read() {
    try { return localStorage.getItem(slot); }
    catch { throw Error('브라우저의 이 사이트 저장소에 접근할 수 없습니다. 임시 모드로 사용하세요.'); }
  }
  function lock() {
    key = salt = revision = undefined;
  }
  async function derive(password, salt) {
    const raw = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', iterations: 600000, salt, hash: 'SHA-256' },
      raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function validatePassword(value) {
    if (typeof value !== 'string' || value.length > 2 * maxLength ||
        Array.from(value).length > maxLength || Array.from(value.trim()).length < minLength) {
      throw Error('보관함 비밀번호를 ' + passwordRange + '로 입력하세요. 앞뒤 공백은 최소 길이에 포함되지 않습니다.');
    }
  }
  async function decrypt(raw, password) {
    if (!raw) throw Error('이 브라우저에는 보관함이 없습니다.');
    try {
      const record = JSON.parse(raw);
      const nonce = decode(record.salt);
      if (record.version !== 1 || nonce.length !== 16) throw Error();
      const candidate = await derive(password, nonce);
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(record.iv) }, candidate, decode(record.data));
      const value = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(value.requests) || !Array.isArray(value.environments)) throw Error();
      return { value, candidate, nonce };
    } catch { throw Error('보관함 비밀번호가 맞지 않거나 저장된 데이터가 손상되었습니다.'); }
  }
  async function unlock(password) {
    const raw = read();
    const { value, candidate, nonce } = await decrypt(raw, password);
    if (read() !== raw) throw Error(changed);
    revision = raw;
    key = candidate;
    salt = nonce;
    return value;
  }
  async function write(value, password) {
    if (password !== undefined) {
      validatePassword(password);
      if (key) throw Error('기존 보관함은 비밀번호 변경을 이용하세요.');
    }
    await persist(value, password, revision ?? null, revision);
  }
  async function changePassword(current, next) {
    validatePassword(next);
    const before = read(), initial = revision;
    if (key && before !== initial) throw Error(changed);
    // Reauthenticate the saved snapshot, even in an unlocked tab. Do not
    // replace the active key or saved record until the write succeeds.
    const { value } = await decrypt(before, current);
    await persist(value, next, before, initial);
    return value;
  }
  async function persist(value, password, before, initial) {
    const bytes = utf8.encode(JSON.stringify(value));
    if (bytes.length > 3000000) throw Error('보관함 크기는 3MB까지입니다. 큰 요청을 줄이세요.');
    if (!password && !key) throw Error('보관함을 먼저 여세요.');
    const nonce = password ? random(16) : salt;
    const candidate = password ? await derive(password, nonce) : key;
    const iv = random(12);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, candidate, bytes);
    const raw = JSON.stringify({ version: 1, salt: encode(nonce), iv: encode(iv), data: encode(new Uint8Array(data)) });
    function save() {
      if (read() !== before || revision !== initial) throw Error(changed);
      try { localStorage.setItem(slot, raw); }
      catch { throw Error('저장 공간 또는 브라우저 권한을 확인하세요. 이전 보관함은 유지됩니다.'); }
      key = candidate;
      salt = nonce;
      revision = raw;
    }
    if (navigator.locks) await navigator.locks.request(slot, save);
    else save();
  }
  return { slot, exists: () => read() !== null, open: () => !!key, lock, unlock, write,
    passwordRange, validatePassword, changePassword };
})();
if (typeof module !== 'undefined') module.exports = ApiLibrary;
