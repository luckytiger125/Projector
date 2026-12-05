// 空状态和加载占位。空状态：图标 + 一句话 + 可选的下一步按钮；加载占位：几条灰色骨架，代替“读取中…”。
import type { ComponentChildren } from "preact";
import { Icon } from "../lib/icons";

export interface EmptyProps {
  icon?: string;
  title: ComponentChildren;
  hint?: ComponentChildren;
  /** 下一步按钮（比如“新会话”“上传文件”） */
  action?: { label: string; icon?: string; onClick: () => void };
  /** 紧凑：侧栏、小列里用 */
  compact?: boolean;
}

export function EmptyState({ icon = "sparkle", title, hint, action, compact }: EmptyProps) {
  return (
    <div class={"empty-state" + (compact ? " compact" : "")}>
      <span class="es-ic"><Icon name={icon} size={compact ? 16 : 20} /></span>
      <div class="es-t">{title}</div>
      {hint ? <div class="es-h">{hint}</div> : null}
      {action ? (
        <button type="button" class="btn sm" onClick={action.onClick}>
          {action.icon ? <Icon name={action.icon} size={14} /> : null}{action.label}
        </button>
      ) : null}
    </div>
  );
}

/** 加载占位：rows 条灰条，宽度错落。读屏读到“读取中” */
export function Skeleton({ rows = 4, class: cls }: { rows?: number; class?: string }) {
  return (
    <div class={"skel" + (cls ? " " + cls : "")} role="status" aria-label="读取中" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => <i key={i} style={`width:${[92, 74, 86, 60, 80, 68][i % 6]}%`} />)}
    </div>
  );
}
