'use strict';

const dns = require('node:dns/promises');
const http = require('node:http');
const https = require('node:https');
const ip = require('ipaddr.js');

class PreviewError extends Error {}

// Resolve once and connect to that exact public address. No browser or application
// cookies, authorization, user-supplied headers, or automatic redirects.
async function publicTarget(input, lookup = dns.lookup) {
  let url;
  try { url = new URL(input); } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.port ||
      url.username || url.password || !url.hostname.includes('.') || url.href.length > 4096 ||
      /\.(?:localhost|local|internal|home|lan)\.?$/i.test(url.hostname)) {
    throw new PreviewError('계정 정보가 없는 공개 HTTP(S) 웹 주소만 미리 볼 수 있습니다.');
  }
  const records = await lookup(url.hostname, { all: true, family: 4 });
  if (!records.length || records.some(({ address }) => ip.parse(address).range() !== 'unicast')) {
    throw new PreviewError('내부망과 로컬 주소는 미리 볼 수 없습니다.');
  }
  return { url, address: records[0].address };
}

function request(target, signal, consume) {
  const { url, address } = target;
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(url, {
      signal, agent: false, family: 4,
      lookup: (_host, _options, done) => done(null, address, 4),
      headers: { 'Accept-Encoding': 'identity', 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.6' },
    }, res => {
      let length = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 5 * 1024 * 1024 || !consume(chunk.length)) {
          res.destroy(new PreviewError('미리보기 용량을 초과했습니다.'));
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        const headers = {};
        for (const key of ['content-type', 'content-encoding', 'content-security-policy',
          'access-control-allow-origin', 'x-content-type-options', 'location']) {
          if (typeof res.headers[key] === 'string') headers[key] = res.headers[key];
        }
        resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks) });
      });
    });
    req.setTimeout(6000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function publicReader(signal) {
  let bytes = 0, requests = 0;
  return async (input, document) => {
    if (++requests > 100 || bytes > 24 * 1024 * 1024) throw new PreviewError('미리보기 요청 한도를 초과했습니다.');
    const target = await publicTarget(input);
    const response = await request(target, signal, size => (bytes += size) <= 24 * 1024 * 1024);
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      await publicTarget(new URL(response.headers.location, target.url));
    } else if (document && (response.status >= 400 ||
        !/^text\/html\b/i.test(response.headers['content-type'] || ''))) {
      throw new PreviewError('대상 페이지를 열 수 없습니다. 웹 주소와 접근 권한을 확인하세요.');
    }
    return response;
  };
}

module.exports = { publicReader, publicTarget, PreviewError };
