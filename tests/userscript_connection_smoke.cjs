const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {chromium} = require('playwright');

const oldConnection = {host: 'http://legacy.test', port: '14001', token: 'fixture-legacy-token'};
const newConnection = {
  'nas.enabled': true,
  'nas.host': 'https://nas.test',
  'nas.port': '',
  'nas.token': 'fixture-extension-token',
};
const platforms = [
  {
    name: 'x',
    queue: 'x-nas-queue.user.js',
    background: 'x-nas-bg.user.js',
    page: 'https://x.com/i/history/likes',
    workbench: '#nas-x-workbench',
    saveButton: '#save-cfg',
  },
  {
    name: 'xhs',
    queue: 'xhs-docker-queue.user.js',
    background: 'xhs-nas-bg.user.js',
    page: 'https://www.xiaohongshu.com/user/profile/fixture',
    workbench: '#nas-xhs-workbench',
    saveButton: '#settings',
  },
];

const source = name => fs.readFileSync(path.join(__dirname, '../tools/userscripts', name), 'utf8');

async function checkWorkbench(context, platform, connection, expected, legacyFields = {}) {
  const script = source(platform.queue);
  const configKey = `nas_prod_${platform.name}_config_v1`;
  const stored = {[configKey]: {maxBgScrolls: 60, ...legacyFields}, ...connection};
  const page = await context.newPage();
  try {
    await page.route('**/*', route => route.request().url() === platform.page
      ? route.fulfill({contentType: 'text/html; charset=utf-8', body: '<main>合成平台页面</main>'})
      : route.abort());
    await page.addInitScript(({script, stored, configKey, expected}) => {
      const saved = structuredClone(stored);
      const requests = [];
      window.connectionTest = {
        requests,
        rejectTest: false,
        unchangedConnection() {
          const lastConfig = saved[configKey];
          const oldConfig = stored[configKey];
          return ['host', 'port', 'path', 'token'].every(key => lastConfig[key] === oldConfig[key])
            && Object.keys(stored).filter(key => key !== configKey)
              .every(key => saved[key] === stored[key]);
        },
      };
      new Function('GM_getValue', 'GM_setValue', 'GM_xmlhttpRequest', 'GM_registerMenuCommand',
        'unsafeWindow', script)(
        (key, fallback) => structuredClone(saved[key] ?? fallback),
        (key, value) => { saved[key] = structuredClone(value); },
        options => {
          const requestUrl = new URL(options.url);
          const accepted = requestUrl.origin === expected.origin
            && options.headers['X-NAS-Submit-Token'] === expected.token;
          if (requestUrl.pathname === '/api/browser-push/report') {
            requests.push({accepted, origin: requestUrl.origin});
          }
          const rejected = window.connectionTest.rejectTest && requestUrl.pathname === '/api/browser-push/report';
          options.onload({
            status: rejected ? 422 : accepted ? 200 : 401,
            responseText: JSON.stringify(rejected
              ? {detail: `合成响应 ${expected.token}`}
              : {ok: true, items: []}),
          });
        },
        () => {},
        window,
      );
    }, {script, stored, configKey, expected});

    await page.goto(platform.page);
    const workbench = page.locator(platform.workbench);
    await workbench.locator('.launch').click();
    await workbench.locator('details summary').last().click();
    assert.equal(await workbench.locator('input[type="password"]').count(), 0);
    assert.equal(await workbench.locator('#cfg-host, #cfg-port, #cfg-path, #host, #port, #path').count(), 0);
    await workbench.locator(platform.saveButton).click();
    await workbench.locator('#status').getByText(/设置已保存/).waitFor();
    assert.ok(await page.evaluate(() => window.connectionTest.unchangedConnection()));

    await workbench.locator('#test-conn').click();
    if (expected.token) {
      await workbench.locator('#status').getByText(/测试通过|验证通过/).waitFor();
      assert.deepEqual(await page.evaluate(() => window.connectionTest.requests),
        [{accepted: true, origin: expected.origin}]);
      await page.evaluate(() => { window.connectionTest.rejectTest = true; });
      await workbench.locator('#test-conn').click();
      await workbench.locator('#status').getByText(/合成响应.*已隐藏/).waitFor();
    } else {
      await workbench.locator('#status').getByText(/请先在脚本管理器/).waitFor();
      assert.deepEqual(await page.evaluate(() => window.connectionTest.requests), []);
    }

    const containsToken = await workbench.evaluate((host, tokens) => {
      const shadow = host.shadowRoot;
      const fields = [...shadow.querySelectorAll('input, textarea, select')];
      return tokens.some(token => shadow.innerHTML.includes(token) || fields.some(field => field.value.includes(token)));
    }, [oldConnection.token, newConnection['nas.token']]);
    assert.equal(containsToken, false);
  } finally {
    await page.close();
  }
}

