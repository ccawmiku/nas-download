const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
const {mountConsole, mountWorkbench, root} = require('./ui_fixtures.cjs');

const baseline = process.env.UI_STAGE === 'before';
const stage = baseline ? 'before' : 'after';
const out = process.env.UI_SCREENSHOTS || path.join(root, 'docs/design/screenshots', stage);
const capture = async (page, name) => page.screenshot({path: path.join(out, name + '.png'), animations: 'disabled'});
const viewports = [[1920,1080],[1440,900],[1280,720],[1024,768],[768,1024],[390,844],[360,800]];
const userscripts = process.env.UI_USERSCRIPTS || path.join(root, 'tools/userscripts');
const axePath = process.env.UI_AXE ? require.resolve('axe-core') : null;
const routes = ['home','push','downloads','downloads:telegram','workspace','records','errors','settings','settings:general','logs'];

async function scanAccessibility(page, label) {
  if (!axePath) return;
  await page.addScriptTag({path: axePath});
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run({runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
    return result.violations.map(({id, nodes}) => ({id, elements: nodes.map(node => ({target: node.target, detail: node.failureSummary}))}));
  });
  assert.deepEqual(violations, [], label + ' failed axe checks');
}

async function consoleChecks(browser) {
  const page = await browser.newPage({viewport: {width:1440,height:900}, colorScheme:'light'});
  page.setDefaultTimeout(7000);
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  const state = await mountConsole(page);
  const visit = async route => {
    await page.goto('http://nas-console.test/#' + route);
    await page.locator('main h1').waitFor();
    await page.waitForTimeout(180);
  };
  for (const route of baseline ? routes : [...routes, 'updates']) {
    await visit(route);
    await capture(page, route.replace(':', '-'));
    if (!baseline && ['home','records','settings','errors'].includes(route)) await scanAccessibility(page, route);
    if (!baseline && route === 'settings') {
      const directions = await page.getByRole('navigation', {name:'平台列表'}).evaluate(el => getComputedStyle(el).flexDirection);
      assert.equal(directions, 'row');
    }
  }
  await visit('home');
  for (const [width,height] of viewports) {
    await page.setViewportSize({width,height});
    if (!baseline) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Home overflow at ' + width);
    }
    await capture(page, 'home-' + width);
  }
  const nav = page.getByRole('button', {name:'打开导航'});
  await nav.click();
  await capture(page, 'mobile-navigation');
  if (baseline) await page.locator('.nav-overlay').click({position:{x:350,y:15}});
  else {
    await page.getByRole('dialog', {name:'导航'}).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await nav.evaluate(el => el === document.activeElement), true);
  }
  const add = page.locator('.top-add');
  await add.click();
  await page.getByRole('dialog', {name:'添加链接下载'}).waitFor();
  await capture(page, 'add-links');
  await page.keyboard.press('Escape');
  assert.equal(await add.evaluate(el => el === document.activeElement), true);
  if (!baseline) await regression(page, state, visit);
  assert.deepEqual(failures, []);
  await page.close();
}

