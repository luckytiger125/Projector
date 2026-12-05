import { render } from "preact";
import { useRef, useState } from "preact/hooks";
import { afterEach, describe, expect, it } from "vitest";
import { useMenuKeys } from "./hooks";

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
let host: HTMLElement;

function Menu({ close }: { close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuKeys(ref, close);
  return (
    <div ref={ref} class="m">
      <button id="a">A</button>
      <button id="b" disabled>B</button>
      <div id="c" role="menuitem" onClick={() => { (window as any).__picked = "c"; }}>C</div>
    </div>
  );
}
function Host() {
  const [open, setOpen] = useState(false);
  return <div><button id="t" onClick={() => setOpen(!open)}>T</button>{open && <Menu close={() => setOpen(false)} />}</div>;
}
const key = (k: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

afterEach(() => { render(null, host); host.remove(); });

describe("useMenuKeys", () => {
  it("打开时焦点到第一项，方向键跳过禁用项循环，Enter 点中非按钮项，Esc 关闭并把焦点还给按钮", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    render(<Host />, host);
    const t = host.querySelector<HTMLButtonElement>("#t")!;
    t.focus(); t.click(); await tick();
    expect(host.querySelector(".m")!.getAttribute("role")).toBe("menu");
    expect(document.activeElement?.id).toBe("a");
    key("ArrowDown"); expect(document.activeElement?.id).toBe("c");
    key("ArrowDown"); expect(document.activeElement?.id).toBe("a");
    key("ArrowUp"); expect(document.activeElement?.id).toBe("c");
    key("Enter"); expect((window as any).__picked).toBe("c");
    key("Escape"); await tick();
    expect(host.querySelector(".m")).toBeNull();
    expect(document.activeElement).toBe(t);
  });
});
