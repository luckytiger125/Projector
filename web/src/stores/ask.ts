// 提问面板（Claude 的选项卡片）的作答状态：选了哪项、填的“其他”和备注、在第几题，以及提交。拆自 chat.ts。
import { batch } from "@preact/signals";
import { post } from "../lib/api";
import type { AskState, Question } from "../lib/types";
import { askState, questions } from "./chat";
import { toast } from "./ui";

const answered = (a: { selected: string[]; other: string }): boolean => a.selected.length > 0 || a.other.trim().length > 0;
export const isAnswered = answered;

function freshAsk(q: Question): AskState {
  return { step: 0, ans: q.questions.map(() => ({ selected: [], other: "", note: "" })) };
}
/** 取某组问题的作答状态（没有就建一个）。只读；改动用下面的函数 */
export function askOf(q: Question): AskState {
  return askState.value[q.id] || freshAsk(q);
}
function updateAsk(q: Question, fn: (st: AskState) => void): void {
  const old = askOf(q);
  const st: AskState = { step: old.step, ans: old.ans.map((a) => ({ ...a, selected: [...a.selected] })) };
  fn(st);
  askState.value = { ...askState.value, [q.id]: st };
}

export function askSetStep(step: number): void {
  const q = questions.value[0]; if (!q) return;
  updateAsk(q, (st) => { st.step = step; });
}
export function askSetOther(text: string): void {
  const q = questions.value[0]; if (!q) return;
  updateAsk(q, (st) => {
    const a = st.ans[st.step];
    a.other = text;
    if (a.other.trim() && !q.questions[st.step].multi_select) a.selected = [];
  });
}
export function askSetNote(text: string): void {
  const q = questions.value[0]; if (!q) return;
  updateAsk(q, (st) => { st.ans[st.step].note = text; });
}

/** 按数字键或点选项。多选是切换；单选是选中并清掉“其他”，不是最后一题则 260ms 后自动下一题 */
export function askPick(i: number): void {
  const q = questions.value[0]; if (!q) return;
  const st0 = askOf(q), item = q.questions[st0.step], o = item.options[i];
  if (!o) return;
  if (item.multi_select) {
    updateAsk(q, (st) => {
      const a = st.ans[st.step];
      a.selected = a.selected.includes(o.label) ? a.selected.filter((x) => x !== o.label) : [...a.selected, o.label];
    });
  } else {
    updateAsk(q, (st) => { const a = st.ans[st.step]; a.selected = [o.label]; a.other = ""; });
    if (st0.step < q.questions.length - 1) {
      setTimeout(() => { if (questions.value[0] === q) updateAsk(q, (st) => { st.step++; }); }, 260);   // 单选自动下一题
    }
  }
}

/**
 * 提交（或跳过）当前这组问题。成功后从 questions 里移除并清掉作答状态；
 * 失败抛出的错误在这里转成提示条，返回 false。提交前的“跳过？”确认框由组件问。
 */
export async function askSubmit(skipped = false): Promise<boolean> {
  const q = questions.value[0];
  if (!q) return false;
  const st = askOf(q);
  try {
    await post("/api/questions/" + q.id, {
      skipped, answers: st.ans.map((a) => ({ selected: a.selected, other: a.other.trim(), note: a.note.trim() })),
    });
    batch(() => {
      questions.value = questions.value.filter((x) => x.id !== q.id);
      const { [q.id]: _gone, ...rest } = askState.value;
      askState.value = rest;
    });
    toast(skipped ? "已跳过，Claude 会自己判断" : "已回答，Claude 继续干活", "ok", 2200);
    return true;
  } catch (e) {
    toast((e as Error).message, "err");
    return false;
  }
}
