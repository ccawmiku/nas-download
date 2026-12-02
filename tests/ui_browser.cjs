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
const routes = ['home','push','downloads','downloads:telegram','workspace','records','errors','settings','settings:general','logs'];

async function consoleChecks(browser) {
  const page = await browser.newPage({viewport: {width:1440,height:900}, colorScheme:'light'});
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
  for (const route of routes.filter(route => route !== 'home')) {
    await visit(route);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false, route + ' overflow at 360px');
  }
  await page.setViewportSize({width:1440,height:900});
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
  await visit('downloads:telegram');
  await page.getByText('模拟 Telegram 凭证异常', {exact:true}).waitFor();
  await visit('records');
  await page.locator('.record-card').first().waitFor();
  await page.getByRole('button', {name:'列表', exact:true}).click();
  await page.reload();
  await page.locator('.record-list-thumb').first().waitFor();
  await page.getByRole('button', {name:'瀑布流'}).click();
  await page.locator('.record-card').first().getByRole('button').first().click();
  await page.getByRole('dialog', {name:'记录详情'}).waitFor();
  await capture(page, 'media-details');
  await page.keyboard.press('Escape');
  await visit('settings:general');
  await page.getByRole('button', {name:'日志与工作区'}).click();
  await page.getByLabel('默认显示行数').fill('44');
  await page.getByRole('button', {name:'保存设置', exact:true}).first().click();
  await page.getByRole('status').getByText('操作已完成').waitFor();
  assert.equal(state.saved.log_preview_lines, 44);
  await visit('push:xhs');
  await page.getByText('模拟 401 授权错误', {exact:true}).first().waitFor();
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
    const script = await fs.readFile(path.join(root, 'tools/userscripts', file), 'utf8');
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
