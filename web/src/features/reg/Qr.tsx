// 张贴二维码：门口一张总码（/r），每辆车一张（/r?car=车牌，扫开直接是这辆车的领用或归还）。
// 地址用台式机在局域网里的地址；IP 会变的话选电脑名的地址，或者让路由器给台式机固定 IP。
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api";
import type { RegDash } from "../../lib/regtypes";
import { loadQrcode } from "../../lib/vendor";
import { openDialog, toast } from "../../stores/ui";

function qrSvg(qrcode: any, text: string, cell: number): string {
  const q = qrcode(0, "M");
  q.addData(unescape(encodeURIComponent(text)));   // 中文车牌按 UTF-8 编码，微信扫出来才不乱码
  q.make();
  return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function printSheet(qrcode: any, base: string, d: RegDash): void {
  const w = window.open("", "_blank");
  if (!w) { toast("浏览器拦住了新窗口，请允许弹出窗口后再试", "err"); return; }
  const car = (c: RegDash["cars"][number]) => `<div class="c">${qrSvg(qrcode, `${base}/r?car=${encodeURIComponent(c.plate)}`, 4)}<b>${esc(c.plate)}</b><span>${esc(c.type)} · 扫码领车 / 还车</span></div>`;
  w.document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>登记二维码</title><style>
    body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;margin:0;color:#1C2733}
    .main{page-break-after:always;height:96vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
    .main svg{width:62vmin;height:62vmin}.main h1{font:700 44px "Songti SC","SimSun",serif;letter-spacing:.2em;margin:24px 0 8px}
    .main p{font-size:20px;margin:4px 0;color:#47525E}.main small{font-family:monospace;color:#7B7868}
    .cars{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:16px}
    .c{border:1px dashed #A9A28E;padding:12px;text-align:center;page-break-inside:avoid}.c svg{width:150px;height:150px}
    .c b{display:block;font:700 20px monospace}.c span{font-size:12px;color:#7B7868}
  </style></head><body>
  <div class="main">${qrSvg(qrcode, base + "/r", 8)}<h1>扫码登记</h1><p>车辆 · 印章 · 物资 · 加油 · 档案</p><p>连办公室 Wi-Fi 后用微信扫一扫</p><small>${esc(base)}/r</small></div>
  <div class="cars">${d.cars.map(car).join("")}</div>
  <script>setTimeout(function(){print()},300)</script></body></html>`);
  w.document.close();
}

/** 选中的地址是一个 IP、却不在台式机当前的地址里：按它打印的码扫不开。电脑名、域名判断不了，不提醒 */
export function staleBase(base: string, current: string[]): boolean {
  const m = /^https?:\/\/(\d+\.\d+\.\d+\.\d+)(:\d+)?$/.exec(base);
  if (!m || !current.length) return false;
  return !current.some((u) => u === base);
}

function QrBody({ d }: { d: RegDash }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [current, setCurrent] = useState<string[]>([]);
  const [pub, setPub] = useState("");
  const [base, setBase] = useState("");
  const [qr, setQr] = useState<any>(null);
  useEffect(() => {
    // qrcode 本身是个函数，直接传给 setQr 会被当成“用旧值算新值”的回调，所以包一层
    void loadQrcode().then((m) => setQr(() => m)).catch((e) => toast(e.message, "err"));
    api<{ urls: string[]; host: string; public_url?: string }>("/api/lan").then((r) => {
      const p = r.public_url || "";
      const list = [...new Set([p, ...r.urls, r.host, location.origin])].filter((u) => u && !/localhost|127\.0\.0\.1/.test(u));
      setUrls(list.length ? list : [location.origin]);
      setCurrent([...r.urls, r.host]);
      setPub(p);
      setBase(list[0] || location.origin);
    }, () => { setUrls([location.origin]); setBase(location.origin); });
  }, []);
  if (!qr || !base) return <div class="rg-empty">读取中…</div>;
  return (
    <div class="rg-qr">
      <label class="pick">二维码里的地址
        <select class="input" value={base} onChange={(e) => setBase((e.target as HTMLSelectElement).value)}>
          {urls.map((u) => <option key={u} value={u}>{u}/r{u === pub ? "（对外地址）" : ""}</option>)}
        </select>
      </label>
      {staleBase(base, current) ? (
        <p class="rg-warn" role="alert">{base} 不是台式机现在的地址（现在是 {current.filter((u) => /\/\/\d/.test(u)).join("、") || "未知"}），按它打印的码扫不开。
          {base === pub ? "请管理员到“管理后台 → 状态”改对外地址。" : "请换一个地址。"}</p>
      ) : (
        <p class="mut">同事的手机要连办公室 Wi-Fi 才能打开。台式机的 IP 变了，贴出去的码就失效：请让路由器给台式机固定 IP，管理员在“管理后台 → 状态”里把它设成对外地址。</p>
      )}
      <div class="main">
        <span dangerouslySetInnerHTML={{ __html: qrSvg(qr, base + "/r", 5) }} />
        <div><div class="k">贴在办公室门口</div><h4>扫码登记</h4><p>车辆 · 印章 · 物资 · 加油 · 档案</p><code>{base}/r</code></div>
      </div>
      <div class="sub">每辆车一张 · 贴在车内，扫开直接是这辆车的领用或归还</div>
      <div class="cars">
        {d.cars.map((c) => (
          <div key={c.plate} class="car"><span dangerouslySetInnerHTML={{ __html: qrSvg(qr, `${base}/r?car=${encodeURIComponent(c.plate)}`, 3) }} />
            <b>{c.plate}</b><small>{c.type}</small></div>
        ))}
      </div>
      <div class="acts">
        <button class="btn primary" type="button" onClick={() => printSheet(qr, base, d)}>打印（门口一张 + 每辆车一张）</button>
        <a class="btn" href={base + "/r"} target="_blank" rel="noopener">打开登记页看看</a>
      </div>
    </div>
  );
}

export function openQr(d: RegDash): void {
  openDialog("张贴二维码", <QrBody d={d} />, [{ label: "关闭" }], true);
}
