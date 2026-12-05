// 下载台式机上的文件，并让用户选本机保存位置：
// 1. 桌面软件：调用 save_remote_file，弹出系统“另存为”对话框（老版本桌面软件没有这个命令，就往下走）；
// 2. 支持“文件系统访问”的浏览器（Chrome、Edge）：showSaveFilePicker 弹出“另存为”，边下边写；
// 3. 其他浏览器（Safari、Firefox、手机）：普通下载，存到浏览器的默认下载位置。
import { invoke, isDesktop } from "./desktop";
import { token } from "../stores/auth";
import { toast } from "../stores/ui";

export const rawUrl = (path: string): string => `/api/files/raw?path=${encodeURIComponent(path)}&download=1`;

type SavePicker = (o: { suggestedName?: string; startIn?: string; types?: unknown[] }) => Promise<{
  name?: string;
  createWritable: () => Promise<WritableStream<Uint8Array> & { abort?: () => Promise<void> }>;
}>;

const isCancel = (e: unknown): boolean => (e as { name?: string } | null)?.name === "AbortError";

/** 老版本桌面软件没有 save_remote_file 命令（或没给权限）：报错里会说找不到命令 / 不允许 */
const missingCommand = (e: unknown): boolean => /not found|not allowed|unknown|denied|permission|command/i.test(String(e));

function plainDownload(path: string, name: string): void {
  const a = document.createElement("a");
  a.href = rawUrl(path);
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function pickerDownload(picker: SavePicker, path: string, name: string): Promise<boolean> {
  let handle;
  try {
    handle = await picker({ suggestedName: name, startIn: "downloads" });
  } catch (e) {
    if (isCancel(e)) return true;    // 用户取消：什么都不做
    return false;                     // 其他原因（比如不在用户点击里）：退回普通下载
  }
  const t = token.value;
  const resp = await fetch(rawUrl(path), { credentials: "same-origin", headers: t ? { Authorization: "Bearer " + t } : {} });
  if (!resp.ok || !resp.body) {
    let msg = `下载失败（${resp.status}）`;
    try { msg = (await resp.json()).detail || msg; } catch { /* 不是 JSON */ }
    throw new Error(msg);
  }
  const w = await handle.createWritable();
  try {
    await resp.body.pipeTo(w);
  } catch (e) {
    try { await w.abort?.(); } catch { /* 已经关了 */ }
    throw e;
  }
  toast(`已保存：${handle.name || name}`, "ok");
  return true;
}

/** 下载一个文件，让用户选保存位置。出错时弹提示，不抛出 */
export async function downloadFile(path: string, name: string): Promise<void> {
  try {
    if (isDesktop()) {
      try {
        const saved = await invoke<string | null>("save_remote_file", { path, token: token.value, name });
        if (saved) toast(`已保存到：${saved}`, "ok", 5000);
        return;
      } catch (e) {
        if (!missingCommand(e)) { toast(String(e), "err", 6000); return; }
        // 老版本桌面软件：往下用网页自己的办法
      }
    }
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    if (picker && (await pickerDownload(picker.bind(window), path, name))) return;
    plainDownload(path, name);
    toast("已开始下载，存到浏览器的默认下载位置。想每次自己选位置：在浏览器设置里打开“下载前询问每个文件的保存位置”。", "info", 6000);
  } catch (e) {
    toast((e as Error).message || String(e), "err", 6000);
  }
}

/** 给 <a href download> 用的点击处理：拦下默认下载，改走 downloadFile（右键“链接另存为”仍然可用） */
export const onDownloadClick = (path: string, name: string) => (e: MouseEvent): void => {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  e.stopPropagation();
  void downloadFile(path, name);
};

/** 把网页里生成的文件（比如导出的 Excel）存到本机：能弹“另存为”就弹，不能就普通下载 */
export async function saveBlob(blob: Blob, name: string): Promise<void> {
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(window, { suggestedName: name, startIn: "downloads" });
      const w = await handle.createWritable();
      const writer = w.getWriter();
      await writer.write(new Uint8Array(await blob.arrayBuffer()));
      await writer.close();
      toast(`已保存：${handle.name || name}`, "ok");
      return;
    } catch (e) {
      if (isCancel(e)) return;
      // 其他原因（比如桌面软件里没有这个接口）：往下用普通下载
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  toast(`已下载：${name}`, "ok");
}
