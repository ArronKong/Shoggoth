import { useState, type CSSProperties } from "react";
import { weeks } from "../goals/examples";
import { Agent, AllButton, Icon, NewButton, tone, useGoals } from "./model";
import "./calendar.css";

type Event = {
  date: number;
  id: string;
  name: string;
  time: string;
  by: string;
  status: string;
  kind?: "train" | "review";
};
const dateOf = (month: number, day: number) => Date.UTC(2026, month - 1, day);
const today = dateOf(12, 18);
const shortNames = ["运动", "饮食", "作息"];
const weekdays = "一二三四五六日";
const weekday = (stamp: number) => (new Date(stamp).getUTCDay() + 6) % 7;
export function Calendar() {
  const m = useGoals();
  const [selected, select] = useState(today);
  const [filter, setFilter] = useState("all");
  const when = new Date(selected);
  const month = when.getUTCMonth() + 1;
  const first = Date.UTC(when.getUTCFullYear(), month - 1, 1);
  const offset = weekday(first);
  const day = (n: number) => new Date(first + 86400000 * (n - offset));
  const numDays = new Date(Date.UTC(when.getUTCFullYear(), month, 0)).getUTCDate();
  const rows = Math.ceil((numDays + offset) / 7);
  const events: Event[] = [];
  weeks.forEach(({ rows }, w) => {
    rows.forEach((row, b) => {
      [...row].forEach((item, d) => {
        if (item === " ") return;
        const date = dateOf(12, 14 - w * 7 + d);
        const status =
          item === "?" ? m.workout : item === "v" ? "已完成" : item === "x" ? "未完成" : "待开始";
        events.push({
          date,
          id: "health",
          name: m.team[b].title,
          time: ["18:30", "20:15", "23:00"][b],
          by: m.team[b].lead,
          status,
          kind: date === today && b === 0 ? "train" : undefined,
        });
      });
    });
    events.push({
      date: dateOf(12, 20 - w * 7),
      name: "每周复盘",
      time: "20:00",
      by: "小助手",
      status: w === 0 ? "待开始" : "已完成",
      id: "health",
    });
  });
  for (const g of m.goals) {
    if (g.id === "health") continue;
    g.log.forEach(([date, by, text], i) => {
      const match = date.match(/(\d+) 月 (\d+) 日/);
      const stamp = match
        ? dateOf(+match[1], +match[2])
        : date.startsWith("昨天")
          ? dateOf(12, 17)
          : today;
      if (date === "刚刚" && g.id === "product") return;
      const isReview = g.id === "product" && date.includes("15:20");
      const name = isReview
        ? "关键路径验收"
        : g.id === "product"
          ? date.includes("昨天")
            ? "成功率达标"
            : "性能复测"
          : g.id === "reading"
            ? text.split(/[，。]/)[0]
            : g.id === "code"
              ? "弱网重连验证"
              : g.id === "research"
                ? "核对竞品来源"
                : g.title;
      if (["research", "code"].includes(g.id) && i > 0) return;
      events.push({
        id: g.id,
        date: stamp,
        name,
        by,
        time: date.match(/\d\d:\d\d/)?.[0] || (date === "刚刚" ? "18:45" : "全天"),
        kind: isReview ? "review" : undefined,
        status: isReview ? m.review : ["research", "code"].includes(g.id) ? m.state(g) : "已记录",
      });
    });
  }
  events.push(
    {
      date: dateOf(12, 25),
      id: "product",
      name: "核对两周成功率",
      time: "18:00",
      by: "产品助理",
      status: "待开始",
    },
    {
      date: dateOf(12, 31),
      id: "reading",
      name: "年度阅读回顾",
      time: "19:00",
      by: "我",
      status: "待开始",
    },
  );
  const matches = events.filter(
    (e) =>
      filter === "all" ||
      (filter === "pending" ? e.kind && m.pending(m.goal(e.id)) : filter === e.id),
  );
  const selectedRows = matches
    .filter((e) => e.date === selected)
    .sort((a, b) => a.time.localeCompare(b.time));
  const shift = (inc: number) => select(Date.UTC(when.getUTCFullYear(), month - 1 + inc, 1));
  const tint = (e: Event) =>
    ({
      "--dot":
        e.id === "health"
          ? ["#7950bc", "#1a886f", "#3a6ba1"][m.team.findIndex((b) => b.title === e.name)] ||
            "#9960bb"
          : tone(e.id),
    }) as CSSProperties;
  const label = (e: Event) =>
    m.goal(e.id).state === "paused" && e.date >= today ? "已暂停" : e.status;
  function open(e: Event) {
    if (e.kind && m.goal(e.id).state === "active")
      m.open(e.kind === "train" ? "workout" : "review", e.id);
    else m.detail(e.id);
  }
  return (
    <main className="calendar">
      <header>
        <h1>进度日历</h1>
        <AllButton />
        <NewButton />
      </header>
      <div className="calWrap">
        <section className="month">
          <div className="calControls">
            <h2>
              {when.getUTCFullYear()} 年 {month} 月
            </h2>
            <button type="button" className="ico" aria-label="上个月" onClick={() => shift(-1)}>
              <Icon name="left" />
            </button>
            <button type="button" className="ico" aria-label="下个月" onClick={() => shift(1)}>
              <Icon name="right" />
            </button>
            <button
              type="button"
              className="lineBtn"
              onClick={() => {
                select(today);
                setFilter("all");
              }}
            >
              今天
            </button>
            <select
              value={filter}
              aria-label="筛选日历"
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">全部日程</option>
              <option value="pending">只看待处理</option>
              {m.goals
                .filter((g) => events.some((e) => e.id === g.id))
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
            </select>
          </div>
          <div
            className="monthGrid"
            style={{ gridTemplateRows: "32px repeat(" + rows + ",minmax(84px,1fr))" }}
          >
            {[...weekdays].map((w) => (
              <span className="dayLabel" key={w}>
                周{w}
              </span>
            ))}
            {Array.from({ length: rows * 7 }, (_, i) => {
              const curr = day(i),
                date = curr.getTime();
              const agenda = matches
                .filter((e) => e.date === date)
                .sort((a, b) => Number(!!b.kind) - Number(!!a.kind));
              return (
                <button
                  type="button"
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  key={i}
                  className="dateCell"
                  data-off={month !== curr.getUTCMonth() + 1}
                  data-today={today === date}
                  aria-label={
                    curr.getUTCMonth() +
                    1 +
                    " 月 " +
                    curr.getUTCDate() +
                    " 日，" +
                    agenda.length +
                    " 项"
                  }
                  aria-pressed={date === selected}
                  onClick={() => select(date)}
                >
                  <b>{curr.getUTCDate()}</b>
                  <span className="tags">
                    {agenda.slice(0, 2).map((e, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      <span key={j} className="calTag" style={tint(e)}>
                        <i />
                        {e.name}
                      </span>
                    ))}
                  </span>
                  {agenda.length > 2 && <small>+{agenda.length - 2}</small>}
                </button>
              );
            })}
          </div>
          <div className="calKey">
            {[...shortNames, "阅读"].map((label, i) => (
              <span key={label}>
                <i style={{ background: ["#7950bc", "#1a886f", "#3a6ba1", "#c87a23"][i] }} />
                {label}
              </span>
            ))}
          </div>
        </section>
        <aside className="agenda">
          <div className="dayHero">
            <span>
              {month} 月 · 星期{weekdays[weekday(selected)]}
            </span>
            <b>{String(when.getUTCDate()).padStart(2, "0")}</b>
            <span>
              {selected === today ? "今天 · " : ""}
              {selectedRows.length} 项日程
            </span>
            <svg viewBox="0 0 120 130" fill="none" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <ellipse
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  key={i}
                  cx="60"
                  cy="65"
                  rx="21"
                  ry="57"
                  transform={"rotate(" + i * 15 + " 60 65)"}
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
              ))}
            </svg>
          </div>
          <h3>当日安排</h3>
          {selectedRows.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
            <button type="button" key={i} className="event" onClick={() => open(e)} style={tint(e)}>
              <span className="row">
                <i />
                {e.time}
                <span data-pending={!!e.kind && m.pending(m.goal(e.id))}>{label(e)}</span>
              </span>
              <b>
                {e.name}
                <Icon name="right" size={13} />
              </b>
              <Agent name={e.by} />
            </button>
          ))}
          {!selectedRows.length && (
            <div className="clearDay">
              <Icon name="cal" size={26} />
              <p>这天没有匹配的日程</p>
              <button
                type="button"
                className="lineBtn"
                onClick={() => {
                  setFilter("all");
                  select(today);
                }}
              >
                回到今天
              </button>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
