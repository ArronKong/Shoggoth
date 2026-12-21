import { Fragment, useState } from "react";
import {
  Agent,
  Icon,
  NewButton,
  Stamp,
  State,
  metrics,
  origin,
  useGoals,
  type Goal,
} from "./model";
import "./ledger.css";

const groups = ["全部", "待我处理", "进行中", "已暂停", "已达成"];
const depth = (g: Goal) => (g.id === "product" || g.id === "health" ? 3 : 0);
function Measure({ g }: { g: Goal }) {
  const m = useGoals();
  if (g.id === "reading" || g.id === "writing") {
    const [n, total] = g.id === "reading" ? [m.read, 24] : [m.chapters, 8];
    return (
      <span className="measure">
        <span>
          <i style={{ width: (n / total) * 100 + "%" }} />
        </span>
        {n} / {total} {g.id === "reading" ? "本" : "章"}
      </span>
    );
  }
  if (g.id === "product" || g.id === "health")
    return <span>{g.id === "health" ? "运动 " + m.stats[0] : "成功率 91.2%"}</span>;
  return <span>{m.summary(g)}</span>;
}
export function Ledger() {
  const m = useGoals();
  const [query, search] = useState("");
  const [lead, setLead] = useState("");
  const [state, setState] = useState("全部");
  const [sort, order] = useState(0);
  const [expanded, setExpanded] = useState(["health"]);
  const [compact, tight] = useState(false);
  const value = (g: Goal) =>
    sort === 1
      ? g.title
      : sort === 2
        ? String(groups.indexOf(m.state(g)))
        : sort === 3
          ? g.lead
          : sort === 4
            ? origin(g.id)
            : "";
  const matches = m.goals.filter((g) => {
    const parts = g.id === "health" ? m.team : [];
    return (
      [g.lead, ...parts.map((b) => b.lead)].some((name) => !lead || name === lead) &&
      [
        g.title,
        g.lead,
        origin(g.id),
        ...parts.flatMap((b) => [b.title, b.lead]),
        ...(g.id === "product" ? metrics.map((x) => x.label) : []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    );
  });
  const rows = matches
    .filter((g) => state === "全部" || m.state(g) === state)
    .sort((a, b) => value(a).localeCompare(value(b), "zh-CN"));
  const expandable = rows.filter(depth).map((g) => g.id);
  const openAll = expandable.every((id) => expanded.includes(id));
  function toggle(id: string) {
    setExpanded(expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id]);
  }
  function reset() {
    setState("全部");
    setLead("");
    search("");
    order(0);
  }
  function child(g: Goal, i: number) {
    const health = g.id === "health";
    const b = m.team[i],
      k = metrics[i];
    const action = () =>
      health ? m.open("delegate", g.id, i) : m.open(i === 2 ? "review" : "metric", g.id, i);
    const outcome = health
      ? [m.workout, "本周还剩 1 次", "今晚待记录"][i]
      : i === 2
        ? m.review
        : k.state;
    return (
      <tr className="leaf" key={i}>
        <td>
          <button type="button" onClick={action}>
            <i />
            {health ? b.title : k.label}
          </button>
        </td>
        <td>{g.state === "paused" ? "已暂停" : outcome}</td>
        <td>
          <button type="button" className="inlineActor" onClick={action}>
            <Agent name={health ? b.lead : g.lead} />
            {health && <Icon name="edit" size={13} />}
          </button>
        </td>
        <td>{health ? m.stats[i] : k.now + " / " + k.target}</td>
        <td>{health ? b.shared : "关键结果"}</td>
        <td>
          <button type="button" className="blueLink" onClick={action}>
            {health ? "调整分工" : "查看证据"}
          </button>
        </td>
      </tr>
    );
  }
  return (
    <main className="ledger" data-compact={compact}>
      <header className="row">
        <div>
          <h1>目标清单</h1>
          <p>
            共 {m.goals.length} 项主目标，{m.attention.length} 项等你处理
          </p>
        </div>
        <NewButton />
      </header>
      <div className="ledgerTools">
        <nav>
          {groups.map((group) => (
            <button
              type="button"
              key={group}
              aria-pressed={state === group}
              onClick={() => setState(group)}
            >
              {group}
              <small>
                {matches.filter((g) => group === "全部" || m.state(g) === group).length}
              </small>
            </button>
          ))}
        </nav>
        <div className="row">
          <input
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="搜索目标、助理或来源"
            aria-label="搜索目标"
          />
          <select value={lead} onChange={(e) => setLead(e.target.value)} aria-label="负责人">
            <option value="">全部负责人</option>
            {[...new Set([...m.goals.map((g) => g.lead), ...m.team.map((b) => b.lead)])].map(
              (name) => (
                <option key={name}>{name}</option>
              ),
            )}
          </select>
          <button type="button" className="lineBtn" onClick={() => tight(!compact)}>
            <Icon name="filter" />
            {compact ? "标准" : "紧凑"}
          </button>
        </div>
      </div>
      <div className="tableBox">
        <table>
          <thead>
            <tr>
              {["目标名称", "状态", "负责人", "当前进展", "来源 / 共享", "操作"].map((label, i) => {
                const by = [1, 2, 3, 0, 4, 0][i];
                return (
                  <th key={label}>
                    {by ? (
                      <button type="button" onClick={() => order(sort === by ? 0 : by)}>
                        {label}
                        <span>{sort === by ? "↑" : "↕"}</span>
                      </button>
                    ) : (
                      label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <Fragment key={g.id}>
                <tr>
                  <td>
                    <div className="row titleCell">
                      {depth(g) ? (
                        <button
                          type="button"
                          aria-label={"展开或收起" + g.title}
                          aria-expanded={expanded.includes(g.id)}
                          className="ico"
                          onClick={() => toggle(g.id)}
                        >
                          <Icon name={expanded.includes(g.id) ? "down" : "right"} size={14} />
                        </button>
                      ) : (
                        <span className="indent" />
                      )}
                      <button type="button" onClick={() => m.detail(g.id)}>
                        <Stamp name={g.mark} />
                        <b>{g.title}</b>
                      </button>
                    </div>
                  </td>
                  <td>
                    <State g={g} />
                  </td>
                  <td>
                    <Agent name={g.lead} />
                  </td>
                  <td>
                    <Measure g={g} />
                  </td>
                  <td>{origin(g.id)}</td>
                  <td>
                    <button
                      type="button"
                      className={m.pending(g) ? "lightBlue" : "blueLink"}
                      onClick={() => m.act(g)}
                    >
                      {m.actionName(g)}
                    </button>
                  </td>
                </tr>
                {expanded.includes(g.id) && Array.from({ length: depth(g) }, (_, i) => child(g, i))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <div className="emptyMatches">
          没有匹配的目标。
          <button type="button" className="blueLink" onClick={reset}>
            清除筛选
          </button>
        </div>
      )}
      <footer className="row">
        <span>
          显示 {rows.length} / {m.goals.length} 项
        </span>
        {!!expandable.length && (
          <button type="button" onClick={() => setExpanded(openAll ? [] : expandable)}>
            <Icon name="branch" size={14} />
            {openAll ? "全部收起" : "全部展开"}
          </button>
        )}
        {(query || lead || state !== "全部" || !!sort) && (
          <button type="button" onClick={reset}>
            重置筛选和排序
          </button>
        )}
      </footer>
    </main>
  );
}
