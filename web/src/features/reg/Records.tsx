// 登记看板：档案、印章两个页签。拆自 Boards.tsx。
import { useState } from "preact/hooks";
import type { RegDash } from "../../lib/regtypes";
import { act } from "../../stores/reg";
import { Sec, Stat, Empty, VoidBtn, sum, live, md } from "./Boards";

// ---------- 档案 ----------
export function ArchiveBoard({ d }: { d: RegDash }) {
  const out = d.archives.filter((a) => !a.voided && !a.return_date).sort((a, b) => b.late_days - a.late_days || a.due_date.localeCompare(b.due_date));
  const late = out.filter((a) => a.late_days);
  const done = d.archives.filter((a) => a.return_date || a.voided);
  const byYear: Record<number, number> = {};
  for (const a of live(d.archives)) byYear[a.year] = (byYear[a.year] || 0) + 1;
  const maxY = Math.max(1, ...Object.values(byYear));
  const bans = d.bans.filter((b) => b.kind === "档案");
  return (
    <>
      <div class="rg-head"><h1>{out.length} 份在借{late.length ? `，${late.length} 份逾期` : ""}</h1>
        <p>借阅最长 1 个月；逾期的标红，归还后借阅人 1 个月内不能再借。</p></div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="在借档案" c={out.length} />
          {out.length === 0 ? <Empty>没有在借的档案。</Empty> : (
            <table class="rg-tbl">
              <thead><tr><th>借阅人</th><th className="num">年份</th><th>题名 / 档号</th><th class="num">借出</th><th class="num">应还</th><th /></tr></thead>
              <tbody>{out.map((a) => (
                <tr key={a.id} class={a.late_days ? "hot" : ""}>
                  <td>{a.borrower}<div class="mut sm">{a.dept}</div></td><td class="num">{a.year}</td>
                  <td>{a.title}<div class="mut sm">{a.reason}</div></td><td class="num">{md(a.borrow_date)}</td>
                  <td class="num">{md(a.due_date)}{a.late_days > 0 && <div><span class="tag red">逾期 {a.late_days} 天</span></div>}</td>
                  <td class="num"><VoidBtn table="archive" id={a.id} what={`${a.borrower}《${a.title}》${a.borrow_date}`} /></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
        <section>
          <Sec n="02" t="按档案年份借阅次数" />
          {Object.keys(byYear).length === 0 ? <Empty>这段时间没有借阅。</Empty> : (
            <div class="rg-bars">{d.years.map((y) => <div key={y} class="rg-bar"><span>{y} 年</span><i><b style={{ width: `${((byYear[y] || 0) / maxY) * 100}%` }} /></i><span class="n">{byYear[y] || 0}</span></div>)}</div>
          )}
          <div class="rg-gap" />
          <Sec n="03" t="禁借名单" c={bans.length} />
          {bans.length === 0 ? <Empty>没有人被禁借。</Empty> : (
            <table class="rg-tbl"><tbody>{bans.map((b, i) => (
              <tr key={i} class={b.live ? "hot" : ""}><td>{b.name}</td><td class="mut">{b.reason}</td><td class="num">{b.until}</td>
                <td class="num">{b.id ? <button class="btn sm ghost" type="button" onClick={() => void act("/api/reg/unban", { id: b.id }, "已解除")}>解除</button> : null}</td></tr>
            ))}</tbody></table>
          )}
        </section>
      </div>
      <div class="rg-gap" />
      <Sec n="04" t="已归还" c={`${done.length} 条`} />
      {done.length === 0 ? <Empty>这段时间没有归还记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>借阅人</th><th>题名 / 档号</th><th class="num">年份</th><th class="num">借出</th><th class="num">应还</th><th class="num">归还</th><th>归还人</th><th /></tr></thead>
          <tbody>{done.map((a) => (
            <tr key={a.id} class={a.voided ? "void" : ""}>
              <td>{a.borrower}</td><td>{a.title}</td><td class="num">{a.year}</td><td class="num">{md(a.borrow_date)}</td><td class="num">{md(a.due_date)}</td>
              <td class="num">{a.return_date ? md(a.return_date) : "—"}{a.return_date > a.due_date && <> <span class="tag red">逾期</span></>}</td><td>{a.returner}</td>
              <td class="num">{a.voided ? <span class="tag">已作废</span> : <VoidBtn table="archive" id={a.id} what={`${a.borrower}《${a.title}》`} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}

// ---------- 印章 ----------
export function SealBoard({ d }: { d: RegDash }) {
  const [co, setCo] = useState("");
  const [kind, setKind] = useState("");
  const logs = d.seal_logs.filter((x) => (!co || x.company === co) && (!kind || x.kind === kind));
  const ok = live(d.seal_logs);
  const cell = (c: string, k: string) => {
    const xs = ok.filter((x) => x.company === c && x.kind === k);
    const by: Record<string, number> = {};
    if (k === "项目章") for (const x of xs) by[x.seal] = (by[x.seal] || 0) + 1;
    return <Stat key={c + k} k={`${c} · ${k === "公章" ? "公章" : "项目章"}`} v={xs.length} u="次"
      d={k === "公章" ? `${sum(xs.map((x) => x.copies))} 份` : Object.entries(by).map(([s, n]) => `${s.replace(/项目章$/, "")} ${n}`).join(" · ") || `${sum(xs.map((x) => x.copies))} 份`} />;
  };
  return (
    <>
      <div class="rg-head"><h1>用印 {ok.length} 次</h1>
        <p>公章按审批表上领导最终同意的日期登记；项目章名称在“基础数据”里维护。</p></div>
      <div class="rg-stats four">{d.companies.flatMap((c) => ["公章", "项目章"].map((k) => cell(c, k)))}</div>
      <Sec n="01" t="用印台账" c={`${logs.length} 条`} tools={<>
        <select class="input rg-q" value={co} onChange={(e) => setCo((e.target as HTMLSelectElement).value)}><option value="">全部公司</option>{d.companies.map((c) => <option key={c}>{c}</option>)}</select>
        <select class="input rg-q" value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value)}><option value="">全部印章</option><option value="公章">公司公章</option><option value="项目章">项目章</option></select>
      </>} />
      {logs.length === 0 ? <Empty>这段时间没有用印记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>用印日期</th><th>公司</th><th>印章</th><th>申请人</th><th>用印内容</th><th class="num">份数</th><th>批准人</th><th>经办部门</th><th>经办人</th><th /></tr></thead>
          <tbody>{logs.map((x) => (
            <tr key={x.id} class={x.voided ? "void" : ""}>
              <td class="num l">{x.use_date}{x.use_time && " " + x.use_time}</td><td>{x.company}</td><td>{x.kind === "公章" ? "公司公章" : x.seal}</td>
              <td>{x.applicant}</td><td class="mut">{x.content}</td><td class="num">{x.copies}</td><td>{x.approver}</td><td>{x.dept}</td><td>{x.handler}</td>
              <td class="num">{x.voided ? <span class="tag">已作废</span> : <VoidBtn table="seal" id={x.id} what={`${x.use_date} ${x.company} ${x.kind === "公章" ? "公司公章" : x.seal} · ${x.content}`} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}