async function checkBackground(platform, connection, expected, legacyFields = oldConnection) {
  const readCalls = [];
  const opens = [];
  const data = {
    [`nas_prod_${platform.name}_config_v1`]: {
      ...legacyFields, bgProfileUrl: platform.page, bgModes: ['liked'],
    },
    ...connection,
  };
  const outcome = await vm.runInNewContext(source(platform.background), {
    URL,
    GM_getValue: (key, fallback) => structuredClone(data[key] ?? fallback),
    GM_setValue: (key, value) => { data[key] = structuredClone(value); },
    GM_openInTab: url => { opens.push(url); return {close() {}}; },
    GM_addValueChangeListener: () => 1,
    GM_removeValueChangeListener: () => {},
    GM_xmlhttpRequest: options => {
      readCalls.push({origin: new URL(options.url).origin, matched: options.headers['X-NAS-Submit-Token'] === expected.token});
      options.onload({status: 200, responseText: '{"found":true,"run":{"status":"ok","itemCount":1}}'});
    },
    setTimeout: (fn, delay) => delay < 10000 ? setImmediate(fn) : null,
    clearTimeout: clearImmediate,
    setInterval: (fn, delay) => delay === 2000 ? setImmediate(fn) : null,
    clearInterval: clearImmediate,
  });
  assert.equal(data[`nas_prod_${platform.name}_config_v1`].token, legacyFields.token);
  if (expected.token) {
    assert.match(outcome, /^ok:/);
    assert.equal(opens.length, 1);
    assert.deepEqual(readCalls, [{matched: true, origin: expected.origin}]);
    assert.equal(opens[0].includes(expected.token), false);
  } else {
    assert.equal(outcome, 'skipped:no_nas_token');
    assert.deepEqual(opens, []);
    assert.deepEqual(readCalls, []);
  }
}

(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? {executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH} : {}),
  });
  try {
    const context = await browser.newContext({offline: true, serviceWorkers: 'block'});
    const legacy = {origin: 'http://legacy.test:14001', token: oldConnection.token};
    const extension = {origin: 'https://nas.test', token: newConnection['nas.token']};
    const incomplete = {...newConnection, 'nas.host': ''};
    for (const platform of platforms) {
      await checkWorkbench(context, platform, {}, legacy, oldConnection);
      await checkWorkbench(context, platform, newConnection, extension);
      await checkWorkbench(context, platform, incomplete, {}, oldConnection);
      await checkBackground(platform, {}, legacy);
      await checkBackground(platform, newConnection, extension);
      await checkBackground(platform, incomplete, {});
    }
    const xhsLegacyFields = {dockerHost: oldConnection.host, dockerPort: oldConnection.port, nasSubmitToken: oldConnection.token};
    await checkWorkbench(context, platforms[1], xhsLegacyFields, legacy);
    await checkBackground(platforms[1], xhsLegacyFields, legacy, {});
    console.log('PASS: both workbenches keep credentials out of DOM and preserve legacy and extension-configured NAS requests');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
