'use strict';

const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { publicReader, PreviewError } = require('./public-page.cjs');
const { demoUrl, demoPage } = require('./scenario.js');

function chromePath() {
  const mac = 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const paths = process.platform === 'darwin' ? [path.join('/', mac), path.join(homedir(), mac)]
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const executable = process.env.CHROME_BIN || paths.find(existsSync) || chromium.executablePath();
  if (!existsSync(executable)) throw new PreviewError('웹 미리보기에 사용할 Chrome을 설치하거나 CHROME_BIN 경로를 확인하세요.');
  return executable;
}

const inspect = require('./web-targets.js');

async function capture(input, mobile, { read, signal } = {}) {
  let url;
  try { url = new URL(input); } catch {}
  if (!url || !/^https?:\/\//i.test(input) || input.length > 2048 || url.username || url.password || url.port) {
    throw new PreviewError('계정 정보와 별도 포트가 없는 HTTP(S) 시작 URL을 입력하세요.');
  }
  const controller = new AbortController();
  const stop = AbortSignal.any([controller.signal, AbortSignal.timeout(18000), ...(signal ? [signal] : [])]);
  const fetchPage = url.href === demoUrl
    ? async address => {
      if (address !== demoUrl) throw new PreviewError('예시 화면은 외부 요청을 사용하지 않습니다.');
      return { contentType: 'text/html; charset=utf-8', body: demoPage };
    }
    : read || publicReader(stop);
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 };
  const width = viewport.width;
  // Chromium may only render approved responses from the route handler.
  // A dead proxy also blocks unhandled requests, including loopback.
  const browser = await chromium.launch({
    executablePath: chromePath(),
    chromiumSandbox: true, timeout: 8000,
    args: ['--proxy-server=http://127.0.0.1:0', '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
  });
  const close = () => browser.close().catch(() => {});
  stop.addEventListener('abort', close, { once: true });
  let reason;
  try {
    stop.throwIfAborted();
    const context = await browser.newContext({
      viewport, isMobile: mobile, hasTouch: mobile, locale: 'ko-KR', reducedMotion: 'reduce',
      serviceWorkers: 'block', acceptDownloads: false,
    });
    const page = await context.newPage();
    context.on('page', popup => popup.close().catch(() => {}));
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.route('**/*', async route => {
      const req = route.request();
      const main = req.resourceType() === 'document';
      try {
        if (req.method() !== 'GET' || req.frame() !== page.mainFrame() ||
            !['document', 'stylesheet', 'image', 'font', 'script', 'fetch', 'xhr'].includes(req.resourceType())) {
          return await route.abort();
        }
        const response = await fetchPage(req.url(), main);
        await route.fulfill(response);
      } catch (error) {
        if (main && error instanceof PreviewError) reason = error;
        await route.abort().catch(() => {});
      }
    });
    await page.goto(input, { waitUntil: 'domcontentloaded', timeout: 12000 });
    await page.waitForLoadState('load', { timeout: 2500 }).catch(() => {});
    await page.evaluate(() => Promise.race([document.fonts.ready.then(() => true), new Promise(r => setTimeout(r, 600))]));
    const height = await page.evaluate(max => {
      window.scrollTo(0, 0);
      return Math.min(max, Math.max(document.documentElement.scrollHeight, innerHeight));
    }, 4320);
    const items = await page.evaluate(inspect, { width, height });
    const image = await page.screenshot({
      clip: { x: 0, y: 0, width, height }, fullPage: true,
      type: 'jpeg', quality: 84, animations: 'disabled', timeout: 4500,
    });
    return { image: image.toString('base64'), items };
  } catch (error) {
    throw reason || error;
  } finally {
    stop.removeEventListener('abort', close);
    controller.abort();
    await close();
  }
}

module.exports = { capture, PreviewError };
