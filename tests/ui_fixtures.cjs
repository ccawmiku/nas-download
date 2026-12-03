const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dist = process.env.UI_CONSOLE_DIST || path.join(root, 'frontend/dist');
const platforms = {telegram: 'Telegram', xhs: '小红书', x: 'X', pixiv: 'Pixiv', douyin: '抖音'};
const now = Math.floor(Date.now() / 1000);
const task = {id: 'task-demo', platform: 'pixiv', kind: 'sync', state: 'running', created: now, updated: now, progress: {}, result: {}};
const failed = {...task, id: 'failed-1', source_id: '123456', platform: 'x', kind: 'links', state: 'failed', error: '模拟下载失败',
  metadata: {error: '媒体文件暂不可读', attempts: 3, url: 'https://example.test/' + 'long-segment-'.repeat(35)}};
const assets = [{...task, id: 'a'.repeat(24), state: 'failed', reason: '模拟转码失败', source: '/test/movie.mp4', target: '/archive/movie.mp4'}, {
  ...task, id: 'b'.repeat(24), platform: 'douyin', state: 'processing', source: '/test/clip.webm', target: '/archive/clip.mp4', source_bytes: 70000000,
}];
const records = Array.from({length: 30}, (_, index) => ({
  ...task, id: 'record-' + index, platform: index % 2 ? 'xhs' : 'pixiv', state: 'complete', source_id: 'media-' + index,
  metadata: {title: ['海岸线', '城市天际线', '远山暮色', '林间小径'][index % 4] + ' · ' + index, media_type: 'image'},
  files: index === 0 ? ['/test/photo.jpg', '/test/clip.webm'] : index === 5 ? ['/test/clip.webm'] : ['/test/photo.jpg'],
}));
const push = {id: 'push-demo', platform: 'xhs', status: 'auth_error', source_mode: 'bg', created: now, account: 'fixture', message: '模拟 401 授权错误'};
const overview = {
  version: 'v4.0.14', counts: {tasks: {queued: 4, running: 2}, assets: {processing: 3, complete: 412}, errors: 1},
  workers: [{roles: ['pixiv', 'douyin', 'x', 'xhs'], updated: now, details: {}}],
  platforms: Object.entries(platforms).map(([key, name]) => ({key, name, configured: key !== 'telegram', workspace: key !== 'x',
    latest: key === 'pixiv' ? task : null, last_success: now, next_run: now + 5400, max_minutes: 30})),
  recent: [task, {...task, id: 'task-2', platform: 'douyin'}, {...task, id: 'task-tg', platform: 'telegram', kind: 'links', state: 'queued'}, failed],
  updates: {checked_at: now, items: [{key: 'xhs', installed: '1.0', status: 'current'}, {key: 'gallery-dl', installed: '1.32', candidate: '1.33', status: 'review'}]},
  browser_push: {x: {today_pushes: 3, today_success_count: 3, today_accepted: 12, last_push: {...push, platform: 'x', status: 'queued', accepted: 12, message: '模拟增量采集成功'}}, xhs: {today_error_count: 1, today_pushes: 1, last_push: push}},
};
const list = (items = [], total = items.length) => ({items, total, page: 1, limit: 30});
const media = [
  ['#d0e4e1', '#547b76', '#31574e'], ['#e8d2be', '#a47a65', '#7a534d'],
  ['#d6deed', '#7f91ae', '#515f86'], ['#dce4cb', '#79966b', '#4d704f'],
];
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png'};