async function regression(page, state, visit) {
  await page.emulateMedia({colorScheme:'dark', reducedMotion:'reduce'});
  await capture(page, 'home-dark-mobile');
  for (const [width, height] of viewports) {
    await page.setViewportSize({width, height});
    for (const route of [...routes.slice(1), 'updates']) {
      await visit(route);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(overflow, false, route + ' overflow at ' + width);
    }
  }
  await page.setViewportSize({width:1440,height:900});
  await visit('home');
  const themes = page.getByRole('button', {name:'外观主题'});
  await themes.click();
  await page.getByRole('button', {name:'浅色', exact:true}).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.reload();
  await page.locator('main h1').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await themes.click();
  await page.getByRole('button', {name:'跟随系统', exact:true}).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'system');
  await scanAccessibility(page, 'overview dark');
  const add = page.getByRole('button', {name:'添加链接', exact:true}).first();
  await add.click();
  const submit = page.getByRole('dialog', {name:'添加链接下载'});
  await submit.getByLabel('平台', {exact:true}).selectOption('pixiv');
  const urls = ['https://www.pixiv.net/artworks/123456'];
  await submit.getByLabel('作品或消息链接').fill(urls[0]);
  state.scenario = 'add-failed';
  await submit.getByRole('button', {name:'加入下载队列'}).click();
  await submit.getByRole('alert').getByText('模拟链接提交失败').waitFor();
  await capture(page, 'add-links-failed');
  state.scenario = 'normal';
  await submit.getByRole('button', {name:'加入下载队列'}).click();
  await submit.waitFor({state:'hidden'});
  assert.deepEqual(state.requests.find(r => r.method === 'POST' && r.endpoint === '/api/tasks').payload, {
    platform:'pixiv', kind:'links', payload:{urls},
  });

  for (const [scenario, text] of [['failed','模拟下载服务异常'], ['loading','正在读取任务'], ['empty','暂时没有记录']]) {
    state.scenario = scenario;
    await page.goto('http://nas-console.test/#downloads');
    await page.reload();
    await page.getByText(text, {exact:true}).waitFor();
    await capture(page, 'tasks-' + scenario);
  }
  state.scenario = 'offline';
  await visit('workspace');
  await page.getByText('模拟转码失败', {exact:false}).first().waitFor();
  await page.getByRole('button', {name:'删除', exact:true}).first().click();
  const remove = page.getByRole('dialog', {name:'记录详情'});
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/delete') && response.request().method() === 'POST'),
    remove.getByRole('button', {name:'确认删除'}).click(),
  ]);
  assert.ok(state.requests.some(r => r.endpoint === '/api/assets/' + 'a'.repeat(24) + '/delete'));
  await visit('downloads:telegram');
  await page.getByText('模拟 Telegram 凭证异常', {exact:true}).waitFor();
  await visit('records');
  await page.locator('.record-card').first().waitFor();
  await page.getByLabel('筛选本页媒体类型').selectOption('video');
  assert.equal(await page.locator('.record-card').count(), 2);
  await page.getByLabel('筛选本页媒体类型').selectOption('');
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/api/records?page=2')),
    page.getByRole('button', {name:'下一页'}).click(),
  ]);
  assert.ok(state.requests.some(r => r.endpoint === '/api/records' && r.search.includes('page=2')));
  await page.getByRole('button', {name:'列表', exact:true}).click();
  await page.reload();
  await page.locator('.record-list-thumb').first().waitFor();
  await page.getByRole('button', {name:'瀑布流'}).click();
  await page.locator('.record-card').first().getByRole('button').first().click();
  await page.getByRole('dialog', {name:'记录详情'}).waitFor();
  await capture(page, 'media-details');
  await page.getByLabel('预览文件').selectOption('1');
  const video = page.getByRole('dialog').locator('video');
  await page.waitForFunction(() => {
    const element = document.querySelector('dialog[open] video');
    return element?.readyState >= 1 && element.duration > 0;
  });
  await video.focus();
  await capture(page, 'video-details');
  await page.keyboard.press('Escape');
  await visit('settings:general');
  await page.getByRole('button', {name:'日志与工作区'}).click();
  await page.getByLabel('默认显示行数').fill('44');
  await page.getByRole('button', {name:'保存设置', exact:true}).first().click();
  await page.getByRole('status').getByText('操作已完成').waitFor();
  assert.equal(state.saved.log_preview_lines, 44);
  await page.getByRole('button', {name:'异常告警'}).click();
  await page.getByRole('switch', {name:/启用低频异常汇总/}).focus();
  await page.keyboard.press('Space');
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/notifications') && response.request().method() === 'PATCH'),
    page.getByRole('button', {name:'保存通知设置'}).click(),
  ]);
  assert.ok(state.requests.some(r => r.endpoint === '/api/notifications' && r.method === 'PATCH' && r.payload.enabled));
  await visit('settings');
  const platforms = page.getByRole('navigation', {name:'平台列表'});
  for (const [label, key] of [['Telegram','telegram'],['小红书','xhs'],['X','x'],['Pixiv','pixiv'],['抖音','douyin']]) {
    await platforms.getByRole('button', {name:new RegExp(label + '$')}).click();
    await page.getByRole('button', {name:'处理与调度', exact:true}).waitFor();
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH'),
      page.getByRole('button', {name:'保存设置', exact:true}).first().click(),
    ]);
    assert.ok(state.requests.some(r => r.endpoint === `/api/platforms/${key}/settings` && r.method === 'PATCH'));
  }
  await visit('push:xhs');
  await page.getByText('模拟 401 授权错误', {exact:true}).first().waitFor();
  await page.getByText('推送授权与接口', {exact:true}).click();
  await page.getByRole('button', {name:'轮换 Token'}).click();
  const rotate = page.getByRole('dialog', {name:'轮换浏览器推送 Token？'});
  await rotate.getByRole('button', {name:'取消', exact:true}).click();
  assert.ok(!state.requests.some(r => r.endpoint.endsWith('/token/rotate')));
  await page.getByRole('button', {name:'轮换 Token'}).click();
  await rotate.getByRole('button', {name:'确认轮换'}).click();
  await page.getByLabel('浏览器推送授权 Token').waitFor();
  await visit('logs');
  const exportLog = page.getByRole('link', {name:'下载全部日志'});
  const download = page.waitForEvent('download');
  await exportLog.click();
  assert.equal((await download).suggestedFilename(), 'fixture.log');
  await page.getByRole('button', {name:'退出登录'}).click();
  await page.getByLabel('登录密码').fill('mock-password');
  await capture(page, 'login');
  await page.getByRole('button', {name:'登录', exact:true}).click();
  await page.locator('main h1').waitFor();
  assert.ok(state.requests.some(r => r.endpoint === '/api/auth/logout'));
}

