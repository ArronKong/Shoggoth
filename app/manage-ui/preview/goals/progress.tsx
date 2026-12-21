import { useState, type ReactNode } from "react";
import { Icon } from "./art";
import { avatars, me, metrics, weeks, type Branch, type Entry, type Goal } from "./examples";

export function Actor({ name, label = name }: { name: string; label?: string }) {
  return (
    <span className="actor">
      {avatars[name] ? (
        <img alt="" src={avatars[name]} />
      ) : (
        <span className="self">
          <Icon name="person" size={13} />
        </span>
      )}
      {label}
    </span>
  );
}

export function Timeline({ log, all = false }: { log: Entry[]; all?: boolean }) {
  return (
    <ol className="events">
      {log.slice(0, all ? undefined : 2).map(([time, name, text], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
        <li key={i}>
          <time>{time}</time>
          <Actor name={name} />
          <span data-selectable-text="">{text}</span>
        </li>
      ))}
    </ol>
  );
}

export function Focus({
  by,
  title,
  detail,
  children,
  quiet = false,
}: {
  by: string;
  title: string;
  detail: string;
  children?: ReactNode;
  quiet?: boolean;
}) {
  return (
    <section className={quiet ? "focus calm" : "focus"}>
      {avatars[by] ? (
        <img src={avatars[by]} alt={by} />
      ) : (
        <span className="focusIcon">
          <Icon name="flag" size={20} />
        </span>
      )}
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      {children && <div className="choices">{children}</div>}
    </section>
  );
}

const days = ["一", "二", "三", "四", "五", "六", "日"];
const symbols: Record<string, string> = {
  v: "已完成",
  x: "未完成",
  "?": "待确认",
  o: "未到时间",
  " ": "无安排",
};
function Day({ value }: { value: string }) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes
    <span className="day" data-day={value} aria-label={symbols[value]} title={symbols[value]}>
      {value === "v" || value === "x" ? (
        <Icon name={value === "v" ? "check" : "no"} size={14} />
      ) : value === "?" ? (
        "?"
      ) : null}
    </span>
  );
}

function totals(row: string) {
  const slots = row.replaceAll(" ", "");
  return { achieved: slots.split("v").length - 1, planned: slots.length, slots };
}

function Legend() {
  return (
    <div className="legend">
      {["v", "?", "x", "o"].map((key) => (
        <span key={key}>
          <Day value={key} />
          {symbols[key]}
        </span>
      ))}
    </div>
  );
}

