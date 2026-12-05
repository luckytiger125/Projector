// 组件里常用的小钩子。
import { useEffect } from "preact/hooks";

/** 点在 ref 元素外面时调用 fn */
export function useOutsideClick(active: boolean, inside: (t: Element) => boolean, fn: () => void): void {
  useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => { if (!inside(e.target as Element)) fn(); };
    document.addEventListener("click", h);
    return () => document.removeEventListener("click", h);
  }, [active]);
}

const ITEMS = ':scope > button:not(:disabled), :scope > [role="menuitem"]:not([aria-disabled="true"])';

/** 下拉菜单的键盘操作：打开时焦点到第一项，↑↓ / Home / End 移动，Enter / 空格选中，Esc 关闭，
 *  Tab 走出去就关；关掉后焦点回到打开菜单的那个按钮。menu 是菜单本身（菜单项是它的直接子元素）。
 *  组件挂载即打开（菜单都是 {open && <Menu />} 这样渲染的），卸载即关闭。 */
export function useMenuKeys(menu: { current: HTMLElement | null }, close: () => void): void {
  useEffect(() => {
    const el = menu.current;
    if (!el) return;
    const trigger = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    el.setAttribute("role", "menu");
    const items = () => Array.from(el.querySelectorAll<HTMLElement>(ITEMS));
    items().forEach((it) => { if (!it.getAttribute("role")) it.setAttribute("role", "menuitem"); if (it.tagName !== "BUTTON") it.tabIndex = -1; });
    items()[0]?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const list = items();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const move = (n: number) => { e.preventDefault(); list[(n + list.length) % list.length]?.focus(); };
      if (e.key === "ArrowDown") move(i + 1);
      else if (e.key === "ArrowUp") move(i < 0 ? list.length - 1 : i - 1);
      else if (e.key === "Home") move(0);
      else if (e.key === "End") move(list.length - 1);
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "Tab") close();
      else if ((e.key === "Enter" || e.key === " ") && i >= 0 && list[i].tagName !== "BUTTON") { e.preventDefault(); list[i].click(); }
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
      // 焦点还在菜单里（或已经丢了）才还给按钮；用户点到别处去了就不抢
      const a = document.activeElement;
      if (trigger && trigger.isConnected && (!a || a === document.body || el.contains(a))) trigger.focus({ preventScroll: true });
    };
  }, []);
}
