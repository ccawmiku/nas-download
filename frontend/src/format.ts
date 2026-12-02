

export const names: Record<string, string> = {
  telegram: "Telegram",
  xhs: "小红书",
  x: "X",
  pixiv: "Pixiv",
  douyin: "抖音",
};
export const initials: Record<string, string> = {
  telegram: "TG",
  xhs: "红",
  x: "X",
  pixiv: "Px",
  douyin: "抖",
};
export const stateNames: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  processing: "处理中",
  publishing: "正在入库",
  complete: "已完成",
  failed: "失败",
  partial_failed: "部分失败",
  all_failed: "全部失败",
  execution_failed: "执行失败",
  interrupted: "已中断",
  limited: "达到时长上限",
  cancelled: "已取消",
  deleted: "已删除",
  downloading: "下载中",
  retrying: "重试中",
  paused: "下载已暂停",
  verifying: "校验中",
};
export const stopNames: Record<string, string> = {
  known_limit: "连续已下载达到阈值",
  checkpoint: "到达上次同步边界",
  marker: "到达指定停止标记",
  end: "已到列表末尾",
  manual: "链接处理完成",
  timeout: "达到分钟上限，本次未完成",
  cancelled: "用户停止",
  baseline: "已建立队列基线",
};
export const connectionNames: Record<string, string> = {
  online: "已连接",
  connecting: "连接中",
  retry_wait: "等待重试",
  waiting_config: "等待配置",
  credential_error: "凭证异常",
};
export function stopText(value: any) {
  if (!value?.stop_reason) return "";
  return `${stopNames[value.stop_reason] || value.stop_reason}${value.stop_reason === "known_limit" ? ` · ${value.known_consecutive}/${value.known_threshold}` : ""}`;
}
export const kinds: Record<string, string> = {
  sync: "增量同步",
  links: "链接下载",
  direct: "浏览器直推",
  retry: "重试失败下载",
  test: "连接测试",
  "oauth-start": "Pixiv 登录授权",
  "oauth-finish": "保存 Pixiv 授权",
};
export const pushStatusNames: Record<string, string> = {
  queued: "新入队",
  empty: "检查无新增",
  duplicate: "重复跳过",
  auth_error: "授权失败 (401)",
  error: "推送异常",
  ok: "连通正常",
};
export const pushSourceNames: Record<string, string> = {
  bg: "每日后台",
  workbench: "工作台批量",
  single: "单条投稿",
  unknown: "其他来源",
};

export const stamp = (v: number | string) =>
  !v
    ? "—"
    : new Date(typeof v === "number" ? v * 1000 : v).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
export const bytes = (n: number) =>
  !n
    ? "—"
    : n >= 1024 ** 3
      ? (n / 1024 ** 3).toFixed(2) + " GB"
      : n >= 1024 ** 2
        ? (n / 1024 ** 2).toFixed(1) + " MB"
        : (n / 1024).toFixed(1) + " KB";
