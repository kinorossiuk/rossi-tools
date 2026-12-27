"""Execute actual generated Python against deterministic Appium/Selenium doubles."""
import json
import sys
import types

payload = json.load(sys.stdin)
code, config, steps = (payload[key] for key in ('code', 'config', 'steps'))
compiled = compile(code, 'appium_scenario.py', 'exec')


def module(name, **attrs):
    obj = types.ModuleType(name)
    obj.__dict__.update(attrs)
    sys.modules[name] = obj
    return obj


class TimeoutException(Exception):
    pass


class Options:
    def load_capabilities(self, caps):
        self.caps = caps
        return self


class Element:
    def click(self):
        events.append('click')
        if mode == 'click_failure':
            raise RuntimeError('click failed')

    def send_keys(self, value):
        assert value == steps[1]['value']
        events.append('input')


class Driver:
    def get(self, url):
        assert url == config['url']
        events.append('get')

    def back(self):
        events.append('back')

    def save_screenshot(self, path):
        assert path.endswith('.png')
        events.append('screenshot')
        return mode != 'screenshot_failure'

    def quit(self):
        events.append('quit')

    def get_window_size(self):
        return {'width': 1080, 'height': 1920}

    def execute_script(self, script, *args):
        if config['target'] == 'web':
            assert 'window.scrollBy' in script and not args
        elif config['platform'] == 'android':
            assert script == 'mobile: scrollGesture'
            assert args[0]['direction'] == 'down'
            assert args[0]['width'] > 0
        else:
            assert script == 'mobile: swipe' and args == ({'direction': 'up'},)
        events.append('scroll')


def remote(url, options):
    assert url == config['serverUrl']
    caps = options.caps
    for key in ['deviceName', 'udid', 'platformVersion']:
        assert caps['appium:' + key] == config[key]
    assert caps['platformName'] == ('Android' if config['platform'] == 'android' else 'iOS')
    assert caps['appium:automationName'] == ('UiAutomator2' if config['platform'] == 'android' else 'XCUITest')
    if config['target'] == 'web':
        assert caps['browserName'] == ('Chrome' if config['platform'] == 'android' else 'Safari')
        assert 'appium:appPackage' not in caps and 'appium:bundleId' not in caps
    else:
        assert 'browserName' not in caps
        for key in (['appPackage', 'appActivity'] if config['platform'] == 'android' else ['bundleId']):
            assert caps['appium:' + key] == config[key]
    events.append('session')
    if mode == 'session_failure':
        raise RuntimeError('session failed')
    return Driver()


class Wait:
    def __init__(self, driver, timeout):
        assert timeout == 10

    def until(self, condition):
        kind, locator = ('visible', ('XPATH', 'viewport')) if callable(condition) else condition
        assert len(locator) == 2 and locator[1]
        if kind == 'visible' and (mode == 'scroll_failure' or events.count('scroll') < 2):
            raise TimeoutException('not visible')
        if kind == 'visible' and 'scroll' in events and events[-1] != 'scroll':
            events.append('visible')
        return Element()


module('appium', webdriver=types.SimpleNamespace(Remote=remote))
module('appium.options')
module('appium.options.android', UiAutomator2Options=Options)
module('appium.options.ios', XCUITestOptions=Options)
module('appium.webdriver')
module('appium.webdriver.common')
module('appium.webdriver.common.appiumby', AppiumBy=types.SimpleNamespace(**{key: key for key in ['CSS_SELECTOR', 'XPATH', 'ID', 'ACCESSIBILITY_ID']}))
module('selenium')
module('selenium.webdriver')
module('selenium.webdriver.support')
module('selenium.webdriver.support.ui', WebDriverWait=Wait)
module('selenium.webdriver.support.expected_conditions', element_to_be_clickable=lambda loc: ('clickable', loc), visibility_of_element_located=lambda loc: ('visible', loc))
module('selenium.common')
module('selenium.common.exceptions', TimeoutException=TimeoutException)
namespace = {'__name__': 'generated_test'}
exec(compiled, namespace)
for mode in ['success', 'click_failure', 'scroll_failure', 'screenshot_failure', 'session_failure']:
    events = []
    try:
        namespace['main']()
        assert mode == 'success'
    except (RuntimeError, TimeoutException) as exc:
        assert mode != 'success', exc
        if mode == 'scroll_failure':
            assert events.count('scroll') == 10
            assert '최대 10회' in str(exc)
    if mode == 'session_failure':
        assert events == ['session']
    else:
        assert events[-1] == 'quit' and events.count('quit') == 1
    if mode == 'success':
        expected = ['session'] + (['get'] if config['target'] == 'web' else [])
        for step in steps:
            expected += {'tapOn': ['click'], 'inputText': ['click', 'input'], 'scrollUntilVisible': ['scroll', 'scroll'], 'takeScreenshot': ['screenshot'], 'back': ['back'], 'visible': ['visible']}[step['type']]
        assert events == expected + ['quit'], events
print('syntax, capabilities, action order, bounded scrolling, four failure lifecycles passed')

if config['target'] == 'web':
    ec = sys.modules['selenium.webdriver.support.expected_conditions']
    ec.visibility_of_element_located = lambda locator: lambda driver: Element()
    class ViewportDriver:
        def __init__(self, visible):
            self.visible = visible
        def execute_script(self, script, element):
            assert 'getBoundingClientRect' in script
            return self.visible
    predicate = namespace['visible_in_viewport'](('XPATH', '//div'))
    assert predicate(ViewportDriver(False)) is False
    assert isinstance(predicate(ViewportDriver(True)), Element)