export function FourWeeks({ team, today }: { team: Branch[]; today: string }) {
  return (
    <section className="section">
      <div className="sectionLine">
        <h3>近四周</h3>
        <span className="mutedText">11 月 23 日至 12 月 20 日</span>
      </div>
      <table className="trend">
        <thead>
          <tr>
            <th scope="col">周次</th>
            {team.map((b) => (
              <th key={b.title} scope="col">
                {b.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...weeks].reverse().map(({ period, rows }, i) => (
            <tr key={period}>
              <th scope="row">{i === 3 ? "本周" : period}</th>
              {rows.map((raw, j) => {
                const { achieved, planned, slots } = totals(raw.replace("?", today));
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  <td key={j}>
                    <span className="bars">
                      {[...slots].map((v, k) => (
                        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes
                        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                        <span key={k} data-day={v} title={symbols[v]} aria-label={symbols[v]} />
                      ))}
                    </span>
                    {achieved} / {planned}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <Legend />
    </section>
  );
}

export function Weekly({ team, today, onDay }: { team: Branch[]; today: string; onDay(): void }) {
  const [week, setWeek] = useState(0);
  const [open, setOpen] = useState(-1);
  const { period, rows } = weeks[week];
  return (
    <section className="section">
      <div className="sectionLine">
        <h3>{week ? "第 " + (weeks.length - week) + " 周进展" : "本周进展"}</h3>
        <div className="weekSelect">
          <button
            type="button"
            className="plain"
            aria-label="上一周"
            disabled={week === weeks.length - 1}
            onClick={() => setWeek(week + 1)}
          >
            <Icon name="left" size={14} />
          </button>
          <span aria-live="polite">{period}</span>
          <button
            type="button"
            className="plain"
            aria-label="下一周"
            disabled={!week}
            onClick={() => setWeek(week - 1)}
          >
            <Icon name="right" size={14} />
          </button>
        </div>
      </div>
      <div className="weekgrid dayNames">
        <span>子目标 / 负责人</span>
        {days.map((d, i) => (
          <span key={d} className={!week && i === 4 ? "today" : ""}>
            {!week && i === 4 ? "今天" : "周" + d}
          </span>
        ))}
        <span>完成情况</span>
      </div>
      {team.map((branch, index) => {
        const row = rows[index].replace("?", today);
        const { achieved, planned } = totals(row);
        const expanded = open === index;
        return (
          <div key={branch.title} className="branch">
            <button
              type="button"
              className="plain weekgrid habit"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? -1 : index)}
            >
              <span className="habitTitle">
                <strong>{branch.title}</strong>
                <Actor name={branch.lead} />
              </span>
              {[...row].map((value, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <Day key={i} value={value} />
              ))}
              <span className="ratio">
                <b>{achieved}</b> / {planned} {index === 2 ? "天" : "次"}
                <Icon name={expanded ? "down" : "right"} size={13} />
              </span>
            </button>
            {expanded && (
              <div className="inset">
                <p>{branch.plan}</p>
                <p>
                  {index === 1 && branch.lead !== "营养助理"
                    ? "整理完成并确认后计入本周记录。"
                    : branch.evidence}
                </p>
                <p>
                  {[...row]
                    .map((v, i) => (v !== " " ? "周" + days[i] + " " + symbols[v] : null))
                    .filter(Boolean)
                    .join("  ·  ")}
                </p>
                {!week && !index && (
                  <button type="button" className="btn-subtle btn-sm" onClick={onDay}>
                    查看周五记录
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      <Legend />
    </section>
  );
}

export function Results({ review, show }: { review: string; show(index: number): void }) {
  return (
    <section className="section">
      <div className="sectionLine">
        <h3>关键结果</h3>
        <span className="mutedText">3 项均需达标</span>
      </div>
      <div className="metricGrid dayNames">
        <span>验收指标</span>
        <span>基线</span>
        <span>当前</span>
        <span>目标</span>
        <span>状态</span>
      </div>
      {metrics.map((item, i) => (
        <button
          type="button"
          key={item.label}
          className="plain metricGrid metric"
          onClick={() => show(i)}
        >
          <strong>{item.label}</strong>
          <span>{item.base}</span>
          <b>{item.now}</b>
          <span>{item.target}</span>
          <span data-pass={i === 1 || (i === 2 && review === "已通过")}>
            {i === 2 ? review : item.state}
            <Icon name="right" size={13} />
          </span>
        </button>
      ))}
    </section>
  );
}

export function Facts({ data }: { data: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {data.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OtherProgress({
  goal,
  count,
  add,
  source,
}: {
  goal: Goal;
  count: number;
  add(): void;
  source(): void;
}) {
  const { id, state } = goal;
  if (id === "code" || id === "research")
    return (
      <section className="section">
        <div className="sectionLine">
          <h3>{id === "code" ? "会话执行情况" : "看板执行情况"}</h3>
          <button type="button" className="plain smallLink" onClick={source}>
            查看原始要求
            <Icon name="right" size={13} />
          </button>
        </div>
        {id === "code" ? (
          <Facts
            data={[
              ["原会话", "消息可靠性 · Codex"],
              ["目标状态", state === "paused" ? "已暂停" : "执行中"],
              ["已用时间", "24 分 10 秒"],
              [
                "Token 用量",
                <span key="usage" className="usage">
                  <progress max={80000} value={28650} />
                  28,650 / 80,000
                </span>,
              ],
              ["最近更新", goal.log[0][0]],
            ]}
          />
        ) : (
          <Facts
            data={[
              ["来源", "Hermes · 产品调研看板"],
              ["任务状态", "进行中"],
              ["目标模式", "已开启"],
              ["最大轮数", "12 轮"],
              ["最近更新", goal.log[0][0]],
            ]}
          />
        )}
      </section>
    );
  const reading = id === "reading";
  const max = reading ? 24 : 8;
  if (reading || id === "writing")
    return (
      <section className="section">
        <div className="sectionLine">
          <h3>{reading ? "年度阅读" : "初稿进度"}</h3>
          <span>
            {count} / {max} {reading ? "本" : "章"}
          </span>
        </div>
        <div className="books">
          {Array.from({ length: max }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
            <span key={i} data-on={i < count}>
              {i + 1}
            </span>
          ))}
        </div>
        {state === "active" && count < max && (
          <button type="button" className="btn-subtle btn-md" onClick={add}>
            <Icon name="plus" />
            {reading ? "记录读完的书" : "确认完成下一章"}
          </button>
        )}
      </section>
    );
  return (
    <section className="section">
      <h3>目标详情</h3>
      <Facts
        data={[
          ["目标归属", goal.owner],
          ["负责人", <Actor key="lead" name={goal.lead} />],
          ["约定", goal.request],
          ["验收人", me],
        ]}
      />
      {state === "active" && (
        <button type="button" className="btn-subtle btn-md" onClick={add}>
          记录进展
        </button>
      )}
    </section>
  );
}
