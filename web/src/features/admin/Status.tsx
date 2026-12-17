// 状态页签：一页看清台式机现在怎么样——版本、地址和对外地址、磁盘、数据库和备份、最近出错的轮次。
// 台式机换了 IP（比如换了路由器）时，这里的“对外地址”会标红，提醒改地址、重新打印登记二维码。
import { Fragment } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../../lib/api";
import { fsize, ftime } from "../../lib/format";
import { Icon } from "../../lib/icons";
import { confirmBox, toast } from "../../stores/ui";

export interface SysStatus {
  version: string; started: number; now: number;
  runner_mode: string; sdk_error: string;
  claude: { path: string; version: string };
  office: string;
  network: { urls: string[]; host: string; public_url: string; ok: boolean | null; note: string };
  disks: Array<{ label: string; path: string; free: number; total: number }>;
  db_bytes: number; doc_cache_bytes: number;
  backup: { dir: string; keep: number; count: number; last: number | null };
  errors_24h: number;
}

/** 已运行多久：x 天 x 小时 / x 小时 x 分 / x 分钟 */
export function uptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}

/** 剩余不到 10% 或不到 5 GB 就算紧张 */
export const diskLow = (free: number, total: number): boolean => free < 5 * 1024 ** 3 || (total > 0 && free / total < 0.1);

/** 超过 2 天没备份（或者从没备份过、服务已经跑了 1 小时以上）就提醒 */
export function backupStale(last: number | null, now: number, started: number): boolean {
  if (last) return now - last > 2 * 86400;
  return now - started > 3600;
}

function PublicUrl({ net, onSaved }: { net: SysStatus["network"]; onSaved: () => void }) {
  const [v, setV] = useState(net.public_url);
  const [busy, setBusy] = useState(false);
  const save = async (url: string) => {
    setBusy(true);
    try {
      const r = await post<{ public_url: string; ok: boolean | null; note: string }>("/api/admin/public-url", { url }, "PUT");
      setV(r.public_url);
      toast(r.public_url ? (r.ok === false ? "已保存，但这个地址对不上台式机：" + r.note : "已保存对外地址") : "已清空对外地址", r.ok === false ? "err" : "ok");
      onSaved();
    } catch (e) { toast((e as Error).message, "err"); }
    setBusy(false);
  };
  const suggest = [...new Set([...net.urls, net.host])];
  return (
    <>
      <div class="ad-desc ad-sub">
        <b>对外地址</b>：门口和车上的登记二维码、发给同事的网址都用它。建议先让路由器给台式机固定 IP（DHCP 地址保留），再把那个地址填在这里。
      </div>
      <div class="ad-conc ad-url">
        <input class="input" list="ad-url-suggest" placeholder={net.urls[0] || "http://192.168.1.10:8080"} value={v}
          aria-label="对外地址" onInput={(e) => setV((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) void save(v); }} />
        <datalist id="ad-url-suggest">{suggest.map((u) => <option key={u} value={u} />)}</datalist>
        <button class="btn sm" type="button" disabled={busy} onClick={() => void save(v)}>保存</button>
        {net.public_url && <button class="btn ghost sm" type="button" disabled={busy} onClick={() => void save("")}>清空</button>}
      </div>
      {net.public_url && (
        <div class={"ad-note" + (net.ok === false ? " err" : net.ok ? " ok" : "")} role={net.ok === false ? "alert" : undefined}>
          <Icon name={net.ok === false ? "alert" : net.ok ? "check" : "globe"} size={15} />
          <span>{net.note}{net.ok === false ? "。改成台式机现在的地址后，到“登记看板 → 二维码”重新打印，换掉贴出去的旧码。" : ""}</span>
        </div>
      )}
      {!net.public_url && <div class="ad-desc ad-sub">{net.note}。</div>}
    </>
  );
}