async function workbenchChecks(browser) {
  for (const [platform,file,id,url] of [
    ['x','x-nas-queue.user.js','nas-x-workbench','https://x.com/i/history/likes'],
    ['xhs','xhs-docker-queue.user.js','nas-xhs-workbench','https://www.xiaohongshu.com/user/profile/fixture'],
  ]) {
    const page = await browser.newPage({viewport:{width:1100,height:800}, colorScheme:'light'});
    const script = await fs.readFile(path.join(userscripts, file), 'utf8');
    await mountWorkbench(page, {script,url});
    const ui = page.locator('#' + id);
    await ui.locator('.launch').click();
    await ui.locator('.panel').waitFor();
    await capture(page, platform + '-workbench');
    await page.evaluate(() => history.pushState({}, '', '?fixture=spa'));
    await page.waitForTimeout(800);
    assert.equal(await ui.count(), 1);
    if (!baseline) {
      assert.equal(await ui.locator('.panel').evaluate(el => getComputedStyle(el).borderTopWidth), '1px');
      assert.match(await ui.locator('.panel').evaluate(el => getComputedStyle(el).fontFamily), /Inter/);
      await ui.getByRole('button', {name:'设置', exact:true}).click();
      assert.equal(await ui.locator('details').last().getAttribute('open'), '');
      await page.setViewportSize({width:390,height:710});
      await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
      await capture(page, platform + '-workbench-dark');
      await page.keyboard.press('Escape');
      await ui.locator('.panel').waitFor({state:'hidden'});
      assert.equal(await ui.locator('.launch').getAttribute('aria-expanded'), 'false');
    }
    await page.close();
  }
}

(async () => {
  await fs.mkdir(out, {recursive:true});
  const browser = await chromium.launch({
    headless:true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH} : {}),
  });
  try {
    await consoleChecks(browser);
    await workbenchChecks(browser);
    console.log('Verified console and X/XHS workbenches (' + stage + ')');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
