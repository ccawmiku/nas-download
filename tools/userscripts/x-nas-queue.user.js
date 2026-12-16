// ==UserScript==
// @name         X · NAS 下载工作台
// @namespace    https://yaemiko.lol/nas-download
// @version      1.3.5
// @description  拦截 X GraphQL 响应直接提取无水印原图与最高码率 MP4 直链，按推文/引用双重归档（方案 A），支持服务端 tweet_id 状态对账、连续已归档早停、流式推送、失败列表同步/自动重推与每日后台回执
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @storageName  nas_prod_x_v1
// @grant        unsafeWindow
// @grant        GM.getValue
// @grant        GM.setValues
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        GM_closeInTab
// @grant        GM.closeInTab
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        window.close
// @connect      *
// @noframes
// ==/UserScript==

/* ==UserConfig==
nas:
  enabled:
    title: 使用此处的 NAS 连接
    description: 关闭时沿用扩展中原有的连接和令牌。启用时请在此填写主机和令牌。
    type: checkbox
    default: false
  host:
    title: NAS 主机
    type: text
    default: ""
  port:
    title: NAS 端口
    description: 直连默认部署请填 14001。使用 HTTPS 默认端口或主机地址已含端口时可留空。
    type: text
    default: ""
  path:
    title: 接收路径
    type: text
    default: "/api/x/direct"
  token:
    title: 浏览器推送令牌
    type: text
    password: true
    default: ""
==/UserConfig== */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    CONFIG: 'nas_prod_x_config_v1',
    ANCHORS_PREFIX: 'nas:prod:x:anchors:',
    CUTOFF_PREFIX: 'nas:prod:x:cutoff:',
    LAST_ACCOUNT: 'nas_prod_x_last_account_v1',
    DAILY_STATE: 'nas_prod_x_daily_state',
    BG_RESULT: 'nas_prod_x_bg_result',
    ERROR_CACHE: 'nas_prod_x_error_cache',
    DEBUG_LOG: 'nas_prod_x_debug_log',
  };
  const NAS_SETUP_HINT = '请先在脚本管理器的扩展面板配置 NAS 连接与推送令牌。';

  const MAX_ANCHORS = 5;
  const CHUNK_SIZE = 200;
  const MAX_DEBUG_LOGS = 120;

  const isLikesGraphqlUrl = (url) =>
    /\/(?:i\/api\/)?graphql\/[^/]+\/Likes(?:[/?#]|$)/.test(String(url || ''));

  const isTweetDetailGraphqlUrl = (url) =>
    /\/(?:i\/api\/)?graphql\/[^/]+\/Tweet(?:ResultByRestId|Detail)(?:[/?#]|$)/.test(
      String(url || '')
    );

  const isLikesPagePath = (pathname) =>
    /^\/(?:i\/history\/likes|[^/]+\/likes)\/?$/.test(String(pathname || ''));

  const cleanAccountHandle = (value) => {
    const normalized = String(value || '').replace(/^@/, '').trim();
    if (!normalized || normalized === 'i_history_likes' || normalized === 'default') return '';
    return normalized;
  };

  const resolveLikesAccount = (pathname, fallbackHandle = '', cachedHandle = '') => {
    const p = String(pathname || '');
    const resolved = cleanAccountHandle(fallbackHandle) || cleanAccountHandle(cachedHandle);
    if (/^\/i\/history\/likes\/?$/.test(p)) {
      return resolved || 'i_history_likes';
    }
    const m = p.match(/^\/([^/]+)\/likes\/?$/);
    if (m && m[1] !== 'i') return m[1];
    return resolved || 'default';
  };

  const extractInitialStateHandle = (state) => {
    try {
      const uid = state?.session?.user_id;
      const userObj = uid ? state?.entities?.users?.entities?.[uid] : null;
      return cleanAccountHandle(userObj?.screen_name || '');
    } catch {
      return '';
    }
  };

  const parseBgHash = (rawHash) => {
    const src =
      rawHash !== undefined
        ? rawHash
        : typeof location !== 'undefined'
          ? location.hash
          : '';
    const h = String(src || '').replace(/^#/, '');
    if (!h) return null;
    const params = new URLSearchParams(h);
    const runId = params.get('nas_bg_run');
    if (!runId) return null;
    return {
      runId,
      ignoreLock: params.get('nas_bg_ignore_lock') === '1',
    };
  };

  const tweetIdFromUrl = (raw) =>
    String(raw || '').match(/\/status\/(\d{1,30})/)?.[1] ||
    String(raw || '').match(/^(\d{5,30})$/)?.[1] ||
    '';

  const unwrapTweetResult = (node) => {
    let cur = node;
    for (let i = 0; i < 4 && cur; i += 1) {
      if (cur.__typename === 'TweetWithVisibilityResults' && cur.tweet) {
        cur = cur.tweet;
        continue;
      }
      if (cur.result) {
        cur = cur.result;
        continue;
      }
      break;
    }
    if (!cur || cur.__typename === 'TweetTombstone' || cur.__typename === 'TweetUnavailable') {
      return null;
    }
    return cur;
  };

  const toOrigImageUrl = (mediaUrlHttps) => {
    const raw = String(mediaUrlHttps || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw);
      const extMatch = u.pathname.match(/\.([a-zA-Z0-9]+)$/);
      const format = (u.searchParams.get('format') || extMatch?.[1] || 'jpg').toLowerCase();
      if (extMatch) {
        u.pathname = u.pathname.slice(0, -extMatch[0].length);
      }
      u.searchParams.set('format', format === 'jpeg' ? 'jpg' : format);
      u.searchParams.set('name', 'orig');
      return u.toString();
    } catch {
      return raw;
    }
  };

  const extractMediaList = (tweetNode) => {
    if (!tweetNode) return [];
    const legacy = tweetNode.legacy || {};
    const rawMedia = legacy.extended_entities?.media || legacy.entities?.media || [];
    if (!Array.isArray(rawMedia)) return [];
    return rawMedia.map((m) => {
      const type = String(m?.type || 'unknown');
      const coverUrl = String(m?.media_url_https || m?.media_url || '');
      const mediaKey = String(m?.media_key || m?.id_str || '');
      if (type === 'photo') {
        const directUrl = toOrigImageUrl(coverUrl);
        return {
          mediaKey,
          type,
          coverUrl,
          directUrl,
          hasMp4Variant: false,
          missingVideoVariant: false,
          coverOnly: !directUrl && Boolean(coverUrl),
        };
      }
      if (type === 'video' || type === 'animated_gif') {
        const variants = Array.isArray(m?.video_info?.variants) ? m.video_info.variants : [];
        const mp4Variants = variants
          .filter((v) => v && v.content_type === 'video/mp4' && v.url)
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
        const bestMp4 = mp4Variants[0]?.url ? String(mp4Variants[0].url) : '';
        return {
          mediaKey,
          type,
          coverUrl,
          directUrl: bestMp4,
          hasMp4Variant: Boolean(bestMp4),
          missingVideoVariant: !bestMp4,
          coverOnly: !bestMp4 && Boolean(coverUrl),
        };
      }
      return {
        mediaKey,
        type,
        coverUrl,
        directUrl: '',
        hasMp4Variant: false,
        missingVideoVariant: false,
        coverOnly: Boolean(coverUrl),
      };
    });
  };

  const getTweetIdAndAuthor = (tweetNode) => {
    if (!tweetNode) return { tweetId: '', author: '' };
    const legacy = tweetNode.legacy || {};
    const tweetId = String(tweetNode.rest_id || legacy.id_str || '');
    const userCore =
      tweetNode.core?.user_results?.result?.core ||
      tweetNode.core?.user_results?.result?.legacy ||
      {};
    const author = String(
      userCore.screen_name ||
        tweetNode.core?.user_results?.result?.legacy?.screen_name ||
        ''
    );
    return { tweetId, author };
  };

  const buildTweetStatusUrl = (tweetId, author = '') =>
    author
      ? `https://x.com/${author}/status/${tweetId}`
      : `https://x.com/i/web/status/${tweetId}`;

  const safeSliceText = (text, maxChars = 120) => {
    const limit = Math.max(0, Number(maxChars) || 0);
    const chars = [];
    for (const ch of String(text || '').replace(/\s+/g, ' ')) {
      const code = ch.charCodeAt(0);
      if (ch.length === 1 && code >= 0xd800 && code <= 0xdfff) continue;
      chars.push(ch);
      if (chars.length >= limit) break;
    }
    return chars.join('');
  };

  const normalizeTweetResult = (rawResult, sortIndex = '') => {
    const outer = unwrapTweetResult(rawResult);
    if (!outer) return null;
    const { tweetId: outerTweetId, author: outerAuthor } = getTweetIdAndAuthor(outer);
    if (!outerTweetId) return null;

    const retweetedRaw =
      outer.legacy?.retweeted_status_result?.result ||
      outer.retweeted_status_result?.result ||
      null;
    const retweeted = unwrapTweetResult(retweetedRaw);
    const { tweetId: retweetedTweetId, author: retweetedAuthor } =
      getTweetIdAndAuthor(retweeted);

    const quotedRaw =
      outer.quoted_status_result?.result || retweeted?.quoted_status_result?.result || null;
    const quoted = unwrapTweetResult(quotedRaw);
    const { tweetId: resolvedQuotedId, author: quotedAuthor } = getTweetIdAndAuthor(quoted);
    const quotedTweetId =
      resolvedQuotedId ||
      String(
        outer.legacy?.quoted_status_id_str ||
          outer.quoted_status_permalink?.expanded?.match(/\/status\/(\d+)/)?.[1] ||
          ''
      );

    const outerMedia = extractMediaList(outer).map((m) => ({
      ...m,
      owner: 'outer',
      ownerTweetId: outerTweetId,
      ownerAuthor: outerAuthor,
    }));
    const retweetedMedia = extractMediaList(retweeted).map((m) => ({
      ...m,
      owner: 'retweeted',
      ownerTweetId: retweetedTweetId,
      ownerAuthor: retweetedAuthor || outerAuthor,
    }));
    const quotedMedia = extractMediaList(quoted).map((m) => ({
      ...m,
      owner: 'quoted',
      ownerTweetId: quotedTweetId,
      ownerAuthor: quotedAuthor || outerAuthor,
    }));

    const allMedia = [...outerMedia, ...retweetedMedia, ...quotedMedia];
    const directUrls = allMedia
      .filter((m) => Boolean(m.directUrl))
      .map((m) => ({
        owner: m.owner,
        ownerTweetId: m.ownerTweetId,
        ownerAuthor: m.ownerAuthor || '',
        mediaKey: m.mediaKey || '',
        type: m.type,
        url: m.directUrl,
      }));

    const fullText = String(
      outer.note_tweet?.note_tweet_results?.result?.text || outer.legacy?.full_text || ''
    );
    const anomalies = [];
    if (!allMedia.length) anomalies.push('text_only');
    if (allMedia.some((m) => m.missingVideoVariant)) anomalies.push('missing_video_variant');
    if (allMedia.some((m) => m.coverOnly)) anomalies.push('cover_only');

    return {
      id: outerTweetId,
      outerTweetId,
      outerAuthor,
      retweetedTweetId,
      retweetedAuthor,
      quotedTweetId,
      quotedAuthor,
      url: buildTweetStatusUrl(outerTweetId, outerAuthor),
      sortIndex: String(sortIndex || ''),
      attachmentCount: allMedia.length,
      usableDirectCount: directUrls.length,
      directUrls,
      mediaDetails: allMedia,
      anomalies,
      textPreview: safeSliceText(fullText, 120),
    };
  };

  /**
   * 方案 A：将外层推文与被引用推文的媒体按各自真实 tweet_id 分组输出，互不覆盖。
   */
  const flattenDirectManifestItems = (tweets) => {
    const byTweetId = new Map();
    let textOnlySkipped = 0;

    const ensureBucket = (tweetId, meta) => {
      if (!tweetId) return null;
      if (!byTweetId.has(tweetId)) {
        byTweetId.set(tweetId, {
          tweet_id: tweetId,
          author: meta.author || '',
          url: buildTweetStatusUrl(tweetId, meta.author || ''),
          title: meta.title || '',
          owner_role: meta.ownerRole || 'outer',
          quoted_from: meta.quotedFrom || '',
          media: [],
          unresolvable_reason: '',
          _seenUrls: new Set(),
        });
      }
      const bucket = byTweetId.get(tweetId);
      if (!bucket.author && meta.author) {
        bucket.author = meta.author;
        bucket.url = buildTweetStatusUrl(tweetId, meta.author);
      }
      if (!bucket.title && meta.title) bucket.title = meta.title;
      return bucket;
    };

    for (const tweet of Array.isArray(tweets) ? tweets : []) {
      const details = Array.isArray(tweet?.mediaDetails) ? tweet.mediaDetails : [];
      if (!details.length) {
        textOnlySkipped += 1;
        continue;
      }
      for (const media of details) {
        const ownerTweetId = String(media.ownerTweetId || tweet.outerTweetId || tweet.id || '');
        if (!ownerTweetId) continue;
        const ownerRole =
          media.owner === 'quoted'
            ? 'quoted'
            : media.owner === 'retweeted'
              ? 'retweeted'
              : 'outer';
        const ownerAuthor =
          media.ownerAuthor ||
          (ownerRole === 'quoted'
            ? tweet.quotedAuthor
            : ownerRole === 'retweeted'
              ? tweet.retweetedAuthor
              : tweet.outerAuthor) ||
          '';
        const quotedFrom = ownerRole === 'quoted' ? String(tweet.outerTweetId || tweet.id || '') : '';
        const bucket = ensureBucket(ownerTweetId, {
          author: ownerAuthor,
          title: ownerRole === 'outer' ? tweet.textPreview || '' : '',
          ownerRole,
          quotedFrom,
        });
        if (!bucket) continue;
        if (media.directUrl && !bucket._seenUrls.has(media.directUrl)) {
          bucket._seenUrls.add(media.directUrl);
          bucket.media.push({
            media_key: media.mediaKey || '',
            type: media.type,
            url: media.directUrl,
          });
          bucket.unresolvable_reason = '';
        } else if (!media.directUrl && !bucket.media.length && !bucket.unresolvable_reason) {
          bucket.unresolvable_reason = media.missingVideoVariant
            ? 'missing_video_variant'
            : media.coverOnly
              ? 'cover_only'
              : 'missing_direct_url';
        }
      }
    }

    const manifests = [...byTweetId.values()].map(({ _seenUrls, ...clean }) => clean);
    return { manifests, textOnlySkipped };
  };

  const extractInstructionsFromPayload = (payload) => {
    const userResult = payload?.data?.user?.result || payload?.data?.user_result?.result;
    const timeline =
      userResult?.timeline?.timeline ||
      userResult?.timeline_v2?.timeline ||
      payload?.data?.timeline?.timeline ||
      null;
    if (Array.isArray(timeline?.instructions)) return timeline.instructions;
    const conv = payload?.data?.threaded_conversation_with_injections_v2?.instructions;
    if (Array.isArray(conv)) return conv;
    return [];
  };

  const parseLikesPayload = (payload) => {
    const instructions = extractInstructionsFromPayload(payload);
    const entries = [];
    let bottomCursor = '';

    const visitEntry = (entry) => {
      if (!entry || typeof entry !== 'object') return;
      const entryId = String(entry.entryId || '');
      const content = entry.content || {};
      const sortIndex = String(entry.sortIndex || '');
      if (content.cursorType === 'Bottom' || entryId.startsWith('cursor-bottom-')) {
        if (content.value) bottomCursor = String(content.value);
        return;
      }
      const rawTweet = content.itemContent?.tweet_results?.result || null;
      if (rawTweet && (!entryId || entryId.startsWith('tweet-'))) {
        const parsed = normalizeTweetResult(rawTweet, sortIndex);
        if (parsed) entries.push(parsed);
      }
      if (Array.isArray(content.items)) {
        for (const sub of content.items) {
          const subRaw = sub?.item?.itemContent?.tweet_results?.result;
          if (subRaw) {
            const parsed = normalizeTweetResult(subRaw, sortIndex);
            if (parsed) entries.push(parsed);
          }
        }
      }
    };

    for (const instr of instructions) {
      if (Array.isArray(instr?.entries)) {
        for (const e of instr.entries) visitEntry(e);
      }
      if (instr?.entry) visitEntry(instr.entry);
      if (Array.isArray(instr?.moduleItems)) {
        for (const sub of instr.moduleItems) visitEntry({ content: sub.item || sub });
      }
    }
    return { entries, bottomCursor };
  };

  const parseTweetDetailPayload = (payload) => {
    const out = [];
    const direct = payload?.data?.tweetResult?.result;
    if (direct) {
      const parsed = normalizeTweetResult(direct);
      if (parsed) out.push(parsed);
    }
    const conv = parseLikesPayload(payload);
    out.push(...conv.entries);
    return out;
  };

  const computeIncrementalSlice = (items, anchors = [], cutoff = '') => {
    const anchorList = Array.isArray(anchors) ? anchors.filter(Boolean) : [];
    const anchorSet = new Set(anchorList);
    let anchorHitIndex = -1;
    let matchedAnchor = '';
    for (let i = 0; i < items.length; i += 1) {
      if (anchorSet.has(items[i].id)) {
        anchorHitIndex = i;
        matchedAnchor = items[i].id;
        break;
      }
    }
    const cutoffIdx = cutoff ? items.findIndex((it) => it.id === cutoff) : -1;
    const stopCandidates = [
      anchorHitIndex >= 0 ? { idx: anchorHitIndex, by: 'anchor', id: matchedAnchor } : null,
      cutoffIdx >= 0 ? { idx: cutoffIdx, by: 'cutoff', id: cutoff } : null,
    ].filter(Boolean);

    if (stopCandidates.length > 0) {
      stopCandidates.sort((a, b) => a.idx - b.idx);
      const winner = stopCandidates[0];
      return { items: items.slice(0, winner.idx), matchedBy: winner.by, stopId: winner.id };
    }
    if (anchorList.length > 0 || cutoff) {
      throw new Error(
        '未匹配到 5 锚点或手动截止点，为防止全量误提交已中止。请继续向下滚动加载后重试。'
      );
    }
    return { items, matchedBy: '', stopId: '' };
  };

  const extractTweetManifestIds = (tweet) => {
    if (!tweet) return [];
    const { manifests } = flattenDirectManifestItems([tweet]);
    return manifests.map((m) => String(m.tweet_id || '')).filter(Boolean);
  };

  const evaluateReconcileStop = (tweets, statesMap = {}, stopThreshold = 15) => {
    const threshold = Math.max(0, Number(stopThreshold || 0));
    const settledSet = new Set(['archived', 'pending', 'deferred']);
    const toPush = [];
    let consecutiveSettled = 0;
    let settledTweets = 0;
    let textOnly = 0;
    let shouldStop = false;
    let stopAtTweetId = '';

    for (const tweet of Array.isArray(tweets) ? tweets : []) {
      if (!tweet || !tweet.id) continue;
      const manifestIds = extractTweetManifestIds(tweet);
      if (!manifestIds.length) {
        textOnly += 1;
        continue;
      }
      const allSettled = manifestIds.every((id) => settledSet.has(statesMap[id]));
      if (allSettled) {
        settledTweets += 1;
        consecutiveSettled += 1;
      } else {
        consecutiveSettled = 0;
        toPush.push(tweet);
      }
      if (threshold > 0 && consecutiveSettled >= threshold) {
        shouldStop = true;
        stopAtTweetId = String(tweet.id);
        break;
      }
    }

    return {
      toPush,
      consecutiveSettled,
      settledTweets,
      textOnly,
      shouldStop,
      stopAtTweetId,
    };
  };

  const trimProcessedCache = (orderArr, mapObj, keepRecent = 120, protectedIds = null, eligibleIds = null) => {
    if (!Array.isArray(orderArr)) return { removedCount: 0, keptCount: 0 };
    const keepCount = Math.max(0, Number(keepRecent || 0));
    if (orderArr.length <= keepCount) {
      return { removedCount: 0, keptCount: orderArr.length };
    }
    const protectedSet = protectedIds instanceof Set
      ? protectedIds
      : Array.isArray(protectedIds)
        ? new Set(protectedIds)
        : new Set();
    const eligibleSet = eligibleIds === null || eligibleIds === undefined
      ? null
      : eligibleIds instanceof Set
        ? eligibleIds
        : new Set(eligibleIds);
    const cut = orderArr.length - keepCount;
    const retained = [];
    let removedCount = 0;

    for (let i = 0; i < orderArr.length; i += 1) {
      const id = orderArr[i];
      if (i < cut && !protectedSet.has(id) && (!eligibleSet || eligibleSet.has(id))) {
        if (mapObj instanceof Map) mapObj.delete(id);
        else if (mapObj && typeof mapObj === 'object') delete mapObj[id];
        removedCount += 1;
      } else {
        retained.push(id);
      }
    }
    orderArr.splice(0, orderArr.length, ...retained);
    return { removedCount, keptCount: orderArr.length };
  };

  const nextAnchors = (sentItems, previousAnchors = []) => {
    const seen = new Set();
    const out = [];
    for (const id of [
      ...(Array.isArray(sentItems) ? sentItems.map((it) => it.id) : []),
      ...(Array.isArray(previousAnchors) ? previousAnchors : []),
    ]) {
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= MAX_ANCHORS) break;
      }
    }
    return out;
  };

  const endpoint = (host, port, path) => {
    const url = new URL(/^https?:\/\//i.test(host) ? host : `http://${host}`);
    if (port && !url.port) url.port = String(port);
    const rawPath = String(path || '').split('#')[0];
    const qIndex = rawPath.indexOf('?');
    const pathPart = qIndex >= 0 ? rawPath.slice(0, qIndex) : rawPath;
    const searchPart = qIndex >= 0 ? rawPath.slice(qIndex) : '';
    url.pathname = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
    url.search = searchPart;
    url.hash = '';
    return url.href;
  };

  const installBgVisibilityBypass = (win) => {
    if (!win || !win.document) return false;
    const doc = win.document;
    const defineVisibleProp = (target, prop, getter) => {
      try {
        Object.defineProperty(target, prop, {
          configurable: true,
          get: getter,
        });
      } catch {}
    };
    const docProto = win.Document?.prototype;
    for (const target of [docProto, doc].filter(Boolean)) {
      defineVisibleProp(target, 'hidden', () => false);
      defineVisibleProp(target, 'webkitHidden', () => false);
      defineVisibleProp(target, 'visibilityState', () => 'visible');
      defineVisibleProp(target, 'webkitVisibilityState', () => 'visible');
    }
    try {
      if (docProto) {
        Object.defineProperty(docProto, 'hasFocus', {
          configurable: true,
          writable: true,
          value: () => true,
        });
      }
      doc.hasFocus = () => true;
    } catch {}

    const BLOCKED_VISIBILITY_EVENTS = new Set(['visibilitychange', 'webkitvisibilitychange']);
    for (const target of [doc, win]) {
      if (!target?.addEventListener) continue;
      const rawAdd = target.addEventListener.bind(target);
      try {
        target.addEventListener = function (type, listener, options) {
          if (BLOCKED_VISIBILITY_EVENTS.has(String(type))) return undefined;
          return rawAdd(type, listener, options);
        };
      } catch {}
      try {
        rawAdd('visibilitychange', (ev) => ev.stopImmediatePropagation(), true);
        rawAdd('webkitvisibilitychange', (ev) => ev.stopImmediatePropagation(), true);
      } catch {}
    }

    const rawRaf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
    const rawCancelRaf =
      typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null;
    const activeFrames = new Map();
    let seq = 1;
    try {
      win.requestAnimationFrame = (cb) => {
        if (typeof cb !== 'function') return 0;
        const id = seq++;
        let done = false;
        const state = { rawId: 0, timerId: 0 };
        activeFrames.set(id, state);
        const fire = (ts) => {
          if (done) return;
          done = true;
          activeFrames.delete(id);
          if (state.timerId) clearTimeout(state.timerId);
          if (state.rawId && rawCancelRaf) {
            try { rawCancelRaf(state.rawId); } catch {}
          }
          const stamp =
            typeof ts === 'number' && Number.isFinite(ts)
              ? ts
              : typeof performance !== 'undefined'
                ? performance.now()
                : Date.now();
          cb(stamp);
        };
        if (rawRaf) {
          try {
            state.rawId = rawRaf(fire);
          } catch {}
        }
        state.timerId = setTimeout(() => fire(), 40);
        return id;
      };
      win.cancelAnimationFrame = (id) => {
        const state = activeFrames.get(id);
        if (!state) {
          if (rawCancelRaf) {
            try { rawCancelRaf(id); } catch {}
          }
          return;
        }
        activeFrames.delete(id);
        if (state.timerId) clearTimeout(state.timerId);
        if (state.rawId && rawCancelRaf) {
          try { rawCancelRaf(state.rawId); } catch {}
        }
      };
    } catch {}
    return true;
  };

  const computeScrollDelta = ({ scrollTop = 0, clientHeight = 900, scrollHeight = 0 }) => {
    const view = Math.max(400, Number(clientHeight) || 900);
    const top = Math.max(0, Number(scrollTop) || 0);
    const total = Math.max(top + view, Number(scrollHeight) || 0);
    const remaining = Math.max(0, total - (top + view));
    const step =
      remaining <= 0
        ? 0
        : remaining <= 220
          ? remaining
          : Math.max(Math.round(view * 0.9), Math.min(2600, remaining));
    return {
      step,
      remaining,
      nearBottom: remaining <= 220,
    };
  };

  const redactDebugText = (raw, secrets = []) => {
    let out = String(raw ?? '');
    for (const sec of Array.isArray(secrets) ? secrets : []) {
      const s = String(sec || '').trim();
      if (s) out = out.split(s).join('[已隐藏]');
    }
    out = out
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[已隐藏]')
      .replace(/((?:auth_token|ct0|x-nas-submit-token|cookie|token)\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[已隐藏]');
    return out.length > 500 ? `${out.slice(0, 500)}…` : out;
  };

  const summarizeGraphqlUrl = (rawUrl) => {
    const text = String(rawUrl || '').trim();
    const opMatch = text.match(/\/(?:i\/api\/)?graphql\/[^/]+\/([^/?#]+)/);
    const isGraphql = /\/(?:i\/api\/)?graphql(?:\/|[?#]|$)/.test(text);
    let path = text.split('#')[0];
    try {
      const u = new URL(text, 'https://x.com');
      const keys = [...u.searchParams.keys()].slice(0, 6);
      path = keys.length ? `${u.pathname}?keys=${keys.join(',')}` : u.pathname;
    } catch {
      path = path.split('?')[0];
    }
    return {
      isGraphql,
      opName: opMatch ? opMatch[1] : '',
      path: path.slice(0, 180),
    };
  };

  const summarizePayloadShape = (payload) => {
    const topKeys = payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 8) : [];
    const dataObj = payload?.data && typeof payload.data === 'object' ? payload.data : null;
    const dataKeys = dataObj ? Object.keys(dataObj).slice(0, 8) : [];
    const userObj = dataObj?.user?.result || dataObj?.user_result?.result || null;
    const userKeys = userObj && typeof userObj === 'object' ? Object.keys(userObj).slice(0, 8) : [];
    const instructionCount = extractInstructionsFromPayload(payload).length;
    return { topKeys, dataKeys, userKeys, instructionCount };
  };

  const appendDebugEntry = (existingLogs, entry, maxEntries = MAX_DEBUG_LOGS) => {
    const list = Array.isArray(existingLogs) ? existingLogs.slice() : [];
    const item = {
      ts: entry?.ts || new Date().toISOString(),
      source: String(entry?.source || 'queue'),
      level: String(entry?.level || 'info'),
      event: String(entry?.event || ''),
      detail: String(entry?.detail || ''),
    };
    list.push(item);
    const limit = Math.max(1, Number(maxEntries) || MAX_DEBUG_LOGS);
    return list.length > limit ? list.slice(list.length - limit) : list;
  };

  const formatDebugReport = ({ logs = [], config = {}, dailyState = {}, pathname = '', capturedCount = 0 } = {}) => {
    const lines = [
      `=== X NAS 工作台诊断报告 ===`,
      `生成时间: ${new Date().toISOString()}`,
      `当前路径: ${pathname || '(unknown)'}`,
      `已捕获推文: ${Number(capturedCount || 0)}`,
      `调试模式: ${config?.debugMode ? '开启' : '关闭'}`,
      `NAS 连接: host=${config?.host || '(empty)'} port=${config?.port || '(default)'} path=${config?.path || '/api/x/direct'} token=${config?.token ? '已配置' : '未配置'}`,
      `采集参数: maxScrolls=${config?.maxScrolls ?? 60} maxBgScrolls=${config?.maxBgScrolls ?? 60} stopConsecutive=${config?.stopConsecutive ?? 15}`,
      `后台目标: ${config?.bgTargetUrl || 'https://x.com/i/history/likes'} (dailyBgEnabled=${config?.dailyBgEnabled !== false})`,
      `每日锁状态: lastSuccessDate=${dailyState?.lastSuccessDate || '-'} failDate=${dailyState?.failDate || '-'} failCount=${dailyState?.failCount ?? 0} lastError=${dailyState?.lastError || '-'}`,
      `--- 最近日志 (${Array.isArray(logs) ? logs.length : 0} 条) ---`,
    ];
    for (const row of Array.isArray(logs) ? logs : []) {
      lines.push(`[${row.ts || ''}] [${row.source || 'queue'}/${row.level || 'info'}] ${row.event || ''}${row.detail ? `: ${row.detail}` : ''}`);
    }
    return lines.join('\n');
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      STORAGE_KEYS,
      isLikesGraphqlUrl,
      isTweetDetailGraphqlUrl,
      isLikesPagePath,
      cleanAccountHandle,
      resolveLikesAccount,
      extractInitialStateHandle,
      parseBgHash,
      installBgVisibilityBypass,
      computeScrollDelta,
      redactDebugText,
      summarizeGraphqlUrl,
      summarizePayloadShape,
      appendDebugEntry,
      formatDebugReport,
      tweetIdFromUrl,
      toOrigImageUrl,
      extractMediaList,
      safeSliceText,
      normalizeTweetResult,
      flattenDirectManifestItems,
      parseLikesPayload,
      parseTweetDetailPayload,
      extractTweetManifestIds,
      evaluateReconcileStop,
      trimProcessedCache,
      computeIncrementalSlice,
      nextAnchors,
      endpoint,
    };
    return;
  }

  const readSavedConfigRaw = () => {
    try {
      return typeof GM_getValue === 'function' ? GM_getValue(STORAGE_KEYS.CONFIG, {}) || {} : {};
    } catch {
      return {};
    }
  };
  const readStoredSecrets = () => {
    const out = [];
    const saved = readSavedConfigRaw();
    if (saved?.token) out.push(String(saved.token));
    try {
      if (typeof GM_getValue === 'function') {
        const extToken = GM_getValue('nas.token', '');
        if (extToken) out.push(String(extToken));
      }
    } catch {}
    return out;
  };
  let debugWriteChain = Promise.resolve();
  const isDebugEnabled = () => Boolean(readSavedConfigRaw()?.debugMode);
  const readDebugLogs = () => {
    try {
      const list = typeof GM_getValue === 'function' ? GM_getValue(STORAGE_KEYS.DEBUG_LOG, []) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const writeDebugLogsSync = (logs) => {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(STORAGE_KEYS.DEBUG_LOG, logs);
    } catch {}
  };
  const debugLog = (event, detail = '', level = 'info') => {
    if (!isDebugEnabled()) return;
    const safeDetail = redactDebugText(detail, readStoredSecrets());
    const entry = {
      ts: new Date().toISOString(),
      source: initialBgRun ? `bg:${initialBgRun.runId}` : 'fg',
      level,
      event,
      detail: safeDetail,
    };
    try {
      console.debug(`[X-NAS-DEBUG] ${entry.event}`, safeDetail);
    } catch {}
    const next = appendDebugEntry(readDebugLogs(), entry);
    writeDebugLogsSync(next);
    debugWriteChain = debugWriteChain
      .then(async () => {
        if (typeof GM !== 'undefined' && typeof GM.setValues === 'function') {
          await GM.setValues({ [STORAGE_KEYS.DEBUG_LOG]: next });
        }
      })
      .catch(() => {});
  };
  const flushDebugLogs = () => debugWriteChain.catch(() => {});

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  // document-start 阶段立刻锁定后台运行标志并注入可见性/rAF 补偿，防止 X SPA 改写 hash 或后台休眠暂停渲染
  const initialBgRun = parseBgHash();
  if (initialBgRun) {
    installBgVisibilityBypass(pageWin);
  }
  const likesMap = new Map();
  const likesOrder = [];
  const detailMap = new Map();
  const detailOrder = [];
  const cursors = [];
  let likesGraphqlCount = 0;
  let activeLikesPath = isLikesPagePath(location.pathname) ? location.pathname : '';

  const resetLikesCache = (nextPath = '') => {
    likesMap.clear();
    likesOrder.length = 0;
    cursors.length = 0;
    likesGraphqlCount = 0;
    activeLikesPath = nextPath;
  };

  const ingestLikesTweets = (entries, reqLikesPath = '') => {
    if (reqLikesPath) {
      const curLikesPath = isLikesPagePath(location.pathname) ? location.pathname : '';
      if (curLikesPath && curLikesPath !== reqLikesPath) return;
      if (reqLikesPath !== activeLikesPath) resetLikesCache(reqLikesPath);
    }
    for (const item of entries) {
      if (!item || !item.id) continue;
      if (!likesMap.has(item.id)) likesOrder.push(item.id);
      likesMap.set(item.id, item);
    }
  };

  let onDetailIngestCallback = null;
  const ingestDetailTweets = (entries) => {
    for (const item of entries) {
      if (!item || !item.id) continue;
      if (!detailMap.has(item.id)) detailOrder.push(item.id);
      detailMap.set(item.id, item);
    }
    if (typeof onDetailIngestCallback === 'function') {
      try { onDetailIngestCallback(entries); } catch {}
    }
  };

  const handleGraphqlCapture = ({ transport, reqUrl, status, reqLikesPath, json }) => {
    const summary = summarizeGraphqlUrl(reqUrl);
    if (isLikesGraphqlUrl(reqUrl)) {
      const { entries, bottomCursor } = parseLikesPayload(json);
      const curLikesPath = isLikesPagePath(location.pathname) ? location.pathname : '';
      if (reqLikesPath && curLikesPath && curLikesPath !== reqLikesPath) {
        debugLog(
          'graphql:dropped_path_mismatch',
          `${transport} req=${reqLikesPath} cur=${curLikesPath} entries=${entries.length}`,
          'warn'
        );
        return;
      }
      if (reqLikesPath && reqLikesPath !== activeLikesPath) {
        debugLog('cache:reset_on_req', `${activeLikesPath || '(empty)'} -> ${reqLikesPath}`);
        resetLikesCache(reqLikesPath);
      }
      if (bottomCursor) cursors.push(bottomCursor);
      likesGraphqlCount += 1;
      ingestLikesTweets(entries, reqLikesPath);
      const shapeSuffix = entries.length === 0 ? ` shape=${JSON.stringify(summarizePayloadShape(json))}` : '';
      debugLog(
        'graphql:likes',
        `${transport} status=${status} entries=${entries.length} total=${likesOrder.length} cursor=${Boolean(bottomCursor)} reqs=${likesGraphqlCount}${shapeSuffix}`,
        entries.length === 0 ? 'warn' : 'info'
      );
      return;
    }
    if (isTweetDetailGraphqlUrl(reqUrl)) {
      const entries = parseTweetDetailPayload(json);
      ingestDetailTweets(entries);
      debugLog(
        'graphql:detail',
        `${transport} status=${status} entries=${entries.length} total=${detailOrder.length}`
      );
      return;
    }
    if (summary.isGraphql && (isLikesPagePath(location.pathname) || initialBgRun)) {
      debugLog(
        'graphql:ignored',
        `${transport} status=${status} op=${summary.opName || 'unknown'} path=${summary.path}`
      );
    }
  };

  // document-start Hook: 隔离捕获 /Likes 与 TweetDetail GraphQL 响应，避免 SPA 跳转串台
  const rawFetch = pageWin.fetch;
  if (typeof rawFetch === 'function') {
    pageWin.fetch = async function (...args) {
      const reqLikesPath = isLikesPagePath(location.pathname) ? location.pathname : '';
      const response = await rawFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || response?.url || '';
        const summary = summarizeGraphqlUrl(reqUrl);
        if (isLikesGraphqlUrl(reqUrl) || isTweetDetailGraphqlUrl(reqUrl)) {
          if (!response.ok) {
            debugLog('graphql:http_error', `fetch status=${response.status} path=${summary.path}`, 'error');
          } else {
            response
              .clone()
              .json()
              .then((json) => {
                handleGraphqlCapture({
                  transport: 'fetch',
                  reqUrl,
                  status: response.status,
                  reqLikesPath,
                  json,
                });
              })
              .catch((err) => {
                debugLog('graphql:parse_error', `fetch ${summary.path}: ${err?.message || err}`, 'error');
              });
          }
        } else if (summary.isGraphql && (isLikesPagePath(location.pathname) || initialBgRun)) {
          debugLog(
            'graphql:ignored',
            `fetch status=${response.status} op=${summary.opName || 'unknown'} path=${summary.path}`
          );
        }
      } catch (err) {
        debugLog('hook:fetch_error', err?.message || String(err), 'error');
      }
      return response;
    };
  }

  const RawXhrOpen = pageWin.XMLHttpRequest?.prototype?.open;
  const RawXhrSend = pageWin.XMLHttpRequest?.prototype?.send;
  if (RawXhrOpen && RawXhrSend) {
    pageWin.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__nasReqUrl = String(url || '');
      this.__nasReqLikesPath = isLikesPagePath(location.pathname) ? location.pathname : '';
      return RawXhrOpen.call(this, method, url, ...rest);
    };
    pageWin.XMLHttpRequest.prototype.send = function (...args) {
      const reqLikesPath = this.__nasReqLikesPath || '';
      this.addEventListener('load', () => {
        try {
          const reqUrl = this.responseURL || this.__nasReqUrl || '';
          const isTarget = isLikesGraphqlUrl(reqUrl) || isTweetDetailGraphqlUrl(reqUrl);
          const summary = summarizeGraphqlUrl(reqUrl);
          const shouldInspect =
            isTarget || (summary.isGraphql && (isLikesPagePath(location.pathname) || initialBgRun));
          if (!shouldInspect) return;
          if (this.status < 200 || this.status >= 300) {
            if (isTarget) {
              debugLog('graphql:http_error', `xhr status=${this.status} path=${summary.path}`, 'error');
            }
            return;
          }
          if (isTarget) {
            let json = null;
            if (this.responseType === 'json') {
              json = this.response;
            } else if (!this.responseType || this.responseType === 'text') {
              if (this.responseText) json = JSON.parse(this.responseText);
            } else {
              debugLog(
                'graphql:unexpected_response_type',
                `xhr responseType=${this.responseType} path=${summary.path}`,
                'warn'
              );
              return;
            }
            if (json) {
              handleGraphqlCapture({
                transport: 'xhr',
                reqUrl,
                status: this.status,
                reqLikesPath,
                json,
              });
            }
          } else {
            debugLog(
              'graphql:ignored',
              `xhr status=${this.status} op=${summary.opName || 'unknown'} path=${summary.path}`
            );
          }
        } catch (err) {
          debugLog('hook:xhr_error', err?.message || String(err), 'error');
        }
      });
      return RawXhrSend.apply(this, args);
    };
  }

  debugLog(
    'hook:init',
    `mode=${initialBgRun ? `bg:${initialBgRun.runId}` : 'fg'} path=${location.pathname} fetchHook=${typeof rawFetch === 'function'} xhrHook=${Boolean(RawXhrOpen && RawXhrSend)} visibilityBypass=${Boolean(initialBgRun)}`
  );

  const defaultConfig = () => ({
    host: '192.168.1.20',
    port: '14001',
    path: '/api/x/direct',
    token: '',
    maxScrolls: 60,
    maxBgScrolls: 60,
    stopConsecutive: 15,
    flushBatchSize: 30,
    dailyBgEnabled: true,
    autoRetryErrorDetail: true,
    debugMode: false,
    bgTargetUrl: 'https://x.com/i/history/likes',
  });

  const loadConfig = () => {
    const cfg = { ...defaultConfig(), ...GM_getValue(STORAGE_KEYS.CONFIG, {}) };
    if (GM_getValue('nas.enabled', false) !== true) return cfg;
    const host = String(GM_getValue('nas.host', '')).trim();
    return {
      ...cfg,
      host,
      port: String(GM_getValue('nas.port', '')).trim(),
      path: String(GM_getValue('nas.path', '')).trim() || '/api/x/direct',
      token: host ? String(GM_getValue('nas.token', '')).trim() : '',
    };
  };

  const savePreferences = async (preferences) => {
    const saved = GM_getValue(STORAGE_KEYS.CONFIG, {});
    await gmSetAll({ [STORAGE_KEYS.CONFIG]: { ...saved, ...preferences } });
  };

  const gmSetAll = async (obj) => {
    if (typeof GM !== 'undefined' && typeof GM.setValues === 'function') {
      await GM.setValues(obj);
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      GM_setValue(k, v);
    }
  };

  const writeBgResult = async (payload) => {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(STORAGE_KEYS.BG_RESULT, payload);
    } catch {}
    await gmSetAll({ [STORAGE_KEYS.BG_RESULT]: payload });
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const postToNas = (url, token, body) =>
    new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url,
        headers: {
          'Content-Type': 'application/json',
          'X-NAS-Submit-Token': token || '',
        },
        data: JSON.stringify(body),
        timeout: 30000,
        onload(resp) {
          try {
            if (resp.status === 401) {
              reject(new Error('NAS 拒绝推送 (401)：推送 Token 未填写或与控制台不一致'));
              return;
            }
            if (resp.status < 200 || resp.status >= 300) {
              const detail = resp.responseText || '请求失败';
              const safeDetail = token ? detail.replaceAll(token, '[已隐藏]') : detail;
              reject(new Error(`NAS HTTP ${resp.status}：${safeDetail.slice(0, 120)}`));
              return;
            }
            resolve(JSON.parse(resp.responseText || '{}'));
          } catch {
            reject(new Error('NAS 返回格式无法解析。'));
          }
        },
        onerror: () => reject(new Error('无法连接 NAS，请检查主机地址、端口或内网连通性')),
        ontimeout: () => reject(new Error('NAS 响应超时，请稍后在管理页确认是否已入队')),
      });
    });

  const gmGetJson = (url, token) =>
    new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: {
          'X-NAS-Submit-Token': token || '',
        },
        timeout: 15000,
        onload(resp) {
          if (resp.status === 401) {
            reject(new Error('NAS 授权失败 (401)'));
            return;
          }
          if (resp.status < 200 || resp.status >= 300) {
            reject(new Error(`NAS HTTP ${resp.status}`));
            return;
          }
          try {
            resolve(JSON.parse(resp.responseText || '{}'));
          } catch {
            reject(new Error('NAS 返回格式无法解析。'));
          }
        },
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
      });
    });

  const fetchNasBgRun = async (cfg, runId) => {
    if (!cfg?.token || !runId) return null;
    try {
      const url = endpoint(cfg.host, cfg.port, `/api/browser-push/runs/${encodeURIComponent(runId)}`);
      const data = await gmGetJson(url, cfg.token);
      if (data?.found && data.run) return { ...data.run, runId };
    } catch {}
    return null;
  };

  const reportToNas = async (cfg, payload, { strict = false } = {}) => {
    if (!cfg?.token) {
      if (strict) throw new Error(NAS_SETUP_HINT);
      return null;
    }
    try {
      return await postToNas(endpoint(cfg.host, cfg.port, '/api/browser-push/report'), cfg.token, {
        platform: 'x',
        ...payload,
      });
    } catch (err) {
      if (strict) throw err;
      return null;
    }
  };

  const getLikesTweets = () =>
    likesOrder.map((id) => likesMap.get(id)).filter(Boolean);

  const getDetailTweets = () =>
    detailOrder.map((id) => detailMap.get(id)).filter(Boolean);

  const getOrderedTweets = () => {
    if (isLikesPagePath(location.pathname)) return getLikesTweets();
    const details = getDetailTweets();
    return details.length ? details : getLikesTweets();
  };

  const reconcileTweets = async (ids, cfg) => {
    const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter((x) => /^\d{1,30}$/.test(x)))];
    const states = {};
    if (!cleanIds.length) return states;
    if (!cfg?.token) {
      throw new Error(NAS_SETUP_HINT);
    }
    const url = endpoint(cfg.host, cfg.port, '/api/x/reconcile');
    for (let offset = 0; offset < cleanIds.length; offset += 500) {
      const part = cleanIds.slice(offset, offset + 500);
      const reply = await postToNas(url, cfg.token, { ids: part });
      for (const id of part) {
        const st = reply?.states?.[id];
        if (!['archived', 'pending', 'deferred', 'missing'].includes(st)) {
          throw new Error('NAS 未完整返回推文 ID 对账状态。');
        }
        states[id] = st;
      }
    }
    return states;
  };

  const pushBaselineIds = async (ids, { account, sourceMode = 'workbench', cfg, onProgress }) => {
    const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter((x) => /^\d{1,30}$/.test(x)))];
    if (!cleanIds.length) return { submitted: 0, added: 0, existing: 0, baselineTotal: 0 };
    if (!cfg?.token) {
      throw new Error(NAS_SETUP_HINT);
    }
    const url = endpoint(cfg.host, cfg.port, '/api/x/baseline');
    let submitted = 0;
    let added = 0;
    let existing = 0;
    let baselineTotal = 0;
    for (let offset = 0; offset < cleanIds.length; offset += 500) {
      const part = cleanIds.slice(offset, offset + 500);
      if (onProgress) onProgress(`正在导入基线 ${offset}/${cleanIds.length} 条推文 ID…`);
      const reply = await postToNas(url, cfg.token, {
        ids: part,
        account,
        source_mode: sourceMode,
      });
      if (!reply?.ok) {
        throw new Error('NAS 基线导入未返回确认回执。');
      }
      submitted += part.length;
      added += Number(reply.added || 0);
      existing += Number(reply.existing || 0);
      baselineTotal = Number(reply.baseline_total || baselineTotal);
    }
    return { submitted, added, existing, baselineTotal };
  };

  const fetchNasXErrors = async (cfg) => {
    if (!cfg?.token) {
      throw new Error(NAS_SETUP_HINT);
    }
    const url = endpoint(cfg.host, cfg.port, '/api/browser-push/errors?platform=x&limit=200');
    const data = await gmGetJson(url, cfg.token);
    const list = Array.isArray(data?.items) ? data.items : [];
    await gmSetAll({ [STORAGE_KEYS.ERROR_CACHE]: list });
    return list;
  };

  const dismissNasXError = async (cfg, sourceId) => {
    if (!cfg?.token) {
      throw new Error(NAS_SETUP_HINT);
    }
    return postToNas(endpoint(cfg.host, cfg.port, '/api/browser-push/errors/dismiss'), cfg.token, {
      platform: 'x',
      source_id: String(sourceId || ''),
    });
  };

  const RESERVED_PATH_ROOTS = new Set(['i', 'home', 'explore', 'notifications', 'messages', 'settings', 'search']);

  const readLiveAccountHandle = () => {
    const switcher = cleanAccountHandle(
      document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"] [dir="ltr"]')?.textContent || ''
    );
    if (switcher) return switcher;

    const profileHref =
      document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href') || '';
    const profileMatch = profileHref.match(/^\/([A-Za-z0-9_]{1,30})\/?$/);
    if (profileMatch && !RESERVED_PATH_ROOTS.has(profileMatch[1].toLowerCase())) {
      return profileMatch[1];
    }

    return extractInitialStateHandle(pageWin.__INITIAL_STATE__);
  };

  let lastCachedAccount = '';
  const accountScopeKey = () => {
    const cached =
      typeof GM_getValue === 'function' ? cleanAccountHandle(GM_getValue(STORAGE_KEYS.LAST_ACCOUNT, '')) : '';
    const live = readLiveAccountHandle();
    const resolved = resolveLikesAccount(location.pathname, live, cached);
    const valid = cleanAccountHandle(resolved);
    if (valid && valid !== cached && valid !== lastCachedAccount && typeof GM_setValue === 'function') {
      lastCachedAccount = valid;
      try {
        GM_setValue(STORAGE_KEYS.LAST_ACCOUNT, valid);
      } catch {}
    }
    return resolved;
  };

  const getAnchors = (acct) => {
    const val = GM_getValue(STORAGE_KEYS.ANCHORS_PREFIX + acct, []);
    return Array.isArray(val) ? val : [];
  };

  const getCutoff = (acct) => GM_getValue(STORAGE_KEYS.CUTOFF_PREFIX + acct, '');

  const pushTweetsBatch = async (
    tweets,
    { sourceMode, updateAnchors, account, cfg, discovered, runId = '', force = false, onProgress }
  ) => {
    const discoveredTotal = Number(discovered || tweets.length);
    const { manifests, textOnlySkipped } = flattenDirectManifestItems(tweets);
    if (!manifests.length) {
      await reportToNas(cfg, {
        source_mode: sourceMode,
        ...(runId ? { run_id: runId } : {}),
        account,
        status: 'empty',
        discovered: discoveredTotal,
        message: `检查 ${tweets.length} 条点赞推文（其中纯文字 ${textOnlySkipped} 条），无新增媒体直链`,
      });
      if (updateAnchors && tweets.length) {
        await gmSetAll({
          [STORAGE_KEYS.ANCHORS_PREFIX + account]: nextAnchors(tweets, getAnchors(account)),
        });
      }
      return { submitted: 0, accepted: 0, skipped: 0, unresolvable: 0, textOnlySkipped, taskIds: [] };
    }

    if (!cfg.token) {
      throw new Error(NAS_SETUP_HINT);
    }

    const batchId = `x_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const url = endpoint(cfg.host, cfg.port, cfg.path || '/api/x/direct');
    let accepted = 0;
    let skipped = 0;
    let unresolvable = 0;
    const taskIds = [];

    for (let offset = 0; offset < manifests.length; offset += CHUNK_SIZE) {
      const chunk = manifests.slice(offset, offset + CHUNK_SIZE);
      const isLastChunk = offset + CHUNK_SIZE >= manifests.length;
      const chunkBatchId = manifests.length <= CHUNK_SIZE ? batchId : `${batchId}_${offset}`;
      if (onProgress) onProgress(`正在推送 ${offset}/${manifests.length} 条推文清单…`);
      const reply = await postToNas(url, cfg.token, {
        batch_id: chunkBatchId,
        source_mode: sourceMode,
        ...(force ? { force: true } : {}),
        ...(runId && isLastChunk ? { run_id: runId } : {}),
        account,
        discovered: discoveredTotal,
        items: chunk,
      });
      const handledCount =
        Number(reply.accepted || 0) +
        Number(reply.skipped || 0) +
        Number(reply.unresolvable || 0);
      if (!reply.ok || handledCount !== chunk.length) {
        throw new Error('NAS 返回回执数量不完整，请稍后重试。');
      }
      accepted += Number(reply.accepted || 0);
      skipped += Number(reply.skipped || 0);
      unresolvable += Number(reply.unresolvable || 0);
      if (reply.task_id) taskIds.push(reply.task_id);
    }

    if (updateAnchors && tweets.length) {
      await gmSetAll({
        [STORAGE_KEYS.ANCHORS_PREFIX + account]: nextAnchors(tweets, getAnchors(account)),
      });
    }
    return {
      submitted: manifests.length,
      accepted,
      skipped,
      unresolvable,
      textOnlySkipped,
      taskIds,
    };
  };

  const scrollPageStep = async () => {
    const scroller = document.scrollingElement || document.documentElement || document.body;
    const beforeTop = Number(window.scrollY ?? scroller?.scrollTop ?? 0);
    const view = Math.max(400, Number(window.innerHeight || scroller?.clientHeight || 900));
    const scrollHeight = Number(scroller?.scrollHeight || document.body?.scrollHeight || 0);
    const calc = computeScrollDelta({ scrollTop: beforeTop, clientHeight: view, scrollHeight });

    if (calc.nearBottom) {
      // 贴近底部哨兵区时先轻微上提再回底，重新触发 X 的下一页 /Likes IntersectionObserver
      const bounceTop = Math.max(0, beforeTop - 240);
      try { window.scrollTo(0, bounceTop); } catch {}
      if (scroller && Number(scroller.scrollTop || 0) === beforeTop && bounceTop < beforeTop) {
        try { scroller.scrollTop = bounceTop; } catch {}
      }
      await sleep(80);
      const targetBottom = Number(scroller?.scrollHeight || scrollHeight);
      try { window.scrollTo(0, targetBottom); } catch {}
      if (scroller) {
        try { scroller.scrollTop = targetBottom; } catch {}
      }
    } else {
      try { window.scrollBy(0, calc.step); } catch {}
      const checkTop = Number(window.scrollY ?? scroller?.scrollTop ?? 0);
      if (scroller && checkTop <= beforeTop + 2) {
        try { scroller.scrollTop = beforeTop + calc.step; } catch {}
      }
    }

    try {
      window.dispatchEvent(new Event('scroll'));
      document.dispatchEvent(new Event('scroll'));
    } catch {}

    const afterTop = Number(window.scrollY ?? scroller?.scrollTop ?? 0);
    const afterHeight = Number(scroller?.scrollHeight || scrollHeight);
    return {
      moved: afterTop > beforeTop + 2,
      atBottom: afterTop + view >= afterHeight - 220,
      calc,
    };
  };

  const waitForBgInitialState = async (maxWaitMs = 8000) => {
    const startAt = Date.now();
    const deadline = startAt + maxWaitMs;
    while (Date.now() < deadline) {
      if (/\/i\/flow\/login|\/login/.test(location.pathname)) {
        throw new Error('X 账号未登录或会话已失效，请在 Chrome 中重新登录 x.com');
      }
      const tweetsReady = getOrderedTweets().length > 0;
      const handleReady = Boolean(readLiveAccountHandle());
      if (tweetsReady && (handleReady || Date.now() - startAt >= 5000)) {
        return;
      }
      await sleep(350);
    }
  };

  const awaitBgResult = ({ cfg, storageKey, runId, openTab, timeoutMs, timeoutMessage }) =>
    new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      let pollTimer = null;
      let nasPollTimer = null;
      let closeTimer = null;
      let listenerId = null;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (pollTimer) clearInterval(pollTimer);
        if (nasPollTimer) clearInterval(nasPollTimer);
        if (closeTimer) clearTimeout(closeTimer);
        if (listenerId !== null && typeof GM_removeValueChangeListener === 'function') {
          try { GM_removeValueChangeListener(listenerId); } catch {}
        }
      };

      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(val);
      };

      const checkOnce = async () => {
        try {
          const cur =
            typeof GM.getValue === 'function'
              ? await GM.getValue(storageKey, null)
              : GM_getValue(storageKey, null);
          if (cur && cur.runId === runId) {
            finish(null, cur);
            return true;
          }
        } catch {}
        const nasRun = await fetchNasBgRun(cfg, runId);
        if (nasRun) {
          finish(null, nasRun);
          return true;
        }
        return false;
      };

      timer = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
      listenerId = GM_addValueChangeListener(storageKey, (_name, _oldVal, val) => {
        if (val && val.runId === runId) finish(null, val);
      });
      pollTimer = setInterval(async () => {
        try {
          const cur =
            typeof GM.getValue === 'function'
              ? await GM.getValue(storageKey, null)
              : GM_getValue(storageKey, null);
          if (cur && cur.runId === runId) finish(null, cur);
        } catch {}
      }, 800);
      nasPollTimer = setInterval(async () => {
        const nasRun = await fetchNasBgRun(cfg, runId);
        if (nasRun) finish(null, nasRun);
      }, 2000);

      const tab = openTab();
      if (tab && typeof tab === 'object') {
        tab.onclose = () => {
          if (settled || closeTimer) return;
          closeTimer = setTimeout(async () => {
            if (await checkOnce()) return;
            setTimeout(async () => {
              if (await checkOnce()) return;
              finish(new Error('后台标签页已提前关闭，未收到 NAS 或本地回执'));
            }, 1500);
          }, 800);
        };
      }
    });

  // 等待 DOM Ready
  const onReady = (fn) => {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  };

  onReady(async () => {
    const bgRun = initialBgRun || parseBgHash();
    if (bgRun) {
      const cfg = loadConfig();
      let anchorUpdated = false;
      let acct = '';
      let totalDiscovered = 0;
      debugLog(
        'bg:start',
        `runId=${bgRun.runId} path=${location.pathname} hasToken=${Boolean(cfg.token)} maxBgScrolls=${cfg.maxBgScrolls || 60} stop=${cfg.stopConsecutive ?? 15}`
      );
      try {
        if (!cfg.token) {
          throw new Error(NAS_SETUP_HINT);
        }
        await waitForBgInitialState(15000);
        if (/\/i\/flow\/login|\/login/.test(location.pathname)) {
          throw new Error('X 账号未登录或会话已失效，请在 Chrome 中重新登录 x.com');
        }
        acct = accountScopeKey();
        debugLog(
          'bg:initial_ready',
          `acct=${acct} path=${location.pathname} cached=${getOrderedTweets().length} reqs=${likesGraphqlCount}`
        );
        const cutoff = getCutoff(acct);
        const maxScrolls = Math.max(1, Math.min(1000, Number(cfg.maxBgScrolls || 60)));
        const stopThreshold = Math.max(0, Number(cfg.stopConsecutive ?? 15));
        const flushBatchSize = Math.max(5, Math.min(200, Number(cfg.flushBatchSize || 30)));
        const settledSet = new Set(['archived', 'pending', 'deferred']);

        const evaluatedIds = new Set();
        const queuedOrPushedIds = new Set();
        const forceRetryIds = new Set();
        const reconciledStates = {};
        const pendingBuffer = [];
        const headAnchorCandidates = [];
        const failedErrorList = await fetchNasXErrors(cfg).catch(() => []);
        const failedErrorIds = new Set(
          failedErrorList.map((row) => String(row?.source_id || '').trim()).filter(Boolean)
        );
        let consecutiveSettled = 0;
        let stoppedByReconcile = false;
        let stoppedByCutoff = false;
        let totalSubmitted = 0;
        let totalAccepted = 0;
        let totalSkipped = 0;
        let totalUnresolvable = 0;
        let lastTaskId = '';

        const syncNewTweetsAndFlush = async (forceFinal = false) => {
          do {
            const freshTweets =
              !stoppedByReconcile && !stoppedByCutoff
                ? getLikesTweets().filter((t) => t && t.id && !evaluatedIds.has(t.id))
                : [];
            if (freshTweets.length > 0) {
              const needCheckIds = [];
              for (const tweet of freshTweets) {
                for (const mid of extractTweetManifestIds(tweet)) {
                  if (!(mid in reconciledStates)) needCheckIds.push(mid);
                }
              }
              if (needCheckIds.length > 0) {
                Object.assign(reconciledStates, await reconcileTweets(needCheckIds, cfg));
              }
              for (const tweet of freshTweets) {
                totalDiscovered += 1;
                if (headAnchorCandidates.length < MAX_ANCHORS) headAnchorCandidates.push(tweet);
                if (cutoff && tweet.id === cutoff) {
                  stoppedByCutoff = true;
                  evaluatedIds.add(tweet.id);
                  break;
                }
                const mids = extractTweetManifestIds(tweet);
                if (!mids.length) {
                  evaluatedIds.add(tweet.id);
                  continue;
                }
                const allArchived = mids.every((id) => reconciledStates[id] === 'archived');
                const hitsFailedRetry =
                  !allArchived &&
                  Number(tweet.usableDirectCount || 0) > 0 &&
                  mids.some((id) => failedErrorIds.has(id) && reconciledStates[id] !== 'archived' && reconciledStates[id] !== 'pending');
                const allSettled =
                  !hitsFailedRetry && mids.every((id) => settledSet.has(reconciledStates[id]));
                if (allSettled) {
                  consecutiveSettled += 1;
                } else {
                  consecutiveSettled = 0;
                  if (hitsFailedRetry) forceRetryIds.add(tweet.id);
                  if (!queuedOrPushedIds.has(tweet.id)) {
                    queuedOrPushedIds.add(tweet.id);
                    pendingBuffer.push(tweet);
                  }
                }
                evaluatedIds.add(tweet.id);
                if (stopThreshold > 0 && consecutiveSettled >= stopThreshold) {
                  stoppedByReconcile = true;
                  break;
                }
              }
            }

            while (
              (!forceFinal && pendingBuffer.length >= flushBatchSize) ||
              (forceFinal && pendingBuffer.length > 0)
            ) {
              const take = forceFinal
                ? pendingBuffer.splice(0, CHUNK_SIZE)
                : pendingBuffer.splice(0, flushBatchSize);
              const summary = await pushTweetsBatch(take, {
                sourceMode: 'bg',
                updateAnchors: false,
                account: acct,
                cfg,
                discovered: totalDiscovered,
                runId: '',
                force: take.some((t) => forceRetryIds.has(t.id)),
              });
              totalSubmitted += summary.submitted;
              totalAccepted += summary.accepted;
              totalSkipped += summary.skipped;
              totalUnresolvable += summary.unresolvable;
              if (summary.taskIds?.length) {
                lastTaskId = summary.taskIds[summary.taskIds.length - 1];
              }
              trimProcessedCache(
                likesOrder,
                likesMap,
                120,
                new Set(pendingBuffer.map((t) => t.id)),
                evaluatedIds
              );
            }
          } while (
            forceFinal &&
            (pendingBuffer.length > 0 ||
              (!stoppedByReconcile &&
                !stoppedByCutoff &&
                getLikesTweets().some((t) => t && t.id && !evaluatedIds.has(t.id))))
          );
        };

        let stableTicks = 0;
        for (let step = 0; step < maxScrolls; step += 1) {
          if (/\/i\/flow\/login|\/login/.test(location.pathname)) {
            throw new Error('X 跳转至登录页，账号会话已失效');
          }
          await syncNewTweetsAndFlush(false);
          if (stoppedByReconcile || stoppedByCutoff) break;

          const prevCount = getLikesTweets().length;
          const prevReqCount = likesGraphqlCount;
          const { moved, atBottom } = await scrollPageStep();
          await sleep(atBottom ? 1800 : 700);
          const curCount = getLikesTweets().length;
          const curReqCount = likesGraphqlCount;
          // 未滑到底部时处于单页内容区内部，不得累加静止次数以免提前中断翻页
          stableTicks =
            curCount === prevCount && curReqCount === prevReqCount && (atBottom || !moved)
              ? stableTicks + 1
              : 0;
          debugLog(
            'bg:scroll_step',
            `step=${step + 1}/${maxScrolls} prev=${prevCount} cur=${curCount} reqs=${prevReqCount}->${curReqCount} moved=${moved} atBottom=${atBottom} stable=${stableTicks}`
          );
          if (stableTicks >= 4) {
            debugLog('bg:scroll_idle_stop', `stableTicks=${stableTicks} cur=${curCount}`);
            break;
          }
        }

        await syncNewTweetsAndFlush(true);
        if (totalDiscovered === 0) {
          throw new Error('未拦截到 X /Likes 推文数据，请确认页面可访问且已登录');
        }

        if (totalSubmitted > 0 && headAnchorCandidates.length) {
          await gmSetAll({
            [STORAGE_KEYS.ANCHORS_PREFIX + acct]: nextAnchors(
              headAnchorCandidates,
              getAnchors(acct)
            ),
          });
          anchorUpdated = true;
        }

        if (totalSubmitted === 0) {
          await reportToNas(
            cfg,
            {
              source_mode: 'bg',
              run_id: bgRun.runId,
              account: acct,
              status: 'empty',
              discovered: totalDiscovered,
              message: `后台对账 ${totalDiscovered} 条点赞推文（连续已归档 ${consecutiveSettled}），无新增媒体`,
            },
            { strict: true }
          );
          await writeBgResult({
            runId: bgRun.runId,
            platform: 'x',
            status: 'ok',
            reason: 'no_new_items',
            itemCount: 0,
            anchorUpdated: false,
            finishedAt: new Date().toISOString(),
          });
          return;
        }

        await reportToNas(
          cfg,
          {
            source_mode: 'bg',
            run_id: bgRun.runId,
            account: acct,
            status: 'ok',
            discovered: totalDiscovered,
            item_count: totalAccepted,
            accepted: totalAccepted,
            submitted: totalSubmitted,
            skipped: totalSkipped,
            ...(lastTaskId ? { task_id: lastTaskId } : {}),
            message: `流式同步完成：共检查 ${totalDiscovered} 条，提交 ${totalSubmitted} 组（新增 ${totalAccepted}）`,
          },
          { strict: true }
        );
        debugLog(
          'bg:finish',
          `status=ok discovered=${totalDiscovered} submitted=${totalSubmitted} accepted=${totalAccepted} skipped=${totalSkipped}`
        );
        await writeBgResult({
          runId: bgRun.runId,
          platform: 'x',
          status: 'ok',
          reason: 'pushed',
          itemCount: totalAccepted,
          submitted: totalSubmitted,
          skipped: totalSkipped,
          unresolvable: totalUnresolvable,
          anchorUpdated,
          finishedAt: new Date().toISOString(),
        });
      } catch (err) {
        const msg = err?.message || String(err);
        debugLog('bg:error', msg, 'error');
        await reportToNas(cfg, {
          source_mode: 'bg',
          run_id: bgRun.runId,
          account: acct || accountScopeKey(),
          status: 'error',
          discovered: totalDiscovered || getLikesTweets().length,
          message: `后台同步失败：${msg}`,
        });
        await writeBgResult({
          runId: bgRun.runId,
          platform: 'x',
          status: 'failed',
          reason: msg,
          anchorUpdated,
          finishedAt: new Date().toISOString(),
        });
      } finally {
        await flushDebugLogs();
        // 先留足扩展存储同步时间，再在标签页内自关兜底，避免后台标签长期残留
        await sleep(1200);
        try { window.onbeforeunload = null; } catch {}
        try { pageWin.onbeforeunload = null; } catch {}
        try {
          if (typeof window.close === 'function') window.close();
        } catch {}
      }
      return;
    }

    // 前台工作台 UI
    if (document.getElementById("nas-x-workbench")) return;
    const host = document.createElement('div');
    host.id = 'nas-x-workbench';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>
/* BEGIN GENERATED WORKBENCH STYLES */
:host {
  color-scheme: light dark;
  --ui-font: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  --ui-mono: "SFMono-Regular", Consolas, ui-monospace, monospace;
  --ui-text: 0.875rem;
  --ui-caption: 0.75rem;
  --ui-space-1: 4px;
  --ui-space-2: 8px;
  --ui-space-3: 12px;
  --ui-space-4: 16px;
  --ui-control: 36px;
  --ui-icon: 17px;
  --ui-radius: 6px;
  --ui-panel-radius: 9px;
  --ui-duration: 140ms;
  --ui-canvas: #f4f6f2;
  --ui-surface: #ffffff;
  --ui-subtle: #edf1ec;
  --ui-text-color: #1b2826;
  --ui-muted: #4f625b;
  --ui-border: #d5ded7;
  --ui-control-border: #87988f;
  --ui-accent: #006b5d;
  --ui-accent-fill: #086459;
  --ui-accent-hover: #075349;
  --ui-on-accent: #ffffff;
  --ui-accent-soft: #deefe8;
  --ui-danger: #a12233;
  --ui-danger-soft: #fcecef;
  --ui-success: #196744;
  --ui-success-soft: #e6f4e9;
  --ui-warning: #835007;
  --ui-warning-soft: #fff1d7;
  --ui-info: #285e95;
  --ui-info-soft: #e9f2fa;
  --ui-focus: #007e70;
  --ui-overlay: #111d1bb0;
  --ui-shadow: 0 12px 40px #172e2729;
}

@media (prefers-color-scheme: dark) {
  :host {
    color-scheme: dark;
    --ui-canvas: #121917;
    --ui-surface: #1b2522;
    --ui-subtle: #25322d;
    --ui-text-color: #edf5f0;
    --ui-muted: #b1c2b9;
    --ui-border: #384940;
    --ui-control-border: #74877d;
    --ui-accent: #78dac5;
    --ui-accent-fill: #86decb;
    --ui-accent-hover: #a7e9dc;
    --ui-on-accent: #102d24;
    --ui-accent-soft: #203b33;
    --ui-danger: #ffabb5;
    --ui-danger-soft: #462830;
    --ui-success: #92dbaf;
    --ui-success-soft: #243e31;
    --ui-warning: #f2cf88;
    --ui-warning-soft: #423823;
    --ui-info: #a7cef7;
    --ui-info-soft: #24364a;
    --ui-focus: #91e8d4;
    --ui-overlay: #020b09bd;
    --ui-shadow: 0 12px 40px #0007;
  }
}

@media (prefers-reduced-motion: reduce) {
  :host { --ui-duration: 0ms; }
}

:host {
  all: initial;
  display: block !important;
  position: static !important;
  transform: none !important;
  font: var(--ui-text)/1.5 var(--ui-font);
  color: var(--ui-text-color);
  --workbench-edge: clamp(10px, 2vw, 24px);
  --workbench-launch-height: 42px;
}
*, *::before, *::after { box-sizing: border-box; }
button, input, select { font: inherit; margin: 0; }
button {
  cursor: pointer;
  border: 1px solid var(--ui-border);
  background: var(--ui-surface);
  color: var(--ui-text-color);
  border-radius: var(--ui-radius);
  min-height: var(--ui-control);
  padding: 5px 9px;
  font-size: 0.8125rem;
  line-height: 1.35;
  font-weight: 590;
  transition: background-color var(--ui-duration);
}
button:hover:not(:disabled) { background: var(--ui-subtle); border-color: var(--ui-control-border); }
button:disabled { opacity: .52; cursor: not-allowed; }
button.primary, button.accent, button.launch {
  color: var(--ui-on-accent);
  background: var(--ui-accent-fill);
  border-color: var(--ui-accent-fill);
}
button.primary:hover:not(:disabled), button.accent:hover:not(:disabled), button.launch:hover:not(:disabled) {
  background: var(--ui-accent-hover);
}
button.quiet { background: transparent; color: var(--ui-accent); border-color: transparent; }
input, select {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--ui-control-border);
  border-radius: var(--ui-radius);
  background: var(--ui-surface);
  color: var(--ui-text-color);
  padding: 6px 8px;
  accent-color: var(--ui-accent);
}
input[type="checkbox"] { width: 16px; min-height: 16px; flex: none; }
:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }

.launch, .panel { position: fixed; z-index: 2147483646; }
:host(#nas-x-workbench) :is(.launch, .panel) { inset-inline-end: var(--workbench-edge); }
:host(#nas-xhs-workbench) :is(.launch, .panel) { inset-inline-start: var(--workbench-edge); }
button.launch {
  inset-block-end: max(var(--workbench-edge), env(safe-area-inset-bottom));
  block-size: var(--workbench-launch-height);
  padding-inline: 12px;
  box-shadow: var(--ui-shadow);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.launch.pill-done { background: var(--ui-success); color: var(--ui-surface); }
.panel {
  inset-block-end: calc(max(var(--workbench-edge), env(safe-area-inset-bottom)) + var(--workbench-launch-height) + 8px);
  width: min(470px, calc(100vw - 2 * var(--workbench-edge)));
  max-height: calc(100vh - 2 * var(--workbench-edge) - 56px);
  max-height: calc(100dvh - 2 * var(--workbench-edge) - 56px);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-panel-radius);
  background: var(--ui-canvas);
  box-shadow: var(--ui-shadow);
  overflow: auto;
  overscroll-behavior: contain;
  scroll-padding-block-start: 150px;
  container-type: inline-size;
}
.hidden { display: none !important; }
header {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  border-block-end: 1px solid var(--ui-border);
  background: var(--ui-surface);
}
.header-main { padding: 10px 12px 5px; }
.brand { color: var(--ui-accent); font-size: var(--ui-caption); font-weight: 750; }
h2, h3, p { margin: 0; }
h2 { font-size: 1rem; }
h3 { font-size: var(--ui-text); }
small, .muted { color: var(--ui-muted); font-size: var(--ui-caption); }
.section-links { display: flex; flex-wrap: wrap; gap: 3px; padding: 3px 8px; }
.section-links button { min-height: 28px; padding-inline: 8px; }
.body { padding: var(--ui-space-2); display: grid; gap: var(--ui-space-2); }
.box {
  display: grid;
  min-width: 0;
  gap: var(--ui-space-2);
  padding: var(--ui-space-3);
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-panel-radius);
  overflow-wrap: anywhere;
}
.row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.spread { justify-content: space-between; }
.grow { flex: 1 1 auto; min-width: 0; }
.row > input.grow { flex-basis: 120px; }
.row > label.grow { flex: 1 1 100px; }
.tabs { display: flex; gap: 4px; padding: 3px; border-radius: var(--ui-radius); background: var(--ui-subtle); }
.tabs button { flex: 1; }
.tabs button.active {
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
  border-color: var(--ui-accent);
}
.cut, .err-prog {
  background: var(--ui-subtle);
  border-radius: var(--ui-radius);
  padding: 7px 8px;
  color: var(--ui-muted);
  font-size: var(--ui-caption);
}
.err-prog { background: var(--ui-warning-soft); color: var(--ui-warning); }
.err-prog.done { background: var(--ui-success-soft); color: var(--ui-success); }
.err-prog.idle { background: var(--ui-subtle); color: var(--ui-muted); }
.list { max-height: 280px; overflow: auto; }
.list:empty { display: none; }
.item, .note { border-block-start: 1px solid var(--ui-border); padding-block: 8px; }
.item { display: grid; gap: 4px; }
.note { display: flex; align-items: center; gap: 7px; }
.cover { width: 44px; aspect-ratio: 4 / 5; object-fit: cover; border-radius: var(--ui-radius); background: var(--ui-subtle); }
.title { font-size: var(--ui-text); overflow-wrap: anywhere; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; margin-block-start: 4px; }
.badge, .err-badge, .tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--ui-radius);
  font-size: var(--ui-caption);
  font-weight: 650;
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
}
.badge.ok, .err-badge.ready { background: var(--ui-success-soft); color: var(--ui-success); }
.badge.warn, .err-badge.wait { background: var(--ui-warning-soft); color: var(--ui-warning); }
.err-badge.pending { background: var(--ui-info-soft); color: var(--ui-info); }
#status {
  max-height: 5.6em;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 6px 9px;
  margin: 4px 8px 8px;
  background: var(--ui-subtle);
  color: var(--ui-muted);
  border-radius: var(--ui-radius);
  font-size: var(--ui-caption);
}
#status.error { background: var(--ui-danger-soft); color: var(--ui-danger); }
label.field, details label { display: grid; gap: 4px; color: var(--ui-muted); font-size: var(--ui-caption); }
details > :not(summary) { margin-block-start: 9px; }
label.inline { display: flex; align-items: start; gap: 6px; }
summary { cursor: pointer; color: var(--ui-accent); font-weight: 650; }
progress { width: calc(100% - 16px); margin: 0 8px 6px; height: 5px; accent-color: var(--ui-accent); }
a { color: var(--ui-accent); text-underline-offset: 2px; }

@container (max-width: 360px) {
  .row > label.grow { flex-basis: min(120px, 100%); }
  .header-main { padding-inline: 10px; }
}

.panel, button.launch { font-family: var(--ui-font); direction: ltr; }
.panel :is(h2, h3) { overflow-wrap: anywhere; }
@media (max-height: 480px) {
  .panel header { position: relative; }
}
/* END GENERATED WORKBENCH STYLES */
</style>
<button class="launch" aria-expanded="false" aria-controls="workbench-panel">X · NAS 工作台 <span id="pill" class="badge">0</span></button>
<section class="panel hidden" id="workbench-panel" aria-labelledby="workbench-title">
<header>
  <div class="row spread header-main">
    <div><div class="brand">NAS Download</div><h2 id="workbench-title">X浏览器工作台</h2><small id="page-hint"></small></div>
    <button class="quiet" id="close" aria-label="关闭工作台">关闭</button>
  </div>
  <nav class="section-links" aria-label="工作台分区"><button class="quiet" data-section="collect">增量采集</button><button class="quiet" data-section="capture">已捕获</button><button class="quiet" data-section="failures">失败恢复</button><button class="quiet" data-section="configuration">设置</button></nav>
  <div id="status" role="status">就绪：打开点赞页 (/i/history/likes) 或推文详情页即可自动捕获高清直链。</div>
</header>
<div class="body">
  <section class="box" id="collect" tabindex="-1">
    <div class="row spread"><h3>增量采集</h3><small id="acct-label"></small></div>
    <div class="cut" id="anchor-box"></div>
    <div class="cut">
      <div class="row spread"><span>手动截止推文（不包含）</span><button class="quiet" id="clear-cutoff">清除</button></div>
      <div id="cutoff-label" class="muted" style="margin:4px 0 6px"></div>
      <div class="row"><input id="cutoff-input" aria-label="手动截止推文链接或 ID" class="grow" placeholder="粘贴 /status/推文ID 作为截止边界"><button id="save-cutoff">保存截止</button></div>
    </div>
    <div class="row">
      <button id="scroll-load" class="grow">自动向下加载</button>
      <button id="stop-scroll" class="hidden">停止滚动</button>
      <button id="push-likes" class="accent grow">发送增量给 NAS</button>
    </div>
    <div class="row">
      <button id="push-baseline-loaded" class="grow">已捕获导入基线</button>
      <button id="scroll-baseline" class="grow">边滚边导基线（不下载）</button>
    </div>
    <div class="row">
      <button id="bg-run-now" class="grow">测试后台静默运行（忽略今日锁）</button>
    </div>
  </section>
  <section class="box" id="capture" tabindex="-1">
    <div class="row spread"><h3>已捕获推文</h3><small id="list-summary"></small></div>
    <div id="tweet-list" class="list"></div>
  </section>
  <section class="box" id="failures" tabindex="-1">
    <div class="row spread"><h3>失败恢复</h3><button id="sync-x-errors" class="quiet">同步 NAS 错误列表</button></div>
    <label class="row muted"><input id="cfg-auto-retry-error" type="checkbox" style="width:auto">打开失败推文页时自动直推 NAS</label>
    <div class="muted" id="x-error-summary"></div>
    <div id="x-error-list" class="list"></div>
  </section>

  <section class="box hidden" id="diagnostics" tabindex="-1">
    <div class="row spread">
      <h3>调试诊断</h3>
      <div class="row">
        <button id="refresh-debug-log" class="quiet">刷新</button>
        <button id="copy-debug-log" class="quiet">复制报告</button>
        <button id="clear-debug-log" class="quiet">清空</button>
      </div>
    </div>
    <div class="muted" id="debug-summary"></div>
    <pre id="debug-log" class="cut" style="max-height:220px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--ui-mono);margin:0"></pre>
  </section>

  <details class="box" id="configuration">
    <summary>采集与每日后台设置</summary>
    <p class="muted">请在脚本管理器的扩展面板配置 NAS 连接与推送令牌。</p>
    <div class="row">
      <label class="field grow">最大手动滚动<input id="cfg-max-scroll" type="number" min="1" max="1000"></label>
      <label class="field grow">后台最大滚动<input id="cfg-bg-scroll" type="number" min="1" max="1000"></label>
    </div>
    <div class="row">
      <label class="field grow">连续已归档早停数（0=全量）<input id="cfg-stop-consecutive" type="number" min="0" max="500"></label>
    </div>
    <label class="field">后台赞过页目标网址<input id="cfg-bg-url" placeholder="https://x.com/i/history/likes"></label>
    <div class="row spread"><label class="row"><input id="cfg-bg-enabled" type="checkbox" style="width:auto">启用每日一次后台自动检查</label><button id="clear-daily-lock" class="quiet">重置今日锁</button></div>
    <label class="row"><input id="cfg-debug-mode" type="checkbox" style="width:auto">启用调试模式（记录前后台详细诊断日志）</label>
    <div class="row">
      <button id="save-cfg" class="primary grow">保存设置</button>
      <button id="test-conn" class="grow">测试推送连通性</button>
    </div>
  </details>
</div></section>`;
    document.body.append(host);

    const $ = (sel) => shadow.querySelector(sel);
    let cfg = loadConfig();
    let scrolling = false;
    let busy = false;
    let errorCache = Array.isArray(GM_getValue(STORAGE_KEYS.ERROR_CACHE, []))
      ? GM_getValue(STORAGE_KEYS.ERROR_CACHE, [])
      : [];
    const autoSubmittedXIds = new Set();

    const setStatus = (msg, isError = false) => {
      $('#status').textContent = msg;
      $('#status').classList.toggle('error', isError);
    };

    const refreshView = () => {
      const acct = accountScopeKey();
      const ordered = getOrderedTweets();
      const cutoff = getCutoff(acct);
      const daily = GM_getValue(STORAGE_KEYS.DAILY_STATE, {});
      const stopThresholdView = Math.max(0, Number(cfg.stopConsecutive ?? 15));
      $('#pill').textContent = String(ordered.length);
      $('#acct-label').textContent = `账号区：${acct}`;
      $('#page-hint').textContent = isLikesPagePath(location.pathname)
        ? '当前位于点赞列表 · 自动捕获原图与 MP4'
        : `当前页面 ${ordered.length} 条已缓存 · 无需 Cookie`;
      $('#cutoff-label').textContent = cutoff ? `已设置截止 ID：${cutoff}` : '未设置手动截止';
      $('#anchor-box').innerHTML = `
        <div class="row spread"><strong>服务端 ID 实时对账</strong><span class="badge ok">${
          stopThresholdView > 0 ? `连续 ${stopThresholdView} 条已归档早停` : '全量不早停'
        }</span></div>
        <div class="muted" style="margin-top:4px">无需本地锚点断点，自动对照 NAS 已归档与基线库去重</div>
        <div class="muted" style="margin-top:4px">今日自动定时锁：${daily.lastSuccessDate || '今日尚未完成'}</div>
      `;

      const manifests = flattenDirectManifestItems(ordered);
      $('#list-summary').textContent = `推文 ${ordered.length} · 可下直链组 ${manifests.manifests.length} · 纯文 ${manifests.textOnlySkipped}`;
      const listEl = $('#tweet-list');
      listEl.replaceChildren();
      for (const item of ordered.slice(0, 60)) {
        const div = document.createElement('div');
        div.className = 'item';
        const flat = flattenDirectManifestItems([item]);
        const quoteBadge = item.quotedTweetId
          ? `<span class="badge warn">含引用 #${item.quotedTweetId}</span>`
          : '';
        div.innerHTML = `
          <div class="row spread"><strong>@${item.outerAuthor || 'unknown'} · ${item.id}</strong>${quoteBadge}</div>
          <div class="muted">${item.textPreview || '（无文字）'}</div>
          <div class="row spread">
            <span class="muted">归档组 ${flat.manifests.length} · 直链 ${item.usableDirectCount}/${item.attachmentCount}</span>
            <div class="row">
              <button data-act="cutoff">设为截止</button>
              <button data-act="push" class="primary">单条直推</button>
            </div>
          </div>
        `;
        div.querySelector('[data-act="cutoff"]').onclick = async () => {
          await gmSetAll({ [STORAGE_KEYS.CUTOFF_PREFIX + acct]: item.id });
          refreshView();
          setStatus(`已保存手动截止推文：${item.id}（不包含它）。`);
        };
        div.querySelector('[data-act="push"]').onclick = async () => {
          if (busy) return;
          busy = true;
          try {
            const res = await pushTweetsBatch([item], {
              sourceMode: 'single',
              updateAnchors: false,
              account: acct,
              cfg,
              onProgress: (m) => setStatus(m),
            });
            setStatus(`单条推送完成：清单 ${res.submitted} · 新增 ${res.accepted} · 跳过 ${res.skipped}`);
          } catch (e) {
            setStatus(e.message || String(e), true);
          } finally {
            busy = false;
            refreshView();
          }
        };
        listEl.append(div);
      }

      const errRows = Array.isArray(errorCache) ? errorCache : [];
      $('#x-error-summary').textContent = errRows.length
        ? `已同步 ${errRows.length} 条失败推文（点开详情页自动直抓推送）`
        : '点击右上角同步 NAS 失败列表';
      const errListEl = $('#x-error-list');
      errListEl.replaceChildren();
      for (const errRow of errRows.slice(0, 60)) {
        const sid = String(errRow?.source_id || '').trim();
        if (!sid) continue;
        const itemUrl = errRow.url || `https://x.com/i/web/status/${sid}`;
        const rowDiv = document.createElement('div');
        rowDiv.className = 'item';
        const head = document.createElement('div');
        head.className = 'row spread';
        const strong = document.createElement('strong');
        strong.textContent = `${errRow.author ? '@' + errRow.author + ' · ' : ''}${sid}`;
        head.append(strong);
        const desc = document.createElement('div');
        desc.className = 'muted';
        desc.textContent = errRow.error || '未能下载媒体';
        const btnRow = document.createElement('div');
        btnRow.className = 'row';
        const openLink = document.createElement('a');
        openLink.href = itemUrl;
        openLink.target = '_blank';
        openLink.rel = 'noopener noreferrer';
        openLink.textContent = '打开推文';
        openLink.style.fontSize = '12px';
        openLink.style.marginRight = 'auto';
        const dismissBtn = document.createElement('button');
        dismissBtn.textContent = '忽略';
        dismissBtn.disabled = busy;
        dismissBtn.onclick = async () => {
          if (busy) return;
          busy = true;
          try {
            await dismissNasXError(cfg, sid);
            errorCache = errorCache.filter((x) => String(x?.source_id || '') !== sid);
            await gmSetAll({ [STORAGE_KEYS.ERROR_CACHE]: errorCache });
            setStatus(`已忽略失败推文 ${sid}。`);
          } catch (e) {
            setStatus(e.message || String(e), true);
          } finally {
            busy = false;
            refreshView();
          }
        };
        btnRow.append(openLink, dismissBtn);
        rowDiv.append(head, desc, btnRow);
        errListEl.append(rowDiv);
      }

      const showDiag = Boolean(cfg.debugMode);
      $('#diagnostics').classList.toggle('hidden', !showDiag);
      if (showDiag) {
        const logs = readDebugLogs();
        $('#debug-summary').textContent = `已记录 ${logs.length} 条脱敏日志（前后台共享，上限 ${MAX_DEBUG_LOGS} 条）`;
        $('#debug-log').textContent = logs.length
          ? logs
              .slice()
              .reverse()
              .map((row) => `[${row.ts || ''}] [${row.source || 'fg'}/${row.level || 'info'}] ${row.event || ''}${row.detail ? `: ${row.detail}` : ''}`)
              .join('\n')
          : '暂无调试日志。刷新点赞页或执行自动加载/后台测试后将自动记录。';
      }
    };

    const hydrateSettingsForm = () => {
      cfg = loadConfig();
      $('#cfg-max-scroll').value = cfg.maxScrolls;
      $('#cfg-bg-scroll').value = cfg.maxBgScrolls;
      $('#cfg-stop-consecutive').value = cfg.stopConsecutive ?? 15;
      $('#cfg-bg-url').value = cfg.bgTargetUrl;
      $('#cfg-bg-enabled').checked = cfg.dailyBgEnabled !== false;
      $('#cfg-auto-retry-error').checked = cfg.autoRetryErrorDetail !== false;
      $('#cfg-debug-mode').checked = Boolean(cfg.debugMode);
    };

    const setPanelOpen = (open) => {
      $('.panel').classList.toggle('hidden', !open);
      $('.launch').setAttribute('aria-expanded', String(open));
      (open ? $('#close') : $('.launch')).focus();
    };
    $('.panel').addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        setPanelOpen(false);
      }
    });
    shadow.querySelectorAll('[data-section]').forEach(button => {
      button.onclick = () => {
        const target = $('#' + button.dataset.section);
        if (target.matches('details')) target.open = true;
        (target.querySelector('summary') || target).focus({ preventScroll: true });
        $('.panel').scrollTop += target.getBoundingClientRect().top -
          $('.panel header').getBoundingClientRect().bottom - 8;
      };
    });
    $('.launch').onclick = () => {
      setPanelOpen($('.panel').classList.contains('hidden'));
      hydrateSettingsForm();
      refreshView();
    };
    $('#close').onclick = () => setPanelOpen(false);
    $('#save-cutoff').onclick = async () => {
      const id = tweetIdFromUrl($('#cutoff-input').value.trim());
      if (!id) return setStatus('请输入有效的 X 推文链接或数字 ID。', true);
      await gmSetAll({ [STORAGE_KEYS.CUTOFF_PREFIX + accountScopeKey()]: id });
      refreshView();
      setStatus(`已保存手动截止：${id}`);
    };
    $('#clear-cutoff').onclick = async () => {
      await gmSetAll({ [STORAGE_KEYS.CUTOFF_PREFIX + accountScopeKey()]: '' });
      refreshView();
      setStatus('已清除手动截止。');
    };

    $('#scroll-load').onclick = async () => {
      if (scrolling || busy) return;
      scrolling = true;
      $('#stop-scroll').classList.remove('hidden');
      cfg = loadConfig();
      const acct = accountScopeKey();
      const cutoff = getCutoff(acct);
      const stopThreshold = Math.max(0, Number(cfg.stopConsecutive ?? 15));
      const maxManualScrolls = Math.max(1, Math.min(1000, Number(cfg.maxScrolls || 60)));
      const statesCache = {};
      let idle = 0;
      try {
        debugLog(
          'fg:scroll_start',
          `path=${location.pathname} initial=${getLikesTweets().length} maxScrolls=${maxManualScrolls} stop=${stopThreshold}`
        );
        for (let step = 0; step < maxManualScrolls && scrolling; step += 1) {
          const ordered = getLikesTweets();
          if (cutoff && ordered.some((t) => t.id === cutoff)) {
            debugLog('fg:scroll_stop', `reason=cutoff cached=${ordered.length}`);
            setStatus(`已滚动命中手动截止位置，共缓存 ${ordered.length} 条。`);
            break;
          }
          let statusExtra = '';
          if (cfg.token && ordered.length > 0 && stopThreshold > 0) {
            const needIds = [];
            for (const t of ordered) {
              for (const mid of extractTweetManifestIds(t)) {
                if (!(mid in statesCache)) needIds.push(mid);
              }
            }
            if (needIds.length > 0) {
              Object.assign(statesCache, await reconcileTweets(needIds, cfg));
            }
            const evalRes = evaluateReconcileStop(ordered, statesCache, stopThreshold);
            statusExtra = ` · 待推 ${evalRes.toPush.length} · 连续已归档 ${evalRes.consecutiveSettled}/${stopThreshold}`;
            if (evalRes.shouldStop) {
              debugLog(
                'fg:scroll_stop',
                `reason=reconcile_early_stop consecutive=${evalRes.consecutiveSettled}/${stopThreshold} cached=${ordered.length}`
              );
              setStatus(`已命中连续 ${stopThreshold} 条 NAS 已归档记录，停止加载（共 ${ordered.length} 条）。`);
              break;
            }
          }
          const before = ordered.length;
          const prevReq = likesGraphqlCount;
          const { moved, atBottom } = await scrollPageStep();
          await sleep(atBottom ? 1600 : 700);
          const after = getLikesTweets().length;
          idle = after === before && likesGraphqlCount === prevReq && (atBottom || !moved) ? idle + 1 : 0;
          debugLog(
            'fg:scroll_step',
            `step=${step + 1} before=${before} after=${after} reqs=${prevReq}->${likesGraphqlCount} moved=${moved} atBottom=${atBottom} idle=${idle}`
          );
          setStatus(`正在加载点赞列表…第 ${step + 1} 次滚动，已捕获 ${after} 条推文${statusExtra}`);
          refreshView();
          if (idle >= 5) {
            debugLog('fg:scroll_stop', `reason=idle idle=${idle} cached=${after}`);
            setStatus(`连续多次无新增推文，停止自动加载（共 ${after} 条${statusExtra}）。`);
            break;
          }
        }
      } catch (e) {
        debugLog('fg:scroll_error', e?.message || String(e), 'error');
        setStatus(e.message || String(e), true);
      } finally {
        scrolling = false;
        $('#stop-scroll').classList.add('hidden');
        refreshView();
      }
    };
    $('#stop-scroll').onclick = () => { scrolling = false; };

    $('#push-likes').onclick = async () => {
      if (busy) return;
      busy = true;
      try {
        cfg = loadConfig();
        const acct = accountScopeKey();
        const ordered = getLikesTweets();
        if (!ordered.length) throw new Error('暂未捕获到点赞推文，请先在点赞页滚动加载。');
        const cutoff = getCutoff(acct);
        const cutoffIdx = cutoff ? ordered.findIndex((it) => it.id === cutoff) : -1;
        const scoped = cutoffIdx >= 0 ? ordered.slice(0, cutoffIdx) : ordered;
        const checkIds = [];
        for (const t of scoped) {
          for (const mid of extractTweetManifestIds(t)) checkIds.push(mid);
        }
        const states = await reconcileTweets(checkIds, cfg);
        const evalRes = evaluateReconcileStop(scoped, states, 0);
        const toPush = evalRes.toPush;
        if (!toPush.length) {
          debugLog('fg:push_empty', `scoped=${scoped.length} checkIds=${checkIds.length}`);
          await reportToNas(cfg, {
            source_mode: 'workbench',
            account: acct,
            status: 'empty',
            discovered: scoped.length,
            message: `工作台与 NAS 对账 ${scoped.length} 条点赞推文，无新增待下载内容`,
          });
          return setStatus(`对账完成（共 ${scoped.length} 条），没有需要下载的新推文。`);
        }
        const res = await pushTweetsBatch(toPush, {
          sourceMode: 'workbench',
          updateAnchors: true,
          account: acct,
          cfg,
          discovered: scoped.length,
          onProgress: (m) => setStatus(m),
        });
        if (scoped.length) {
          await gmSetAll({
            [STORAGE_KEYS.ANCHORS_PREFIX + acct]: nextAnchors(scoped, getAnchors(acct)),
          });
        }
        debugLog(
          'fg:push_result',
          `scoped=${scoped.length} toPush=${toPush.length} submitted=${res.submitted} accepted=${res.accepted} skipped=${res.skipped}`
        );
        setStatus(
          `发送成功！对账 ${scoped.length} 条 → 待推 ${toPush.length} 条 · 清单 ${res.submitted} 组 · NAS 接收 ${res.accepted} · 重复跳过 ${res.skipped} · 异常直链 ${res.unresolvable}`
        );
      } catch (e) {
        debugLog('fg:push_error', e?.message || String(e), 'error');
        setStatus(e.message || String(e), true);
      } finally {
        busy = false;
        refreshView();
      }
    };

    const collectAllTweetIdsFromItems = (list) => {
      const ids = [];
      for (const t of list) {
        if (t?.id) ids.push(String(t.id));
        if (t?.outerTweetId) ids.push(String(t.outerTweetId));
        if (t?.quotedTweetId) ids.push(String(t.quotedTweetId));
        if (t?.retweetedTweetId) ids.push(String(t.retweetedTweetId));
        for (const mid of extractTweetManifestIds(t)) ids.push(mid);
      }
      return [...new Set(ids.filter((x) => /^\d{1,30}$/.test(x)))];
    };

    $('#push-baseline-loaded').onclick = async () => {
      if (busy || scrolling) return;
      busy = true;
      try {
        cfg = loadConfig();
        const ordered = getOrderedTweets();
        const ids = collectAllTweetIdsFromItems(ordered);
        if (!ids.length) throw new Error('暂未捕获到推文 ID，请先在点赞页滚动加载。');
        const res = await pushBaselineIds(ids, {
          account: accountScopeKey(),
          sourceMode: 'workbench',
          cfg,
          onProgress: (m) => setStatus(m),
        });
        setStatus(
          `基线导入完成！提交 ${res.submitted} 条 ID · 新增 ${res.added} · 已存在 ${res.existing} · 累计基线 ${res.baselineTotal} 条`
        );
      } catch (e) {
        setStatus(e.message || String(e), true);
      } finally {
        busy = false;
        refreshView();
      }
    };

    $('#scroll-baseline').onclick = async () => {
      if (scrolling || busy) return;
      cfg = loadConfig();
      if (!cfg.token) return setStatus(NAS_SETUP_HINT, true);
      scrolling = true;
      busy = true;
      $('#stop-scroll').classList.remove('hidden');
      const acct = accountScopeKey();
      const sentBaselineIds = new Set();
      const processedTweetIds = new Set();
      let totalAdded = 0;
      let totalSubmitted = 0;
      let latestTotal = 0;
      let idle = 0;
      try {
        for (let step = 0; step < Number(cfg.maxScrolls || 60) && scrolling; step += 1) {
          const current = getLikesTweets();
          const freshIds = collectAllTweetIdsFromItems(current).filter((id) => !sentBaselineIds.has(id));
          if (freshIds.length > 0) {
            const res = await pushBaselineIds(freshIds, {
              account: acct,
              sourceMode: 'workbench',
              cfg,
            });
            for (const id of freshIds) sentBaselineIds.add(id);
            for (const t of current) {
              if (t?.id) processedTweetIds.add(t.id);
            }
            totalSubmitted += res.submitted;
            totalAdded += res.added;
            latestTotal = res.baselineTotal;
            trimProcessedCache(likesOrder, likesMap, 120, null, processedTweetIds);
          }
          const before = getLikesTweets().length;
          const prevReq = likesGraphqlCount;
          const { moved, atBottom } = await scrollPageStep();
          await sleep(atBottom ? 1600 : 700);
          const after = getLikesTweets().length;
          idle = after === before && likesGraphqlCount === prevReq && (atBottom || !moved) ? idle + 1 : 0;
          setStatus(
            `正在导入基线…第 ${step + 1} 次滚动 · 累计提交 ${totalSubmitted} · 新增 ${totalAdded} · 总基线 ${latestTotal}`
          );
          refreshView();
          if (idle >= 5) break;
        }
        while (true) {
          const tailIds = collectAllTweetIdsFromItems(getLikesTweets()).filter((id) => !sentBaselineIds.has(id));
          if (!tailIds.length) break;
          const res = await pushBaselineIds(tailIds, {
            account: acct,
            sourceMode: 'workbench',
            cfg,
          });
          for (const id of tailIds) sentBaselineIds.add(id);
          totalSubmitted += res.submitted;
          totalAdded += res.added;
          latestTotal = res.baselineTotal;
        }
        setStatus(
          `边滚边导基线结束！共提交 ${totalSubmitted} 条唯一 ID · 新增 ${totalAdded} · 当前总基线 ${latestTotal} 条`
        );
      } catch (e) {
        setStatus(e.message || String(e), true);
      } finally {
        scrolling = false;
        busy = false;
        $('#stop-scroll').classList.add('hidden');
        refreshView();
      }
    };

    $('#bg-run-now').onclick = async () => {
      if (busy) return;
      cfg = loadConfig();
      const targetUrl = String(cfg.bgTargetUrl || 'https://x.com/i/history/likes').split('#')[0];
      if (!targetUrl) return setStatus('请先在设置中填写后台赞过页目标网址。', true);
      busy = true;
      const runId = `x_manual_${Date.now()}`;
      const tabUrl = `${targetUrl}#nas_bg_run=${encodeURIComponent(runId)}&nas_bg_ignore_lock=1`;
      setStatus(`正在打开后台静默标签页执行一次采集 (${runId})…`);
      let tab = null;
      try {
        const bgLimit = Math.max(1, Math.min(1000, Number(cfg.maxBgScrolls || 60)));
        const timeoutMs = Math.max(180000, bgLimit * 2500 + 120000);
        const result = await awaitBgResult({
          cfg,
          storageKey: STORAGE_KEYS.BG_RESULT,
          runId,
          timeoutMs,
          timeoutMessage: `后台标签页超时（${Math.round(timeoutMs / 1000)} 秒）未返回回执`,
          openTab: () => {
            tab = GM_openInTab(tabUrl, { active: false, insert: true, setParent: true });
            return tab;
          },
        });
        setStatus(
          `后台运行结束：${result.status} (${result.reason || ''}) · 已接收 ${result.itemCount || 0}`,
          result.status !== 'ok'
        );
        debugLog(
          'fg:bg_run_result',
          `runId=${runId} status=${result.status} reason=${result.reason || ''} itemCount=${result.itemCount || 0}`
        );
      } catch (e) {
        debugLog('fg:bg_run_error', `runId=${runId} error=${e?.message || e}`, 'error');
        setStatus(e.message || String(e), true);
      } finally {
        const closeTabSafe = () => {
          try { tab?.close?.(); } catch {}
        };
        closeTabSafe();
        setTimeout(closeTabSafe, 500);
        busy = false;
        refreshView();
      }
    };

    $('#save-cfg').onclick = async () => {
      await savePreferences({
        maxScrolls: Math.max(1, Math.min(1000, Number($('#cfg-max-scroll').value || 60))),
        maxBgScrolls: Math.max(1, Math.min(1000, Number($('#cfg-bg-scroll').value || 60))),
        stopConsecutive: Math.max(0, Math.min(500, Number($('#cfg-stop-consecutive').value ?? 15))),
        bgTargetUrl: $('#cfg-bg-url').value.trim() || 'https://x.com/i/history/likes',
        dailyBgEnabled: $('#cfg-bg-enabled').checked,
        autoRetryErrorDetail: $('#cfg-auto-retry-error').checked,
        debugMode: $('#cfg-debug-mode').checked,
      });
      cfg = loadConfig();
      if (cfg.debugMode) debugLog('config:saved', `path=${location.pathname}`);
      refreshView();
      setStatus('采集与每日后台设置已保存。');
    };

    $('#cfg-debug-mode').onchange = async () => {
      const enabled = $('#cfg-debug-mode').checked;
      await savePreferences({ debugMode: enabled });
      cfg = loadConfig();
      if (enabled) debugLog('debug:enabled', `path=${location.pathname} cached=${getOrderedTweets().length}`);
      refreshView();
      setStatus(enabled ? '已启用调试模式，后续请求与后台运行将自动记录脱敏日志。' : '已关闭调试模式。');
    };

    $('#refresh-debug-log').onclick = () => {
      refreshView();
      setStatus('已刷新调试诊断日志。');
    };

    $('#clear-debug-log').onclick = async () => {
      writeDebugLogsSync([]);
      await gmSetAll({ [STORAGE_KEYS.DEBUG_LOG]: [] });
      refreshView();
      setStatus('已清空调试诊断日志。');
    };

    $('#copy-debug-log').onclick = async () => {
      cfg = loadConfig();
      const report = formatDebugReport({
        logs: readDebugLogs(),
        config: cfg,
        dailyState: GM_getValue(STORAGE_KEYS.DAILY_STATE, {}),
        pathname: location.pathname,
        capturedCount: getOrderedTweets().length,
      });
      try {
        await navigator.clipboard.writeText(report);
        setStatus('已复制脱敏诊断报告到剪贴板。');
      } catch {
        setStatus('剪贴板写入受限，请直接全选诊断框内容复制。', true);
      }
    };

    $('#clear-daily-lock').onclick = async () => {
      await gmSetAll({ [STORAGE_KEYS.DAILY_STATE]: {} });
      refreshView();
      setStatus('已重置今日定时运行锁。');
    };

    $('#test-conn').onclick = async () => {
      cfg = loadConfig();
      if (!cfg.token) return setStatus(NAS_SETUP_HINT, true);
      try {
        await postToNas(endpoint(cfg.host, cfg.port, '/api/browser-push/report'), cfg.token, {
          platform: 'x',
          source_mode: 'workbench',
          account: accountScopeKey(),
          status: 'ok',
          discovered: 0,
          message: 'X 工作台手动连通性测试通过',
        });
        setStatus('连通性测试通过！NAS 控制台的「浏览器推送」面板已收到记录。');
      } catch (e) {
        setStatus(e.message || String(e), true);
      }
    };

    const checkAutoRetryDetailTweet = async () => {
      cfg = loadConfig();
      if (cfg.autoRetryErrorDetail === false || !cfg.token) return;
      const statusMatch = location.pathname.match(/^\/(?:[^/]+\/)?status\/(\d{1,30})(?:[/?#]|$)/);
      const curId = statusMatch?.[1] || '';
      if (!curId || autoSubmittedXIds.has(curId)) return;
      const latestCache = GM_getValue(STORAGE_KEYS.ERROR_CACHE, errorCache);
      if (Array.isArray(latestCache)) errorCache = latestCache;
      const isFailed = (Array.isArray(errorCache) ? errorCache : []).some(
        (row) => String(row?.source_id || '').trim() === curId
      );
      if (!isFailed) return;
      const candidate =
        getDetailTweets().find(
          (t) =>
            String(t?.id || '') === curId ||
            String(t?.quotedTweetId || '') === curId ||
            extractTweetManifestIds(t).includes(curId)
        ) || detailMap.get(curId);
      if (!candidate || Number(candidate.usableDirectCount || 0) <= 0) return;
      autoSubmittedXIds.add(curId);
      try {
        const res = await pushTweetsBatch([candidate], {
          sourceMode: 'error_retry',
          updateAnchors: false,
          account: accountScopeKey(),
          cfg,
          discovered: 1,
          force: true,
        });
        errorCache = (Array.isArray(errorCache) ? errorCache : []).filter(
          (x) => String(x?.source_id || '').trim() !== curId
        );
        await gmSetAll({ [STORAGE_KEYS.ERROR_CACHE]: errorCache });
        setStatus(
          `失败推文 ${curId} 已自动直推 NAS：清单 ${res.submitted} · 新增 ${res.accepted} · 跳过 ${res.skipped}`
        );
        refreshView();
      } catch (e) {
        autoSubmittedXIds.delete(curId);
        setStatus(`自动重推失败推文 ${curId} 出错：${e.message || e}`, true);
      }
    };

    $('#sync-x-errors').onclick = async () => {
      if (busy) return;
      busy = true;
      try {
        cfg = loadConfig();
        errorCache = await fetchNasXErrors(cfg);
        setStatus(`已同步 ${errorCache.length} 条 X 失败记录，点击任意一条打开详情页即可自动重推。`);
      } catch (e) {
        setStatus(e.message || String(e), true);
      } finally {
        busy = false;
        refreshView();
      }
    };

    $('#cfg-auto-retry-error').onchange = () => {
      savePreferences({ autoRetryErrorDetail: $('#cfg-auto-retry-error').checked }).catch(() => {});
    };

    onDetailIngestCallback = () => {
      checkAutoRetryDetailTweet().catch(() => {});
    };

    GM_registerMenuCommand('打开 X NAS 下载工作台', () => {
      setPanelOpen(true);
      hydrateSettingsForm();
      refreshView();
    });
    hydrateSettingsForm();
    refreshView();
    checkAutoRetryDetailTweet().catch(() => {});
    setInterval(() => {
      if (!host.isConnected && document.body) {
        document.body.append(host);
      }
      if (isLikesPagePath(location.pathname) && location.pathname !== activeLikesPath) {
        debugLog('cache:reset_path_change', `${activeLikesPath || '(empty)'} -> ${location.pathname} prevCount=${likesOrder.length}`);
        resetLikesCache(location.pathname);
      }
      checkAutoRetryDetailTweet().catch(() => {});
      if (!$('.panel').classList.contains('hidden')) refreshView();
      else $('#pill').textContent = String(getOrderedTweets().length);
    }, 2000);
  });
})();
