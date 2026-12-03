import { useEffect, useState } from "react";
import { Plus, ArrowRight, X as Close, Check, ShieldCheck, RotateCcw, Radio } from "lucide-react";
import { names, stamp } from "../format";
import { type Act } from "../api";
import { useData } from "../hooks/useData";
import { Mark, Panel, Switch, Field, DataStatus } from "../ui/primitives";
import { type ConfirmSpec, ConfirmDialog } from "../ui/dialogs";
import { BrowserPush } from "./push";
import { definitions, hidden } from "../fields";

function Notifications({ act }: { act: Act }) {
  const { value: data, error } = useData("/api/notifications", 30000);
  const [enabled, setEnabled] = useState(false), [url, setUrl] = useState("");
  useEffect(() => {
    if (data) setEnabled(data.enabled);
  }, [data?.enabled]);
  return <Panel title="Bark 异常通知">
    {error && <p className="inline-error">{error}</p>}
    <Switch label="启用低频异常汇总" checked={enabled} onChange={setEnabled}
      hint="异常持续至少 10 分钟才通知；全天最多 1 条，同一故障至少间隔 72 小时。" />
    <Field spec={{ key: "bark_url", label: data?.configured ? "更换 Bark 地址（已配置）" : "Bark 推送地址", type: "password", hint: "填写 https://api.day.app/密钥/；留空保留现有地址，保存后不回显。" }} value={url} onChange={setUrl} />
    <p className="panel-description">静默推送，仅汇总新增未处理错误、连续执行失败、服务断连和磁盘空间不足；成功与恢复不单独通知。通知不含作品链接、文件名或凭证。</p>
    {data?.last_error && <p className="inline-error">{data.last_error}</p>}
    <div className="panel-footer notification-footer">
      <span>最近推送 {stamp(data?.last_sent)}</span>
      <button className="link-button" disabled={!data} onClick={async () => {
        if (await act("/api/notifications", { enabled, ...(url ? { url } : {}) }, "PATCH")) setUrl("");
      }}>保存通知设置</button>
    </div>
  </Panel>;
}
const systemSections = {
  access: "登录与访问",
  alerts: "异常告警",
  push: "浏览器授权",
  maintenance: "日志与工作区",
} as const;

function jumpToSetting(id: string) {
  const section = document.getElementById(id);
  if (section instanceof HTMLDetailsElement) section.open = true;
  (section?.querySelector("summary") ?? section)?.focus();
  section?.scrollIntoView({ block: "start" });
}

