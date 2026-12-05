// 新会话 / 空会话的起始页：常用任务一点就填进输入框，分配给自己的技能一点就选上。
import { Icon } from "../../lib/icons";
import { composerInput, mySkills, skill, skillLabel } from "../../stores/composer";

/** 综合部常做的几类事。文字故意留了要补的地方（【】），填进输入框后光标在末尾，改一改再发。 */
export const STARTERS: Array<{ icon: string; title: string; hint: string; text: string }> = [
  { icon: "steps", title: "汇总表格", hint: "几个 Excel 合成一张，按部门 / 月份统计",
    text: "帮我把附件里的几个 Excel 汇总成一张表，按【部门 / 月份】统计【金额 / 数量】，另存为新文件，不要改原文件。" },
  { icon: "edit", title: "写文书", hint: "通知、周报、会议纪要，按模板起草",
    text: "帮我起草一份【通知 / 周报 / 会议纪要】，内容是：【要点】。语气正式，控制在一页以内，存成 Word。" },
  { icon: "folder", title: "整理文件", hint: "批量改名、按类别归档、找重复",
    text: "帮我整理【文件夹】里的文件：按【日期 / 类别】分到子文件夹，文件名统一成【格式】，先列出计划给我确认再动手。" },
  { icon: "search", title: "核对资料", hint: "对比两份文件、查合同里的关键条款",
    text: "帮我核对【文件 A】和【文件 B】，列出不一致的地方（金额、日期、名称），做成表格。" },
];

export function Starter() {
  const skills = mySkills.value.slice(0, 8);
  const fill = (t: string) => composerInput.set(t);
  return (
    <section class="starter" aria-label="从这里开始">
      <div class="st-kicker">新会话</div>
      <h3>今天要交给 Claude 什么事？</h3>
      <p class="st-sub">写下要交给 Claude 的事，发送后从这里开始。也可以从下面挑一个改一改。</p>
      <div class="st-grid">
        {STARTERS.map((s) => (
          <button key={s.title} type="button" class="st-card" onClick={() => fill(s.text)}>
            <Icon name={s.icon} size={18} />
            <b>{s.title}</b>
            <span>{s.hint}</span>
          </button>
        ))}
      </div>
      {skills.length > 0 && (
        <div class="st-skills">
          <div class="st-h">我的技能</div>
          <div class="st-chips">
            {skills.map((s) => (
              <button key={s.name} type="button" class={"chip" + (skill.value === s.name ? " on" : "")}
                title={s.description || skillLabel(s)} onClick={() => { skill.value = s.name; composerInput.focus(); }}>
                <Icon name="puzzle" size={12} />{skillLabel(s)}
              </button>
            ))}
          </div>
        </div>
      )}
      <ul class="st-tips">
        <li><Icon name="clip" size={14} />点“引用文件”或打 <kbd>@</kbd> 把文件库里的文件交给 Claude</li>
        <li><Icon name="upload" size={14} />本机文件直接拖进窗口，截图用 <kbd>Ctrl</kbd>+<kbd>V</kbd> 粘贴</li>
      </ul>
    </section>
  );
}