export function StatusTab() {
  const [st, setSt] = useState<SysStatus | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<SysStatus>("/api/admin/status").then((d) => { setSt(d); setErr(""); }).catch((e) => setErr((e as Error).message));
  useEffect(() => { void load(); }, []);
  const backupNow = async () => {
    if (!(await confirmBox({ title: "立即备份", message: "现在备份一份数据库（账号、聊天记录、登记台账等）。服务照常使用，不用停。", ok: "备份" }))) return;
    setBusy(true);
    try {
      const r = await post<{ name: string; bytes: number }>("/api/admin/backups");
      toast(`已备份：${r.name}（${fsize(r.bytes)}）`, "ok");
      await load();
    } catch (e) { toast((e as Error).message, "err"); }
    setBusy(false);
  };
  if (err) return <div class="ad-note err" role="alert"><Icon name="alert" size={15} /><span>读不到系统状态：{err}</span></div>;
  if (!st) return <div class="ad-desc">读取中…</div>;
  const net = st.network;
  const stale = backupStale(st.backup.last, st.now, st.started);
  return (
    <>
      <div class="ad-card">
        <div class="ad-hrow">
          <h4 class="ad-h"><Icon name="gear" size={16} />服务</h4>
          <button class="btn ghost sm" type="button" onClick={() => void load()}><Icon name="sync" size={14} />刷新</button>
        </div>
        <dl class="ad-kv">
          <dt>版本</dt><dd>v{st.version}</dd>
          <dt>已运行</dt><dd>{uptime(st.now - st.started)}（{ftime(st.started)} 启动）</dd>
          <dt>运行方式</dt><dd>{st.runner_mode === "sdk" ? "常驻会话（sdk）" : "每轮启动（cli）"}{st.sdk_error ? `：现在用不了，${st.sdk_error}` : ""}</dd>
          <dt>Claude Code</dt>
          <dd>{st.claude.path ? <>{st.claude.version || "版本未知"} <span class="mut">· {st.claude.path}</span></> : <span class="ad-bad">没找到，请安装 Claude Code 或在 config.bat 里设置 CLAUDE_BIN</span>}</dd>
          <dt>Office 预览</dt><dd>{st.office ? "LibreOffice 已安装" : <span class="mut">没装 LibreOffice，PPT、老版 Word 只能用本机程序打开</span>}</dd>
        </dl>
      </div>

      <div class={"ad-card" + (net.ok === false ? " warn" : "")}>
        <h4 class="ad-h"><Icon name="globe" size={16} />网络地址</h4>
        <div class="ad-desc">台式机现在的地址：{net.urls.length ? net.urls.map((u) => <span key={u} class="ad-code"><code>{u}</code></span>) : "没检测到"}
          ；电脑名 <span class="ad-code"><code>{net.host}</code></span></div>
        <PublicUrl key={net.public_url} net={net} onSaved={() => void load()} />
      </div>

      <div class={"ad-card" + (stale ? " warn" : "")}>
        <h4 class="ad-h"><Icon name="history" size={16} />数据库和备份</h4>
        <dl class="ad-kv">
          <dt>数据库</dt><dd>{fsize(st.db_bytes)}</dd>
          <dt>最近一次备份</dt>
          <dd>{st.backup.last ? ftime(st.backup.last) : "还没有"}{stale ? <span class="ad-bad">　超过两天没有备份，看看 data\logs\usage.log 里有没有报错</span> : ""}</dd>
          <dt>备份份数</dt><dd>{st.backup.count} 份（最多留 {st.backup.keep} 份）</dd>
          <dt>备份位置</dt><dd><code>{st.backup.dir}</code></dd>
          <dt>文档缓存</dt><dd>{fsize(st.doc_cache_bytes)}</dd>
        </dl>
        <div class="ad-acts"><button class="btn sm" type="button" disabled={busy} onClick={() => void backupNow()}>{busy ? "备份中…" : "立即备份"}</button></div>
      </div>

      <div class="ad-card">
        <h4 class="ad-h"><Icon name="folder" size={16} />磁盘</h4>
        <dl class="ad-kv">
          {st.disks.map((d) => (
            <Fragment key={d.path}>
              <dt>{d.label}</dt>
              <dd>
                剩 {fsize(d.free)} / 共 {fsize(d.total)} <span class="mut">· {d.path}</span>
                {diskLow(d.free, d.total) ? <span class="ad-bad">　空间不多了</span> : null}
              </dd>
            </Fragment>
          ))}
        </dl>
      </div>

      <div class={"ad-card" + (st.errors_24h ? " warn" : "")}>
        <h4 class="ad-h"><Icon name="alert" size={16} />最近 24 小时出错的轮次</h4>
        <div class="ad-desc">
          {st.errors_24h ? <>{st.errors_24h} 次（包括超时、中断、排队没能开始）。具体原因在 <code>data\logs\claude_会话号.log</code>，也可以在“聊天记录”里打开对应会话看。</> : "没有。"}
        </div>
      </div>
    </>
  );
}