export function Settings({
  initial,
  act,
  go,
}: {
  initial: string;
  act: Act;
  go: (s: string) => void;
}) {
  const [tab, setTab] = useState(initial === "general" || Object.hasOwn(names, initial) ? initial : "telegram");
  const [section, setSection] = useState<keyof typeof systemSections>("access");
  const general = tab === "general";
  const canSave = !general || section === "access" || section === "maintenance";
  const prefs = useData("/api/settings", 30000);
  const config = useData(
    general ? null : "/api/platforms/" + tab + "/settings",
    30000,
  );
  const [draft, setDraft] = useState<Record<string, any>>({}),
    [savedDraftJson, setSavedDraftJson] = useState(""),
    [preferences, setPreferences] = useState<any>(null),
    [savedPrefsJson, setSavedPrefsJson] = useState(""),
    [credential, setCredential] = useState(""),
    [password, setPassword] = useState(""),
    [callback, setCallback] = useState(""),
    [testUrl, setTestUrl] = useState(""),
    [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);
  useEffect(() => {
    if (prefs.value) {
      const cloned = structuredClone(prefs.value);
      setPreferences(cloned);
      setSavedPrefsJson(JSON.stringify(cloned));
    }
  }, [JSON.stringify(prefs.value)]);
  useEffect(() => {
    setCredential("");
    if (config.value) {
      const fields = { ...config.value.fields };
      Object.values(definitions[tab] || {})
        .flat()
        .forEach((s) => {
          if (fields[s.key] === undefined)
            fields[s.key] =
              s.value ??
              (s.type === "boolean" ? false : s.type === "list" ? [] : "");
        });
      setDraft(fields);
      setSavedDraftJson(JSON.stringify(fields));
    }
  }, [JSON.stringify(config.value?.fields), tab]);
  const fieldChange = (key: string, v: any) =>
    setDraft((d) => ({ ...d, [key]: v }));
  const prefChange = (key: string, v: any) =>
    setPreferences((p: any) => ({ ...p, [key]: v }));
  const dirty = Boolean(
    credential ||
      password ||
      (preferences &&
        savedPrefsJson &&
        JSON.stringify(preferences) !== savedPrefsJson) ||
      (config.value &&
        savedDraftJson &&
        JSON.stringify(draft) !== savedDraftJson),
  );
  function resetChanges() {
    if (savedPrefsJson) setPreferences(JSON.parse(savedPrefsJson));
    if (savedDraftJson) setDraft(JSON.parse(savedDraftJson));
    setCredential("");
    setPassword("");
  }
  async function save() {
    if (tab === "general") {
      const result = await act(
        "/api/settings",
        { ...preferences, password },
        "PATCH",
      );
      if (result) {
        setPassword("");
        setSavedPrefsJson(JSON.stringify(preferences));
      }
      return;
    }
    const values = Object.fromEntries(
      Object.entries(draft).filter(
        ([k, v]) =>
          !k.endsWith("_set") &&
          !hidden.test(k) &&
          (!["api_hash", "bot_token"].includes(k) || !!v),
      ),
    );
    if (tab === "telegram")
      for (const key of ["allowed_user_ids", "admin_user_ids"])
        values[key] = (values[key] || []).map(Number);
    const saved = await act(
      "/api/platforms/" + tab + "/settings",
      { fields: values, credential },
      "PATCH",
    );
    if (!saved) return;
    await act(
      "/api/settings",
      {
        workspace: preferences.workspace,
        max_minutes: preferences.max_minutes,
        schedule: preferences.schedule,
      },
      "PATCH",
    );
    setCredential("");
    setSavedPrefsJson(JSON.stringify(preferences));
    setSavedDraftJson(JSON.stringify(draft));
  }
  const known = new Set(
    Object.values(definitions[tab] || {})
      .flat()
      .map((s) => s.key),
  );
  const advanced = Object.entries(draft).filter(
    ([k]) =>
      !known.has(k) &&
      !k.endsWith("_set") &&
      !hidden.test(k) &&
      ![
        "jobs",
        "api_hash",
        "bot_token",
        "admin_password_hash",
        "cookie",
        "upstream.cookie",
      ].includes(k),
  );
  return (
    <>
      <div className="page-title">
        <div>
          <h1>{general ? "系统设置" : "平台配置"}</h1>
          <p>{general ? "管理访问权限、浏览器授权、告警与维护选项。" : "按平台管理账号、同步来源、处理策略和下载参数。"}</p>
        </div>
        {canSave && <div className="button-group">
          <span className={`dirty-pill ${dirty ? "dirty" : ""}`}>
            {dirty ? "有未保存修改" : "设置已同步"}
          </span>
          {dirty && (
            <button onClick={resetChanges}>
              <RotateCcw size={15} />
              还原
            </button>
          )}
          <button
            className="primary"
            onClick={save}
            disabled={!preferences || (!general && !config.value)}
          >
            <Check size={16} />
            保存设置
          </button>
        </div>}
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={general ? "系统设置分类" : "平台列表"}>
          {general ? (Object.keys(systemSections) as (keyof typeof systemSections)[]).map(key => (
            <button key={key} className={section === key ? "selected" : ""} aria-pressed={section === key} onClick={() => setSection(key)}>
              {systemSections[key]}
            </button>
          )) : Object.entries(names).map(([key, name]) => (
            <button key={key} className={tab === key ? "selected" : ""} aria-pressed={tab === key} onClick={() => setTab(key)}>
              <Mark platform={key} />{name}
            </button>
          ))}
        </nav>
        <div className="settings-main">
          {preferences && (general || config.value) && (config.error || prefs.error) && (
            <div className="notice warning">{config.error || prefs.error}</div>
          )}
          {preferences && tab === "general" ? (
            <>
              {section === "access" && <Panel title="登录与访问">
                {preferences.auth_required ? (
                  <p>部署配置要求密码登录。</p>
                ) : (
                  <Switch
                    label="启用密码登录"
                    hint="设置密码后可开启单用户登录。"
                    checked={preferences.auth_enabled}
                    onChange={(v) => prefChange("auth_enabled", v)}
                  />
                )}
                <Field
                  spec={{
                    key: "password",
                    label: prefs.value.password_set ? "修改密码" : "设置密码",
                    type: "password",
                    hint: "留空保留现有密码；密码只保存加盐摘要",
                  }}
                  value={password}
                  onChange={setPassword}
                />
              </Panel>}
              {section === "push" && <BrowserPush />}
              <div hidden={section !== "alerts"}><Notifications act={act} /></div>
              {section === "maintenance" && <>
              <Panel title="日志预览">
                <Field
                  spec={{
                    key: "log_preview_lines",
                    label: "默认显示行数",
                    type: "number",
                    hint: "5–100 行；全部日志始终可以分页和下载",
                  }}
                  value={preferences.log_preview_lines}
                  onChange={(v) => prefChange("log_preview_lines", v)}
                />
              </Panel>
              <Panel title="工作区策略">
                <dl className="policy-list">
                  <div>
                    <dt>视频</dt>
                    <dd>N95 核显 HEVC · 高画质 · 不改变分辨率与帧率</dd>
                  </div>
                  <div>
                    <dt>图片</dt>
                    <dd>PNG → JPEG 质量 95；透明 PNG 保留</dd>
                  </div>
                  <div>
                    <dt>防膨胀</dt>
                    <dd>转换后不更小，则保留原件</dd>
                  </div>
                  <div>
                    <dt>失败</dt>
                    <dd>自动重试一次，仍失败则入库有效原件</dd>
                  </div>
                  <div>
                    <dt>检查</dt>
                    <dd>视频封装、流信息与首尾短片段；不做全长解码</dd>
                  </div>
                  <div>
                    <dt>负载</dt>
                    <dd>单任务、半速输入、低进程与磁盘优先级</dd>
                  </div>
                  <div>
                    <dt>删除原件</dt>
                    <dd>归档与记录确认后删除</dd>
                  </div>
                </dl>
              </Panel>
              </>}
              {canSave && <div className="save-bar">
                <span>登录和日志设置保存后生效。</span>
                <button className="primary" onClick={save}>
                  <Check size={16} />
                  保存设置
                </button>
              </div>}
            </>
          ) : preferences && config.value && names[tab] ? (
            <>
              <nav className="related-nav" aria-label="本页平台配置分区">
                <button onClick={() => jumpToSetting("platform-policy")}>处理与调度</button>
                {tab !== "telegram" && <button onClick={() => jumpToSetting("platform-credential")}>账号凭证</button>}
                {tab === "douyin" && <button onClick={() => jumpToSetting("platform-sources")}>同步来源</button>}
                {Object.keys(definitions[tab] || {}).map((title, index) => (
                  <button key={title} onClick={() => jumpToSetting("platform-group-" + index)}>{title}</button>
                ))}
                {!!advanced.length && <button onClick={() => jumpToSetting("platform-advanced")}>高级参数</button>}
              </nav>
              {(tab === "x" || tab === "xhs") && (
                <div className="callout-banner">
                  <Radio size={18} />
                  <div>
                    <strong>
                      {tab === "x"
                        ? "当前主推：Chrome ScriptCat 浏览器直推（Quote 方案 A + 每日一次）"
                        : "当前主推：Chrome ScriptCat 浏览器增量直推（点赞 / 收藏）"}
                    </strong>
                    <p>
                      无需导出 Cookie 到 NAS。浏览器捕获真实媒体与作品链接后直推入库，NAS
                      后台无感下载。
                    </p>
                  </div>
                  <button onClick={() => go(`push:${tab}`)}>
                    查看推送状态与 Token <ArrowRight size={14} />
                  </button>
                </div>
              )}
              <Panel id="platform-policy" title={names[tab] + " · 处理与调度"}>
                <Switch
                  label="通过工作区处理新媒体"
                  hint="不可用时直接入库。此开关不扫描或转换历史文件。"
                  checked={preferences.workspace[tab]}
                  onChange={(v) =>
                    prefChange("workspace", {
                      ...preferences.workspace,
                      [tab]: v,
                    })
                  }
                />
                {preferences.max_minutes[tab] !== undefined && (
                  <Field
                    spec={{
                      key: "max",
                      label: "单次最大运行时长（分钟）",
                      type: "number",
                      hint: "1–1440 分钟。达到上限会标记本次未完成，可重试。",
                    }}
                    value={preferences.max_minutes[tab]}
                    onChange={(v) =>
                      prefChange("max_minutes", {
                        ...preferences.max_minutes,
                        [tab]: v,
                      })
                    }
                  />
                )}
                {preferences.schedule[tab] && (
                  <>
                    <Switch
                      label={
                        tab === "x"
                          ? "旧版 NAS 定时抓取（Cookie 直推模式建议关闭）"
                          : "定时增量同步"
                      }
                      checked={preferences.schedule[tab].enabled}
                      onChange={(v) => {
                        const applyToggle = (nextVal: boolean) =>
                          prefChange("schedule", {
                            ...preferences.schedule,
                            [tab]: { ...preferences.schedule[tab], enabled: nextVal },
                          });
                        if (tab === "x" && v && !preferences.schedule[tab].enabled) {
                          setConfirmSpec({
                            title: "开启旧版 X 定时抓取？",
                            description:
                              "开启并保存后，Docker 后台会按周期启动 Playwright 无头浏览器，读取本地 x_cookies.txt 访问 X 点赞页，并调用 yt-dlp / gallery-dl（携带 Cookie）下载及重试旧失败记录。如平时使用 Chrome 脚本直推，建议保持关闭。",
                            primaryLabel: "确认开启",
                            onPrimary: () => applyToggle(true),
                          });
                          return;
                        }
                        applyToggle(v);
                      }}
                    />
                    <Field
                      spec={{
                        key: "hours",
                        label: "同步间隔（小时）",
                        type: "number",
                      }}
                      value={preferences.schedule[tab].hours}
                      onChange={(v) =>
                        prefChange("schedule", {
                          ...preferences.schedule,
                          [tab]: { ...preferences.schedule[tab], hours: v },
                        })
                      }
                    />
                  </>
                )}
              </Panel>
              {tab !== "telegram" &&
                (tab === "x" || tab === "xhs" ? (
                  <details className="legacy-collapse" id="platform-credential">
                    <summary>
                      备用 / 历史方式：账号 Cookie 凭证（使用 Chrome 直推时无需配置）
                    </summary>
                    <Panel title="备用 Cookie 凭证">
                      <div className="credential-status">
                        <ShieldCheck size={17} />
                        {config.value.credential_set
                          ? "已保存备用凭证"
                          : "未保存 Cookie（正常 · 直推模式下无需配置）"}
                      </div>
                      <label className="field">
                        <span>Cookie</span>
                        <textarea
                          rows={3}
                          spellCheck={false}
                          value={credential}
                          onChange={(e) => setCredential(e.target.value)}
                          placeholder="仅排查旧链路时填写；留空保持不变"
                        />
                        <small>支持浏览器导出的 Cookie；保存后仅用于兼容回退。</small>
                      </label>
                      {tab === "x" && (
                        <div className="oauth-row">
                          <input
                            aria-label="X 测试推文链接"
                            placeholder="填写一条可访问的推文链接"
                            value={testUrl}
                            onChange={(e) => setTestUrl(e.target.value)}
                          />
                          <button
                            disabled={!testUrl}
                            onClick={() =>
                              setConfirmSpec({
                                title: "确认执行 X Cookie 测试？",
                                description:
                                  "该操作会读取服务端保存的 x_cookies.txt，并调用 yt-dlp --simulate 向 X 发送带 Cookie 的测试请求（不启动无头浏览器）。确定要继续吗？",
                                primaryLabel: "确认测试",
                                onPrimary: () =>
                                  act("/api/tasks", {
                                    platform: "x",
                                    kind: "test",
                                    payload: { url: testUrl },
                                  }),
                              })
                            }
                          >
                            测试 Cookie
                          </button>
                        </div>
                      )}
                    </Panel>
                  </details>
                ) : (
                  <Panel id="platform-credential" title="账号凭证">
                    <div className="credential-status">
                      <ShieldCheck size={17} />
                      {config.value.credential_set
                        ? "已保存凭证"
                        : "尚未保存凭证"}
                    </div>
                    <label className="field">
                      <span>{tab === "pixiv" ? "Refresh Token" : "Cookie"}</span>
                      <textarea
                        rows={3}
                        spellCheck={false}
                        value={credential}
                        onChange={(e) => setCredential(e.target.value)}
                        placeholder="留空保留现有凭证；已保存的内容不会回显"
                      />
                      <small>
                        {tab === "pixiv"
                          ? "可粘贴已有 Refresh Token，也可使用下方登录流程。"
                          : "支持浏览器导出的 Cookie；保存后用于下一次任务。"}
                      </small>
                    </label>
                    <div className="button-group">
                      {tab === "pixiv" && (
                        <button
                          onClick={() =>
                            act("/api/tasks", {
                              platform: "pixiv",
                              kind: "oauth-start",
                            })
                          }
                        >
                          生成 Pixiv 登录链接
                        </button>
                      )}
                      {["pixiv", "douyin"].includes(tab) && (
                        <button
                          onClick={() =>
                            act("/api/tasks", { platform: tab, kind: "test" })
                          }
                        >
                          测试连接
                        </button>
                      )}
                    </div>
                    {tab === "pixiv" && (
                      <div className="oauth-row">
                        <input
                          aria-label="Pixiv 授权回调"
                          placeholder="粘贴登录后的 callback URL 或 code"
                          value={callback}
                          onChange={(e) => setCallback(e.target.value)}
                        />
                        <button
                          disabled={!callback}
                          onClick={() =>
                            act("/api/tasks", {
                              platform: tab,
                              kind: "oauth-finish",
                              payload: { callback },
                            })
                          }
                        >
                          完成授权
                        </button>
                        <small>
                          生成后的登录链接在下载页的授权任务详情里查看。
                        </small>
                      </div>
                    )}
                  </Panel>
                ))}
              {tab === "douyin" && (
                <Panel id="platform-sources" title="同步来源">
                  <p className="panel-description">
                    每个来源单独记录同步边界。默认不回查历史。
                  </p>
                  {(draft.jobs || []).map((j: any, i: number) => (
                    <div className="source-row" key={i}>
                      <input
                        aria-label="来源名称"
                        placeholder="名称"
                        value={j.name || ""}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, name: e.target.value } : v,
                            ),
                          )
                        }
                      />
                      <select
                        aria-label="抖音同步模式"
                        value={j.mode}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, mode: e.target.value } : v,
                            ),
                          )
                        }
                      >
                        {[
                          "like",
                          "collection",
                          "post",
                          "mix",
                          "collects",
                          "live",
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                      <input
                        aria-label="来源地址"
                        placeholder="抖音来源地址"
                        value={j.url || ""}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, url: e.target.value } : v,
                            ),
                          )
                        }
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={j.enabled !== false}
                          onChange={(e) =>
                            fieldChange(
                              "jobs",
                              draft.jobs.map((v: any, n: number) =>
                                n === i
                                  ? { ...v, enabled: e.target.checked }
                                  : v,
                              ),
                            )
                          }
                        />
                        启用
                      </label>
                      <button
                        className="icon-button"
                        aria-label="移除来源"
                        onClick={() =>
                          fieldChange(
                            "jobs",
                            draft.jobs.filter((_: any, n: number) => n !== i),
                          )
                        }
                      >
                        <Close size={16} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="button"
                    onClick={() =>
                      fieldChange("jobs", [
                        ...(draft.jobs || []),
                        {
                          name: "新来源",
                          mode: "like",
                          url: "",
                          enabled: true,
                        },
                      ])
                    }
                  >
                    <Plus size={15} />
                    添加来源
                  </button>
                </Panel>
              )}
              {Object.entries(definitions[tab] || {}).map(([group, specs], index) => (
                <Panel key={group} id={"platform-group-" + index} title={group}>
                  <div className="fields-grid">
                    {specs.map((s) => (
                      <Field
                        key={s.key}
                        spec={{
                          ...s,
                          hint:
                            s.type === "password" && draft[s.key + "_set"]
                              ? "已保存，留空保留现有值"
                              : s.hint,
                        }}
                        value={draft[s.key]}
                        onChange={(v) => fieldChange(s.key, v)}
                      />
                    ))}
                  </div>
                </Panel>
              ))}
              {!!advanced.length && (
                <details className="advanced" id="platform-advanced">
                  <summary>高级下载参数与目录</summary>
                  <p className="panel-description">
                    同页管理较少使用的参数；内部 Web 服务和旧的停止条件已移除。
                  </p>
                  <div className="fields-grid">
                    {advanced.map(([k, v]) => (
                      <Field
                        key={k}
                        spec={{
                          key: k,
                          label: k,
                          type:
                            typeof v === "boolean"
                              ? "boolean"
                              : typeof v === "number"
                                ? "number"
                                : Array.isArray(v)
                                  ? "list"
                                  : "text",
                        }}
                        value={
                          typeof v === "object" && !Array.isArray(v)
                            ? JSON.stringify(v)
                            : v
                        }
                        onChange={(n) => fieldChange(k, n)}
                      />
                    ))}
                  </div>
                </details>
              )}
              <div className="save-bar">
                <span>更改在保存后生效；已运行任务使用启动时的设置。</span>
                <button className="primary" onClick={save}>
                  <Check size={16} />
                  保存设置
                </button>
              </div>
            </>
          ) : (
            <DataStatus loading="正在读取设置…" error={config.error || prefs.error} />
          )}
        </div>
      </div>
      <ConfirmDialog spec={confirmSpec} onClose={() => setConfirmSpec(null)} />
    </>
  );
}
