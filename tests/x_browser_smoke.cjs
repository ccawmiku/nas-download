const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const likes = 'https://x.com/i/history/likes';
const graphql = 'https://x.com/i/api/graphql/fixture/Likes?variables=%7B%7D';
const script = fs.readFileSync(path.join(__dirname, '../tools/userscripts/x-nas-queue.user.js'), 'utf8');

function fixtureLikes() {
  const entries = ['1001', '1002'].map((rest_id, index) => ({
    entryId: 'tweet-' + rest_id,
    sortIndex: String(9000 - index),
    content: {
      entryType: 'TimelineTimelineItem',
      itemContent: {
        tweet_results: {
          result: {
            __typename: 'Tweet',
            rest_id,
            legacy: {
              id_str: rest_id,
              full_text: 'Fixture ' + rest_id,
              extended_entities: {media: [{
                media_key: '3_' + rest_id,
                type: 'photo',
                media_url_https: 'https://pbs.twimg.com/media/fixture' + rest_id + '?format=jpg&name=large',
              }]},
            },
          },
        },
      },
    },
  }));
  const timeline = {instructions: [{type:'TimelineAddEntries', entries}]};
  return {data:{user:{result:{timeline_v2:{timeline}}}}};
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH} : {}),
  });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === likes) return route.fulfill({contentType:'text/html', body:'<main>Fixture X Likes</main>'});
      if (url === graphql) return route.fulfill({json:fixtureLikes()});
      return route.abort();
    });
    await page.addInitScript(script => {
      const storage = {'nas.enabled':true, 'nas.host':'https://nas.test', 'nas.token':'fixture-not-a-secret'};
      window.nasRequests = [];
      new Function('GM_getValue','GM_setValue','GM_xmlhttpRequest','GM_registerMenuCommand','unsafeWindow', script)(
        (key, fallback) => structuredClone(storage[key] ?? fallback),
        (key, value) => { storage[key] = structuredClone(value); },
        options => {
          const url = new URL(options.url);
          const payload = JSON.parse(options.data || '{}');
          let body = {ok:true, items:[]};
          window.nasRequests.push({origin:url.origin, endpoint:url.pathname, payload});
          if (url.pathname === '/api/x/reconcile') body = {states:{1001:'archived',1002:'missing'}};
          else if (url.pathname === '/api/x/direct') body = {ok:true, accepted:payload.items.length, task_id:'fixture-task'};
          else if (url.pathname === '/api/x/baseline') body = {ok:true, added:payload.ids.length, baseline_total:payload.ids.length};
          options.onload({status:200, responseText:JSON.stringify(body)});
        },
        () => {}, window,
      );
    }, script);
    await page.goto(likes);
    const workbench = page.locator('#nas-x-workbench');
    await workbench.locator('.launch').click();
    await page.evaluate(async url => { await fetch(url); }, graphql);
    await workbench.locator('#list-summary').getByText(/推文 2/).waitFor();
    await workbench.locator('#push-likes').click();
    await workbench.locator('#status').getByText(/发送成功/).waitFor();
    await workbench.locator('#push-baseline-loaded').click();
    await workbench.locator('#status').getByText(/基线导入完成/).waitFor();
    const requests = await page.evaluate(() => window.nasRequests);
    assert.ok(requests.every(r => r.origin === 'https://nas.test'));
    assert.deepEqual(requests.find(r => r.endpoint === '/api/x/reconcile').payload.ids, ['1001','1002']);
    const [{tweet_id, media}] = requests.find(r => r.endpoint === '/api/x/direct').payload.items;
    assert.equal(tweet_id, '1002');
    assert.match(media[0].url, /name=orig$/);
    assert.deepEqual(requests.find(r => r.endpoint === '/api/x/baseline').payload.ids, ['1001','1002']);
    console.log('PASS: X Likes browser capture reconciles IDs, pushes only missing media, and imports baseline');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
