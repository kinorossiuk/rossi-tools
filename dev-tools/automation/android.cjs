'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { SaxesParser } = require('saxes');
const { collector } = require('./android-targets.js');
const { PreviewError } = require('./public-page.cjs');

async function adb(args, signal) {
  const { stdout } = await promisify(execFile)('adb', args, {
    signal, encoding: 'buffer', timeout: 12000, maxBuffer: 12 * 1024 * 1024,
  });
  return stdout;
}

async function devices(signal, run = adb) {
  const list = await run(['devices', '-l'], signal);
  return list.toString().split('\n').flatMap(line => {
    const match = line.match(/^([^\s-]\S*)\s+device\b(.*)$/);
    if (!match) return [];
    const serial = match[1];
    const model = match[2].match(/\bmodel:(\S+)/)?.[1]?.replaceAll('_', ' ') || 'Android';
    const label = serial.startsWith('emulator-') ? '에뮬레이터 ' + serial.slice(9) : model + ' · ' + serial.slice(-4);
    return [{ serial, label }];
  });
}

// Match by stable attributes only. A device coordinate isn't a reusable Appium locator.
function parseHierarchy(xml, pkg, web = false) {
  const parser = new SaxesParser();
  const tree = collector(pkg, web);
  parser.on('doctype', () => { throw new Error('unexpected document type'); });
  parser.on('opentag', tag => tree.enter(tag.name, tag.attributes));
  parser.on('closetag', tree.leave);
  const end = xml.indexOf('</hierarchy>');
  if (end < 0) throw new PreviewError('화면 요소를 읽지 못했습니다. 기기에서 화면을 열고 다시 시도하세요.');
  parser.write(xml.slice(0, end + 12)).close();
  return tree.result().items;
}

async function captureDevice(serial, web, signal, run = adb) {
  const found = (await devices(signal, run)).some(device => device.serial === serial);
  if (!found) throw new PreviewError('기기 연결이 끊겼습니다. 목록을 다시 열어 확인하세요.');
  const read = (...args) => run(['-s', serial, 'exec-out', ...args], signal);
  const foreground = async () => {
    const output = await read('dumpsys', 'activity', 'activities');
    const match = output.toString().match(/(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\bu\d+\s+([\w.]+)\/([\w.$]+)/);
    if (!match) throw new PreviewError('기기에서 검증할 앱을 열어 주세요.');
    return { appPackage: match[1], appActivity: match[2] };
  };
  const app = await foreground();
  if (web && !['com.android.chrome', 'com.chrome.beta', 'org.chromium.chrome'].includes(app.appPackage)) {
    throw new PreviewError('선택한 기기의 Chrome에서 검증할 웹페이지를 먼저 열어 주세요.');
  }
  const xml = await read('uiautomator', 'dump', '/dev/tty');
  const items = parseHierarchy(xml.toString(), app.appPackage, web);
  const image = await read('screencap', '-p');
  const after = await foreground();
  if (app.appActivity !== after.appActivity || app.appPackage !== after.appPackage ||
      !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    throw new PreviewError('화면이 바뀌었거나 캡처할 수 없습니다. 기기 상태를 확인하세요.');
  }
  return { image: image.toString('base64'), items, ...app };
}

module.exports = { devices, captureDevice, parseHierarchy };
