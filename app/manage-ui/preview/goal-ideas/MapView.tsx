import { useEffect, useRef, useState } from "react";
import { Agent, Icon, NewButton, Stamp, metrics, origin, useGoals } from "./model";
import "./map.css";

export function MapView() {
  const m = useGoals();
  const [id, setId] = useState("health");
  const [node, pick] = useState(0);
  const [zoom, scale] = useState(1);
  const [fit, autoFit] = useState(1);
  const [vertical, stack] = useState(false);
  const [offset, move] = useState([0, 0]);
  const drag = useRef<number[] | null>(null);
  const el = useRef<HTMLDivElement>(null);
  const g = m.goal(id);
  const reset = () => {
    move([0, 0]);
    scale(1);
  };
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) => {
      if (!r.width) return;
      const small = r.width < 545;
      stack(small);
      autoFit(
        small
          ? Math.min(1.1, (r.width - 22) / 360)
          : Math.min(1.14, (r.width - 48) / 830, (r.height - 106) / 484),
      );
    });
    observer.observe(el.current!);
    return () => observer.disconnect();
  }, []);
  const parts =
    id === "health"
      ? m.team.map((b, i) => ({
          ...b,
          result: m.stats[i],
          label: i === 0 ? m.workout : i === 1 ? "周六继续" : "今晚继续",
        }))
      : id === "product"
        ? metrics.map((metric, i) => ({
            title: metric.label,
            owner: g.owner,
            lead: g.lead,
            plan: metric.rule,
            evidence: metric.proof,
            result: metric.now,
            shared: "产品助理独立负责",
            label: i === 2 ? m.review : metric.state,
          }))
        : [
            {
              title: origin(id),
              owner: g.owner,
              lead: g.lead,
              plan: g.next,
              evidence: g.log[0][2],
              result: m.summary(g),
              shared: "仅目标负责人",
              label: m.state(g),
            },
          ];
  const current = parts[node];
  const y = (index: number) =>
    vertical ? 140 + index * 108 : parts.length === 1 ? 242 : 64 + index * 178;
  function jump(to: string) {
    setId(to);
    pick(0);
    reset();
  }
  const action = () => {
    if (g.state !== "active") return m.act(g);
    if (id === "product") return m.open(node === 2 ? "review" : "metric", id, node);
    if (id === "health" && node > 0) return m.open("delegate", id, node);
    m.act(g);
  };
  return (
    <main className="mapping">
      <header className="row">
        <h1>
          <Icon name="branch" size={22} />
          目标地图
        </h1>
        <select value={id} onChange={(e) => jump(e.target.value)} aria-label="切换目标">
          {m.goals.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
        <div className="row">
          <button type="button" className="lineBtn" onClick={() => m.open("all")}>
            全部目标
          </button>
          <NewButton />
        </div>
      </header>
      <div className="graphMain">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
        <div
          className="canvas"
          data-vertical={vertical}
          ref={el}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            drag.current = [e.clientX - offset[0], e.clientY - offset[1]];
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (drag.current) move([e.clientX - drag.current[0], e.clientY - drag.current[1]]);
          }}
          onPointerUp={() => (drag.current = null)}
          onLostPointerCapture={() => (drag.current = null)}
          onDoubleClick={reset}
        >
          <div className="graphLegend">
            <span>主目标</span>
            <span>{id === "health" ? "子目标" : id === "product" ? "关键结果" : "进展"}</span>
            <span>负责人</span>
          </div>
          <div
            className="nodes"
            style={{
              transform:
                "translate(" + offset[0] + "px," + offset[1] + "px) scale(" + zoom * fit + ")",
            }}
          >
            <svg
              viewBox={vertical ? "0 0 360 404" : "0 0 830 484"}
              fill="none"
              className="wires"
              aria-hidden="true"
            >
              {parts.map((b, i) => (
                <g key={b.title} stroke={node === i ? "#7ce6bf" : "#465365"} strokeWidth="1.8">
                  {vertical ? (
                    <>
                      <path d={`M14 70 V${y(i) - 12}q0 12 12 12h17`} />
                      <path d={`M208 ${y(i)}h22`} strokeDasharray="4 4" />
                    </>
                  ) : (
                    <>
                      <path d={`M218 242 C274 242 249 ${y(i)} 306 ${y(i)}`} />
                      <path d={`M552 ${y(i)}H643`} strokeDasharray="6 5" />
                      {[218, 306, 552, 643].map((x) => (
                        <circle cx={x} cy={x === 218 ? 242 : y(i)} key={x} r="4" fill="#18262c" />
                      ))}
                    </>
                  )}
                </g>
              ))}
            </svg>
            <button type="button" className="node originNode" onClick={() => m.detail(id)}>
              <Stamp name={g.mark} />
              <b>{g.title}</b>
              <small>
                {m.state(g)}　·　{g.lead}
              </small>
            </button>
            {parts.map((b, i) => (
              <div key={b.title}>
                <button
                  type="button"
                  className="node part"
                  style={{ top: y(i) }}
                  aria-pressed={node === i}
                  onClick={() => pick(i)}
                >
                  <small>
                    0{i + 1}　/　
                    {id === "health" ? "子目标" : id === "product" ? "关键结果" : "进展"}
                  </small>
                  <b>{b.title}</b>
                  <span>
                    <strong>{b.result}</strong>
                    <small>{b.label}</small>
                  </span>
                </button>
                <button
                  type="button"
                  className="node leadNode"
                  style={{ top: y(i) }}
                  onClick={() => {
                    pick(i);
                    if (id === "health") m.open("delegate", id, i);
                    else m.detail(id);
                  }}
                >
                  <Agent name={b.lead} />
                  <Icon name={id === "health" ? "edit" : "right"} size={14} />
                </button>
              </div>
            ))}
          </div>
          <div className="graphTools">
            <button
              type="button"
              className="ico"
              aria-label="缩小"
              disabled={zoom <= 0.6}
              onClick={() => scale(Math.max(0.6, zoom - 0.2))}
            >
              −
            </button>
            <button type="button" onClick={reset} title="适应画布">
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="ico"
              aria-label="放大"
              disabled={zoom >= 1.8}
              onClick={() => scale(Math.min(1.8, zoom + 0.2))}
            >
              <Icon name="plus" />
            </button>
            <button type="button" onClick={reset}>
              居中
            </button>
          </div>
          <span className="graphHint">拖动画布 · 双击复位</span>
        </div>
        <aside className="insight" key={id + node}>
          <div className="row">
            <small>
              {id === "health" ? "子目标" : id === "product" ? "关键结果" : "进展"} 0{node + 1}
            </small>
            <span>{current.label}</span>
          </div>
          <h2>{current.title}</h2>
          <strong>{current.result}</strong>
          {id === "health" && (
            <div className="miniDays">
              {[...["v v ?  ", " v v o ", "vvxvo  "][node]].map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <span key={i}>
                  {"一二三四五六日"[i]}
                  <i
                    data-s={
                      s === "?" ? (m.trained === 3 ? "v" : m.workout === "未完成" ? "x" : "?") : s
                    }
                  />
                </span>
              ))}
            </div>
          )}
          <dl>
            <dt>归属</dt>
            <dd>{current.owner}</dd>
            <dt>负责人</dt>
            <dd>
              <Agent name={current.lead} />
            </dd>
            <dt>可见范围</dt>
            <dd>{current.shared}</dd>
          </dl>
          <h4>计划</h4>
          <p>{current.plan}</p>
          <h4>验收依据</h4>
          <p>{current.evidence}</p>
          <div className="graphActions">
            <button type="button" className="solid" onClick={action}>
              {g.state !== "active"
                ? m.actionName(g)
                : id === "product"
                  ? "查看指标证据"
                  : id === "health" && node > 0
                    ? "调整分工"
                    : m.actionName(g)}
            </button>
            {id === "health" && node === 0 ? (
              <button
                type="button"
                className="lineBtn"
                onClick={() => m.open("delegate", id, node)}
              >
                调整分工
              </button>
            ) : (
              m.primary(g) !== "goal" && (
                <button type="button" className="lineBtn" onClick={() => m.detail(id)}>
                  主目标
                </button>
              )
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