async function mountConsole(page) {
  const state = {authenticated: true, enabled: true, scenario: 'normal', requests: [], saved: {}, settings: {}};
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== 'http://nas-console.test') return route.abort();
    const endpoint = url.pathname;
    if (!endpoint.startsWith('/api/')) {
      const file = endpoint === '/' ? 'index.html' : endpoint.slice(1);
      try {
        return route.fulfill({contentType: mime[path.extname(file)], body: await fs.readFile(path.join(dist, file))});
      } catch (error) {
        if (error.code === 'ENOENT') return route.fulfill({status: 404});
        throw error;
      }
    }
    const method = req.method();
    const payload = req.postDataJSON();
    state.requests.push({endpoint, method, payload, search: url.search});
    let response;
    if (endpoint === '/api/auth/status') response = {authenticated: state.authenticated, enabled: state.enabled, bootstrap_required: state.scenario === 'bootstrap'};
    else if (endpoint === '/api/auth/login') { state.authenticated = true; response = {ok: true}; }
    else if (endpoint === '/api/auth/logout') { state.authenticated = false; response = {ok: true}; }
    else if (endpoint === '/api/overview') response = overview;
    else if (endpoint === '/api/workspace') response = {available: state.scenario !== 'offline', saved_bytes_total: 12345678900};
    else if (endpoint === '/api/settings') {
      if (method === 'PATCH') Object.assign(state.saved, payload);
      response = {auth_enabled: true, auth_required: true, password_set: true, log_preview_lines: 30, workspace: Object.fromEntries(Object.keys(platforms).map(k => [k, true])), schedule: {}, max_minutes: {}, ...state.saved};
    } else if (endpoint.startsWith('/api/platforms/') && endpoint.endsWith('/settings')) {
      const key = endpoint.split('/')[3];
      if (method === 'PATCH') state.settings[key] = payload.fields;
      response = {fields: state.settings[key] ?? {}, configured: false};
    } else if (endpoint === '/api/notifications') response = {enabled: payload?.enabled ?? false, configured: false};
    else if (endpoint === '/api/browser-push/token' || endpoint === '/api/browser-push/token/rotate') response = {token: 'fixture-only', header: 'X-NAS-Submit-Token'};
    else if (endpoint === '/api/browser-push/status') response = {summary: overview.browser_push, history: list([push]), x_baseline_count: 15};
    else if (endpoint === '/api/tasks' && method === 'GET') {
      if (state.scenario === 'failed') return route.fulfill({status: 503, json: {detail: '模拟下载服务异常'}});
      if (state.scenario === 'loading') await new Promise(resolve => setTimeout(resolve, 900));
      response = state.scenario === 'empty' ? list() : list(overview.recent, 36);
    } else if (endpoint === '/api/tasks' && state.scenario === 'add-failed') {
      return route.fulfill({status:422,json:{detail:'模拟链接提交失败'}});
    } else if (endpoint === '/api/assets') response = list(assets);
    else if (endpoint === '/api/records') response = list(records, 1003);
    else if (endpoint.includes('/thumb') || endpoint.endsWith('/file')) {
      const i = Number(endpoint.match(/media-(\d+)/)?.[1] || 0);
      if (endpoint.endsWith('/file') && (i === 5 || url.searchParams.get('index') === '1')) {
        return route.fulfill({contentType:'video/webm', body:await fs.readFile(path.join(root, 'tests/fixtures/ui-video.webm'))});
      }
      const [sky, hills, ground] = media[i % media.length];
      return route.fulfill({contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="${i % 3 ? 280 : 360}" viewBox="0 0 480 280" preserveAspectRatio="xMidYMid slice"><rect width="480" height="280" fill="${sky}"/><circle cx="350" cy="95" r="28" fill="#fff7dd"/><path d="M0 225L112 70L222 196L316 111L480 205V280H0Z" fill="${hills}"/><path d="M0 243L101 181L248 238L385 177L480 211V280H0Z" fill="${ground}"/></svg>`});
    } else if (endpoint === '/api/errors' && method === 'GET') response = list([failed]);
    else if (endpoint.startsWith('/api/detail/')) response = endpoint.includes('/assets/') ? assets[0] : task;
    else if (endpoint === '/api/telegram/api/state') response = {bot: {running: false, connection_status: 'credential_error', last_error: '模拟 Telegram 凭证异常', controls: {paused: false, limit_enabled: false, limit_mb: 2}}};
    else if (endpoint === '/api/telegram/api/downloads/history') response = list([{id: 'tg-1', status: 'failed', file_name: '测试附件.mp4', updated_at: now}]);
    else if (endpoint === '/api/logs') response = list([{id: 1, level: 'error', platform: 'system', created: now, message: '模拟服务暂时离线'}]);
    else if (endpoint.startsWith('/api/logs/export/')) return route.fulfill({contentType:'text/plain', headers: {'Content-Disposition':'attachment; filename=fixture.log'}, body:'fixture'});
    else if (method !== 'GET') response = {ok: true, id: 'test-result'};
    else return route.fulfill({status: 404, json: {detail: 'No fixture for ' + endpoint}});
    await route.fulfill({json: response});
  });
  return state;
}

async function mountWorkbench(page, {script, url}) {
  await page.route('**/*', route => {
    if (route.request().url() !== url) return route.abort();
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<style>body{margin:0;background:#edf0f0;color:#172e2b;font:17px system-ui}main{max-width:650px;margin:50px auto;padding:32px;background:white}button,input{all:unset;color:magenta!important}div{font-family:monospace}section{border:20px solid red}</style><main><h1>本地模拟宿主页面</h1><p>验证工作台的显示、快捷操作与宿主样式隔离。</p><span class="reds-tab-item">笔记</span> · <span class="reds-tab-item">收藏</span> · <span class="reds-tab-item">点赞</span></main>',
    });
  });
  await page.addInitScript(script => {
    const stored = {};
    new Function('GM_getValue','GM_setValue','GM_xmlhttpRequest','GM_registerMenuCommand','unsafeWindow', script)(
      (key, fallback) => structuredClone(stored[key] ?? fallback),
      (key, value) => { stored[key] = structuredClone(value); },
      options => options.onload({status: 200, responseText: JSON.stringify({ok: true, items: [], summary: {}})}),
      () => {}, window,
    );
  }, script);
  await page.goto(url);
}
module.exports = {mountConsole, mountWorkbench, platforms, root};
