import { useState } from "react";
import { Agent, Icon, NewButton, Stamp, State, useGoals, type Goal } from "./model";
import "./board.css";

const groups = ["优先关注", "持续推进", "稍后查看"];
const initial = [
  ["health", "product"],
  ["reading", "code"],
  ["research", "writing"],
];
const colors = ["#ec9963", "#6fae98", "#e5ba60", "#98b0e3", "#df857d", "#b0a3d6"];
function Snapshot({ g }: { g: Goal }) {
  const m = useGoals();
  switch (g.id) {
    case "health":
      return (
        <div className="strides">
          {[..."一二三四五六日"].map((d, i) => (
            <span key={d}>
              周{d}
              <i data-state={i === 4 ? m.workout : i === 0 || i === 2 ? "已完成" : ""}>
                {i === 4 && m.workout === "待确认" ? (
                  "?"
                ) : i === 4 && m.workout === "未完成" ? (
                  "×"
                ) : i === 0 || i === 2 || (i === 4 && m.trained === 3) ? (
                  <Icon name="check" size={15} />
                ) : null}
              </i>
            </span>
          ))}
        </div>
      );
    case "product":
      return (
        <div className="resultsMini">
          {[
            ["首次任务成功率", "91.2%"],
            ["有效回复 P95", "3.8 秒"],
            ["关键路径", "12 / 12"],
          ].map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
      );
    case "reading":
      return (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes
        <div className="shelf" aria-label={m.summary(g)}>
          {Array.from({ length: 24 }, (_, i) => (
            <i
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              key={i}
              style={
                i < m.read
                  ? { height: 30 + ((i * 7) % 19), background: colors[(i + (i % 5)) % 6] }
                  : {}
              }
            />
          ))}
        </div>
      );
    case "code":
      return (
        <div className="terminal">
          <div>
            <i />
            <i />
            <i />
            　消息可靠性
          </div>
          <b>✓</b>　调整消息游标
          <br />
          <em>›</em>　{g.state === "paused" ? "会话已暂停" : "验证弱网重连"}
          <span>_</span>
        </div>
      );
    case "research":
      return (
        <div className="sources">
          <div>
            <Icon name="note" size={20} />
          </div>
          <div>
            <Icon name="note" size={20} />
          </div>
          <div>
            <Icon name="note" size={20} />
          </div>
          <span>3 份更新日志</span>
        </div>
      );
    case "writing":
      return (
        <div className="chapters">
          {Array.from({ length: 8 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
            <span key={i} data-on={i < m.chapters}>
              {i + 1}
            </span>
          ))}
        </div>
      );
    default:
      return null;
  }
}
export function Board() {
  const m = useGoals();
  const [lanes, setLanes] = useState(initial);
  const [priority, setPriority] = useState(true);
  const [target, setTarget] = useState("");
  const [dragging, setDragging] = useState("");
  const [moveId, setMoveId] = useState("");
  const [scope, setScope] = useState("全部");
  const current = m.goals.filter(
    (g) =>
      g.state !== "done" &&
      (scope === "全部" || (scope === "我负责" ? g.lead === "我" : g.lead !== "我")),
  );
  const available = lanes.map((ids, i) =>
    [
      ...(i === 0 ? current.filter((g) => !lanes.flat().includes(g.id)).map((g) => g.id) : []),
      ...ids,
    ].filter((id) => current.some((g) => g.id === id)),
  );
  function move(id: string, lane: number, before?: string) {
    if (!id || !priority || id === before) return;
    const next = lanes.map((ids) => ids.filter((x) => x !== id));
    const insert = before ? next[lane].indexOf(before) : -1;
    next[lane].splice(insert < 0 ? next[lane].length : insert, 0, id);
    setLanes(next);
    setMoveId("");
    m.notify("已调整关注顺序，目标状态保持不变");
  }
  function reset() {
    setDragging("");
    setTarget("");
  }
  return (
    <main className="board">
      <header className="row">
        <div>
          <h1>目标看板</h1>
          <p>
            {current.length} 个目标　·　{current.filter(m.pending).length} 项待处理
          </p>
        </div>
        <button type="button" className="lineBtn" onClick={() => m.open("all")}>
          <Icon name="history" />
          全部与历史
        </button>
        <NewButton />
      </header>
      <div className="options row">
        <div className="segB">
          {["优先级", "执行状态"].map((label, i) => (
            <button
              type="button"
              key={label}
              aria-pressed={priority === (i === 0)}
              onClick={() => {
                setPriority(!i);
                setMoveId("");
              }}
            >
              <Icon name={i ? "clock" : "flag"} size={14} />
              {label}
            </button>
          ))}
        </div>
        {priority && <small>拖动卡片调整顺序</small>}
        <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="看板负责人">
          <option value="全部">全部负责人</option>
          <option>我负责</option>
          <option>助理负责</option>
        </select>
      </div>
      <div className="lanes">
        {(priority ? groups : ["待我处理", "进行中", "已暂停"]).map((lane, i) => {
          const rows = priority
            ? available[i].map(m.goal)
            : current.filter((g) => m.state(g) === lane);
          // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
            <section
              key={lane}
              data-drag={target === lane}
              onDragOver={(e) => {
                if (dragging) {
                  e.preventDefault();
                  setTarget(lane);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                move(dragging, i);
                reset();
              }}
            >
              <h3>
                <i />
                {lane}
                <small>{rows.length}</small>
              </h3>
              {rows.map((g) => (
                <article
                  key={g.id}
                  draggable={priority}
                  className="ticket"
                  data-card={g.id}
                  data-dragging={dragging === g.id}
                  data-hovered={target === g.id}
                  onDragStart={(e) => {
                    setDragging(g.id);
                    e.dataTransfer.setData("text/plain", g.id);
                  }}
                  onDragEnd={reset}
                  onDragOver={(e) => {
                    if (dragging) {
                      e.stopPropagation();
                      e.preventDefault();
                      setTarget(g.id);
                    }
                  }}
                  onDrop={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    move(dragging, i, g.id);
                    reset();
                  }}
                >
                  <div className="row cap">
                    <State g={g} />
                    {priority && (
                      <button
                        type="button"
                        className="ico"
                        aria-label={"移动" + g.title}
                        aria-expanded={moveId === g.id}
                        onClick={() => setMoveId(moveId === g.id ? "" : g.id)}
                      >
                        <Icon name="more" size={18} />
                      </button>
                    )}
                  </div>
                  {priority && moveId === g.id && (
                    <div className="moveList">
                      {groups.map((s, j) => (
                        <button type="button" key={s} onClick={() => move(g.id, j)}>
                          {i === j ? "移至本列末尾" : "移至" + s}
                        </button>
                      ))}
                    </div>
                  )}
                  <button type="button" className="ticketBody" onClick={() => m.detail(g.id)}>
                    <span className="row">
                      <Stamp name={g.mark} />
                      <strong>{g.title}</strong>
                    </span>
                    <span className="captionB">{m.summary(g)}</span>
                    <Snapshot g={g} />
                  </button>
                  <footer>
                    <Agent name={g.lead} />
                    <button
                      type="button"
                      className={m.pending(g) ? "solid" : "lineBtn"}
                      onClick={() => m.act(g)}
                    >
                      {m.actionName(g)}
                    </button>
                  </footer>
                </article>
              ))}
              {!rows.length && (
                <div className="drop">{priority ? "拖动目标到这里" : "暂无目标"}</div>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
