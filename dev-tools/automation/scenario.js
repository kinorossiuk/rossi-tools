// A classic script so the editor also works when opened from disk.
const RossiScenario = (() => {
  'use strict';

  // A reserved example address keeps the same fixture in preview and exports.
  const demoUrl = 'https://rossi-demo.test/';
  const demoSuccess = '조회 완료';
  // The editor only needs the form. Its CSP also covers detached documents
  // in some Android WebViews, so leave the standalone styles and handler out.
  function orderForm(interactive) {
    const click = interactive ? ` onclick="document.querySelector('#status').textContent='${demoSuccess}'"` : '';
    return `<main><h1>주문 조회</h1><input id="order" placeholder="주문 번호" aria-label="주문 번호">
<button data-testid="lookup"${click}>조회</button>
<p id="status">조회할 주문 번호를 입력하세요.</p></main>`;
  }
  const demoPage = `<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>주문 조회</title>
<style>body{margin:0;background:#eef1f5;color:#182032;font:16px system-ui}
main{max-width:520px;margin:12vh auto;padding:28px;background:white;border-radius:16px}
h1{margin:0 0 24px}p{margin:12px 0}button,input{font:inherit;padding:12px;border:1px solid #a9b4c4;border-radius:6px}
button{background:#2455b4;color:white;cursor:pointer}input{width:58%}</style>
${orderForm(true)}</html>`;

  const actions = {
    click: { label: '클릭', locator: true },
    type: { label: '입력', locator: true, value: '입력할 내용' },
    screenshot: { label: '표시 확인', locator: true },
    assertText: { label: '문구 검증', locator: true, value: '기대 문구' },
    wait: { label: '대기' },
    tapOn: { label: '터치', locator: true },
    inputText: { label: '텍스트 입력', locator: true, value: '입력할 내용' },
    scrollUntilVisible: { label: '보일 때까지 스크롤', locator: true },
    visible: { label: '표시 확인', locator: true },
    takeScreenshot: { label: '스크린샷 저장' },
    back: { label: '뒤로가기' },
  };

  function defaults(tool, platform = 'android', target = 'web') {
    if (tool === 'playwright') {
      return { tool, browser: 'chromium', format: 'js', url: '' };
    }
    if (tool !== 'appium' || !['android', 'ios'].includes(platform) || !['web', 'app'].includes(target)) {
      throw new Error('도구와 실행 대상을 확인하세요.');
    }
    const android = platform === 'android';
    return {
      tool, platform, target, serverUrl: 'http://127.0.0.1:4723',
      deviceName: android ? 'Android' : 'iPhone', udid: '', platformVersion: '',
      ...(target === 'web' ? { url: '' } : android ? { appPackage: '', appActivity: '' } : { bundleId: '' }),
    };
  }

  function actionTypes(config) {
    if (config.tool === 'playwright') return ['click', 'type', 'screenshot', 'assertText', 'wait'];
    const types = ['tapOn', 'inputText', 'scrollUntilVisible', 'visible', 'takeScreenshot'];
    if (config.platform !== 'ios' || config.target !== 'app') types.push('back');
    return types;
  }

  function selectorTypes(config) {
    if (config.tool === 'playwright') return { locator: 'CSS / XPath', testId: '테스트 ID', text: '텍스트 일치' };
    if (config.target === 'web') return { css: 'CSS', xpath: 'XPath', id: 'ID', text: '텍스트 일치' };
    return {
      accessibility: 'Accessibility ID', xpath: 'XPath',
      ...(config.platform === 'android' ? { id: 'Android resource ID', text: '텍스트 일치' } : {}),
    };
  }

  const fields = {
    serverUrl: 'Appium 서버 주소', deviceName: '기기 이름', url: '시작 URL',
    appPackage: 'Android 패키지명', appActivity: '실행 Activity', bundleId: 'iOS Bundle ID',
    udid: 'UDID', platformVersion: 'OS 버전',
  };

  function validateConfig(input) {
    const config = defaults(input?.tool, input?.platform, input?.target);
    for (const key of Object.keys(config)) {
      const value = input[key];
      if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
        throw new Error(`${fields[key] || key} 항목을 확인하세요.`);
      }
      config[key] = value.trim();
      if (key in fields && !config[key] && !['udid', 'platformVersion'].includes(key)) {
        throw new Error(`${fields[key]} 항목은 필수입니다.`);
      }
      if (key === 'url' || key === 'serverUrl') {
        let url;
        try { url = new URL(config[key]); } catch { /* Report the field, never the input. */ }
        if (!url || !/^https?:\/\//i.test(config[key]) || url.username || url.password) {
          throw new Error(`${fields[key]}에 계정 정보가 없는 HTTP(S) 주소를 입력하세요.`);
        }
        if (key === 'url' && url.href === demoUrl) config.url = demoUrl;
      }
    }
    if (config.tool === 'playwright') {
      if (!['chromium', 'webkit', 'firefox'].includes(config.browser)) throw new Error('지원하지 않는 브라우저입니다.');
      if (!['js', 'txt'].includes(config.format)) throw new Error('저장 형식을 확인하세요.');
    }
    return config;
  }

  function validateStep(config, input) {
    const type = input?.type;
    if (!actionTypes(config).includes(type)) throw new Error('이 환경에서 지원하지 않는 동작입니다.');
    const step = { type };
    if (type === 'wait') {
      const seconds = input.seconds;
      if (!['number', 'string'].includes(typeof seconds) || !/^\d+(\.\d{1,3})?$/.test(seconds)
          || Number(seconds) <= 0 || Number(seconds) * 1000 > 2147483647) {
        throw new Error('대기 시간은 0보다 큰 초 단위 숫자로 입력하세요. 소수점 아래 세 자리까지 지원합니다.');
      }
      step.seconds = Number(seconds);
    }
    if (actions[type].locator) {
      if (typeof input.selectorType !== 'string' || !Object.hasOwn(selectorTypes(config), input.selectorType)) {
        throw new Error('이 환경에서 지원하지 않는 선택자 종류입니다.');
      }
      if (typeof input.selector !== 'string' || !input.selector.trim() || /[\r\n\0]/.test(input.selector)) {
        throw new Error('선택자 값을 한 줄로 입력하세요.');
      }
      step.selectorType = input.selectorType;
      step.selector = input.selector;
    }
    if (actions[type].value) {
      if (typeof input.value !== 'string' || !input.value.length) throw new Error(`${actions[type].value} 항목을 채워 주세요.`);
      step.value = input.value;
    }
    return step;
  }

  // Rebuild from known fields. Never use imported code, labels or filenames.
  function validate(project) {
    if (project?.version !== 1 || !Array.isArray(project.steps)) throw new Error('ROSSI 시나리오 JSON 파일을 선택하세요.');
    const config = validateConfig(project.config);
    if (!project.steps.length) throw new Error('단계를 하나 이상 추가하세요.');
    const steps = project.steps.map((input, index) => {
      try { return validateStep(config, input); }
      catch (error) { throw new Error(`${index + 1}번 단계 · ${error.message}`); }
    });
    return { version: 1, config, steps };
  }

  // JSON string literals also work as Python string literals. Keep data out of code and comments.
  const quote = value => JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

  function playwrightStep(step) {
    if (step.type === 'wait') return `await page.waitForTimeout(${Math.round(step.seconds * 1000)});`;
    const selector = quote(step.selector);
    const locator = {
      locator: `page.locator(${selector})`, text: `page.getByText(${selector}, { exact: true })`,
      testId: `page.getByTestId(${selector})`,
    }[step.selectorType];
    switch (step.type) {
      case 'click': return `await ${locator}.click();`;
      case 'type': return `await ${locator}.fill(${quote(step.value)});`;
      case 'screenshot': return `await ${locator}.waitFor({ state: "visible" });`;
      case 'assertText': return `await expect(${locator}).toHaveText(${quote(step.value)});`;
    }
  }

  function playwright({ config, steps }) {
    const checksText = steps.some(step => step.type === 'assertText');
    const openPage = config.url === demoUrl ? `await page.setContent(${quote(demoPage)});`
      : `await page.goto(${quote(config.url)}, { waitUntil: "domcontentloaded", timeout: 30000 });`;
    const lines = steps.map((step, index) => `    await runStep(${index + 1}, "${actions[step.type].label}", async () => {
      ${playwrightStep(step)}
    });`);
    return `// ROSSI TOOLS · node playwright_scenario.js
const { ${config.browser} } = require("playwright");
${checksText ? 'const { expect } = require("playwright/test");\n' : ''}
async function main() {
  const browser = await ${config.browser}.launch({
    headless: process.env.HEADLESS === "1",${config.browser === 'chromium' ? '\n    executablePath: process.env.CHROME_BIN,' : ''}
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.setDefaultTimeout(5000);
    async function runStep(number, label, action) {
      console.log(number, label);
      try {
        await action();
        await page.screenshot({ path: "P_#" + number + ".png", fullPage: true });
      } catch (error) {
        await page.screenshot({ path: "F_#" + number + ".png", fullPage: true })
          .catch(() => console.error("실패 화면을 저장하지 못했습니다."));
        throw error;
      }
    }

    ${openPage}
${lines.join('\n')}
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
`;
  }

  // Adapted from the iwinv Appium generator.
  function xpathLiteral(value) {
    if (!value.includes("'")) return `'${value}'`;
    if (!value.includes('"')) return `"${value}"`;
    const parts = value.split("'").map(part => `'${part}'`);
    return `concat(${parts.join(`, "'", `)})`;
  }

  function locator(config, step) {
    const types = { css: 'CSS_SELECTOR', xpath: 'XPATH', id: 'ID', accessibility: 'ACCESSIBILITY_ID' };
    if (step.selectorType === 'text') {
      const literal = xpathLiteral(step.selector);
      const expression = config.target === 'web'
        ? `//*[normalize-space(.)=${literal} and not(.//*[normalize-space(.)=${literal}])]`
        : `//*[@text=${literal}]`;
      return `(AppiumBy.XPATH, ${quote(expression)})`;
    }
    return `(AppiumBy.${types[step.selectorType]}, ${quote(step.selector)})`;
  }

  function scrollHelpers(android, web) {
    const visibility = web ? 'visible_in_viewport(locator)' : 'EC.visibility_of_element_located(locator)';
    const scroll = web ? 'driver.execute_script("window.scrollBy(0, Math.floor(window.innerHeight * 0.7));")' : android ? `size = driver.get_window_size()
        driver.execute_script("mobile: scrollGesture", {
            "left": int(size["width"] * 0.1), "top": int(size["height"] * 0.2),
            "width": int(size["width"] * 0.8), "height": int(size["height"] * 0.6),
            "direction": "down", "percent": 0.8,
        })` : 'driver.execute_script("mobile: swipe", {"direction": "up"})';
    return `MAX_SCROLLS = 10


${web ? `def visible_in_viewport(locator):
    def check(driver):
        element = EC.visibility_of_element_located(locator)(driver)
        if element and driver.execute_script(
            "const r = arguments[0].getBoundingClientRect(); "
            "return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;",
            element,
        ):
            return element
        return False
    return check


` : ''}def scroll_until_visible(driver, locator):
    for attempt in range(MAX_SCROLLS + 1):
        try:
            return WebDriverWait(driver, WAIT_SECONDS).until(${visibility})
        except TimeoutException:
            if attempt == MAX_SCROLLS:
                raise TimeoutException(f"요소를 찾지 못했습니다 (최대 {MAX_SCROLLS}회 스크롤): {locator!r}") from None
        ${scroll}
`;
  }

  function appium({ config, steps }) {
    const android = config.platform === 'android';
    const web = config.target === 'web';
    const options = android ? 'UiAutomator2Options' : 'XCUITestOptions';
    const caps = {
      platformName: android ? 'Android' : 'iOS',
      'appium:automationName': android ? 'UiAutomator2' : 'XCUITest',
      'appium:deviceName': config.deviceName,
    };
    for (const key of ['udid', 'platformVersion', 'appPackage', 'appActivity', 'bundleId']) {
      if (config[key]) caps[`appium:${key}`] = config[key];
    }
    if (web) caps.browserName = android ? 'Chrome' : 'Safari';
    const lines = steps.map((step, i) => {
      const loc = actions[step.type].locator ? locator(config, step) : '';
      switch (step.type) {
        case 'tapOn': return `        wait.until(EC.element_to_be_clickable(${loc})).click()`;
        case 'inputText': return `        element = wait.until(EC.element_to_be_clickable(${loc}))\n        element.click()\n        element.send_keys(${quote(step.value)})`;
        case 'scrollUntilVisible': return `        scroll_until_visible(driver, ${loc})`;
        case 'visible': return `        wait.until(EC.visibility_of_element_located(${loc}))`;
        case 'back': return '        driver.back()';
        case 'takeScreenshot': return `        if not driver.save_screenshot("screenshot_${i + 1}.png"):\n            raise RuntimeError("스크린샷 저장 실패: screenshot_${i + 1}.png")`;
      }
    });
    const scrolling = steps.some(step => step.type === 'scrollUntilVisible');
    return `# -*- coding: utf-8 -*-
# ROSSI TOOLS · python appium_scenario.py
from appium import webdriver
from appium.options.${android ? 'android' : 'ios'} import ${options}
from appium.webdriver.common.appiumby import AppiumBy
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
${scrolling ? 'from selenium.common.exceptions import TimeoutException\n' : ''}
WAIT_SECONDS = 10
${scrolling ? scrollHelpers(android, web) : ''}

def main():
    options = ${options}().load_capabilities({
${Object.entries(caps).map(([key, value]) => `        ${quote(key)}: ${quote(value)},`).join('\n')}
    })
    driver = None
    try:
        driver = webdriver.Remote(${quote(config.serverUrl)}, options=options)
        wait = WebDriverWait(driver, WAIT_SECONDS)
${web ? `        driver.get(${quote(config.url === demoUrl ? 'data:text/html;charset=utf-8,' + encodeURIComponent(demoPage) : config.url)})\n` : ''}${lines.join('\n')}
    finally:
        if driver is not None:
            driver.quit()


if __name__ == "__main__":
    main()
`;
  }

  function generate(project) {
    const clean = validate(project);
    return clean.config.tool === 'playwright' ? playwright(clean) : appium(clean);
  }

  return { actions, defaults, actionTypes, selectorTypes, validateConfig, validateStep, validate, generate,
    demoUrl, demoPage, demoSuccess, demoForm: orderForm(false) };
})();

if (typeof module !== 'undefined') module.exports = RossiScenario;
