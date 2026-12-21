import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  avatars,
  branches,
  metrics,
  people,
  samples,
  type Branch,
  type Goal,
} from "../goals/examples";
import { Icon, Stamp } from "../goals/art";

export { Icon, Stamp, metrics };
export type { Goal };
export const tones: Record<string, string> = {
  health: "#208165",
  product: "#775bcc",
  reading: "#c87a23",
  code: "#3a73bd",
  research: "#177d93",
  writing: "#b75d66",
  history: "#758080",
};
export const tone = (id: string) => tones[id] || "#6e7684";
export const origin = (id: string) =>
  id === "research" ? "看板目标" : id === "code" ? "会话目标" : "长期目标";
export const outcomes = ["运动锻炼", "记录饮食", "规律作息"];
export type Panel =
  | "goal"
  | "add"
  | "workout"
  | "review"
  | "record"
  | "delegate"
  | "all"
  | "pause"
  | "metric"
  | "restore"
  | "edit";
type DialogState = { mode: Panel; id: string; part: number };
const empty = { mode: "goal" as Panel, id: "health", part: 0 };
function useStateModel() {
  const [goals, setGoals] = useState(samples);
  const [workout, setWorkout] = useState("待确认");
  const [review, setReview] = useState("待验收");
  const [books, setBooks] = useState(["乡土中国", "家", "置身事内"]);
  const [chapters, setChapters] = useState(3);
  const [team, setTeam] = useState(branches);
  const [overlay, setOverlay] = useState<DialogState | null>(null);
  const [message, notify] = useState("");
  const done = workout === "已完成";
  const pending = (g: Goal) =>
    g.state === "active" &&
    ((g.id === "health" && workout === "待确认") || (g.id === "product" && review === "待验收"));
  const state = (g: Goal) =>
    g.state === "paused"
      ? "已暂停"
      : g.state === "done"
        ? "已达成"
        : pending(g)
          ? "待我处理"
          : "进行中";
  const goal = (id: string) => goals.find((g) => g.id === id)!;
  const attention = goals.filter(pending);
  const read = books.length + 17;
  const trained = done ? 3 : 2;
  const stats = [trained + " / 3 次", "2 / 3 次", "3 / 5 天"];
  function summary(g: Goal) {
    switch (g.id) {
      case "health":
        return "本周运动 " + stats[0] + (workout === "待确认" ? " · 今天待确认" : "");
      case "product":
        return review === "待验收"
          ? "12 项复测待验收"
          : review === "待补充"
            ? "已退回，等待补充证据"
            : "关键路径已通过 · 等待第二周数据";
      case "reading":
        return "已读 " + read + " / 24 本";
      case "writing":
        return "已写 " + chapters + " / 8 章";
      case "code":
        return g.state === "paused" ? "会话已暂停" : g.summary.replace("Codex · ", "");
      default:
        return g.summary.replace("Hermes · ", "");
    }
  }
  const open = (mode: Panel, id = "health", part = 0) => setOverlay({ mode, id, part });
  const detail = (id: string) => open("goal", id);
  const close = () => setOverlay(null);
  const primary = (g: Goal) =>
    g.state === "paused"
      ? "restore"
      : g.state === "done"
        ? "goal"
        : g.id === "health"
          ? "workout"
          : g.id === "product"
            ? "review"
            : g.id === "code" || g.id === "research"
              ? "goal"
              : "record";
  const actionName = (g: Goal) =>
    ({
      restore: "恢复目标",
      goal: "查看详情",
      workout: pending(g) ? "确认运动" : "更正记录",
      review: pending(g) ? "查看并验收" : "查看证据",
      record: g.id === "reading" ? "记一本书" : g.id === "writing" ? "确认章节" : "记录进展",
    })[primary(g)];
  const act = (g: Goal) => open(primary(g), g.id);
  const update = (id: string, text: string, patch: Partial<Goal> = {}) => {
    setGoals((prev) =>
      prev.map(
        (g): Goal => (g.id === id ? { ...g, ...patch, log: [["刚刚", "我", text], ...g.log] } : g),
      ),
    );
    notify(text);
    close();
  };
  const train = (value: string) => {
    if (goal("health").state === "paused") return;
    setWorkout(value);
    update(
      "health",
      value === "已完成"
        ? "已确认运动，本周完成 3 / 3 次"
        : value === "未完成"
          ? "已记录今天没练，本周完成 2 / 3 次"
          : "已撤销本次运动记录",
    );
  };
  const decide = (value: string) => {
    setReview(value);
    update(
      "product",
      value === "已通过" ? "已通过关键路径验收，成功率仍需观察一周" : "已退回，请产品助理补充证据",
    );
  };
  const changeLead = (i: number, b: Branch) => {
    setTeam(team.map((row, j) => (i === j ? b : row)));
    update("health", b.title + " · " + b.lead + "负责 · " + b.shared);
  };
  const add = (title: string, lead: string) => {
    const id = crypto.randomUUID();
    const added: Goal = {
      id,
      title,
      lead,
      owner: "我",
      request: title,
      period: "长期目标",
      state: "active",
      mark: "flag",
      summary: lead === "我" ? "等待记录进展" : "等待助理接手",
      next: lead === "我" ? "随时记录第一条进展" : "待 " + lead + " 确认分工",
      log: [["刚刚", "我", "创建了目标"]],
    };
    setGoals([added, ...goals]);
    detail(id);
  };
  const record = (id: string, value: string) => {
    if (id === "reading") {
      setBooks([...books, value]);
      update(
        id,
        "读完《" + value + "》",
        read === 23 ? { state: "done", next: "年度阅读目标已达成" } : {},
      );
    } else if (id === "writing") {
      setChapters(chapters + 1);
      update(
        id,
        "已完成第 " + (chapters + 1) + " 章",
        chapters === 7
          ? { state: "done", next: "初稿已完成" }
          : { next: "继续撰写第 " + (chapters + 2) + " 章" },
      );
    } else update(id, value, { summary: value });
  };
  const toggle = (g: Goal) =>
    update(g.id, g.state === "paused" ? "已恢复目标" : "已暂停目标", {
      state: g.state === "paused" ? "active" : "paused",
    });
  return {
    goals,
    goal,
    workout,
    review,
    team,
    attention,
    read,
    trained,
    stats,
    books,
    chapters,
    overlay,
    message,
    notify,
    open,
    close,
    detail,
    act,
    primary,
    actionName,
    state,
    summary,
    pending,
    train,
    decide,
    changeLead,
    add,
    record,
    toggle,
    update,
  };
}
type Model = ReturnType<typeof useStateModel>;
const Context = createContext<Model | null>(null);
export const useGoals = () => useContext(Context)!;
export function Workspace({ children }: { children: ReactNode }) {
  const m = useStateModel();
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    if (!m.message) return;
    const timer = setTimeout(() => m.notify(""), 2600);
    return () => clearTimeout(timer);
  }, [m.message]);
  return (
    <Context.Provider value={m}>
      {children}
      {m.overlay && <Inspector key={JSON.stringify(m.overlay)} />}
      {m.message && (
        <div className="notice" role="status">
          <Icon name="check" />
          {m.message}
        </div>
      )}
    </Context.Provider>
  );
}

export function Agent({ name, solo = false }: { name: string; solo?: boolean }) {
  return (
    <span className="agent" title={name}>
      {avatars[name] ? (
        <img src={avatars[name]} alt={solo ? name : ""} />
      ) : (
        <span className="usericon">
          <Icon name="person" size={13} />
        </span>
      )}
      {!solo && name}
    </span>
  );
}
export function NewButton() {
  const { open } = useGoals();
  return (
    <button type="button" className="solid" onClick={() => open("add")}>
      <Icon name="plus" />
      新建目标
    </button>
  );
}
export function State({ g }: { g: Goal }) {
  const m = useGoals();
  return (
    <span className="statePill" data-state={m.state(g)}>
      {m.state(g)}
    </span>
  );
}
export function AllButton() {
  const { open } = useGoals();
  return (
    <button type="button" className="lineBtn" onClick={() => open("all")}>
      <Icon name="branch" />
      全部目标
    </button>
  );
}

function Inspector() {
  const m = useGoals();
  const { mode, id, part } = m.overlay || empty;
  const g = m.goal(id),
    b = m.team[part] || m.team[0];
  const [text, setText] = useState(mode === "edit" ? g.request : "");
  const [lead, setLead] = useState(mode === "delegate" ? b.lead : "我");
  const [scope, setScope] = useState(b.shared);
  const [owner, setOwner] = useState(b.owner);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const label = {
    goal: g.title,
    add: "新建目标",
    workout: "周五的运动完成了吗？",
    review: "关键路径验收",
    record: g.id === "reading" ? "读完一本书" : "记录进展",
    delegate: "调整分工 · " + b.title,
    all: "全部目标",
    pause: "暂停目标",
    restore: "恢复目标",
    metric: metrics[part]?.label || "查看指标",
    edit: "编辑会话目标",
  }[mode];
  const input = text.trim();
  const book = input.replace(/^《|》$/g, "").trim();
  const duplicate = id === "reading" && m.books.includes(book);
  const names = people.map((name) => <option key={name}>{name}</option>);
  const canPause = g.state !== "done" && id !== "research";
  const metric = metrics[mode === "review" ? 2 : part];
  const list = m.goals.filter((item) =>
    [
      item.title,
      item.lead,
      item.owner,
      item.id === "health" ? m.team.map((t) => t.lead).join(" ") : "",
    ]
      .join(" ")
      .toLowerCase()
      .includes(input.toLowerCase()),
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
    // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
    <dialog
      ref={dialog}
      className="inspector"
      onCancel={m.close}
      aria-label={label}
      onClick={(e) => {
        if (e.target === dialog.current) m.close();
      }}
    >
      <div className="sheet">
        <header>
          <h2>{label}</h2>
          <button type="button" className="ico" aria-label="关闭" onClick={m.close}>
            <Icon name="no" size={20} />
          </button>
        </header>
        {mode === "all" && (
          <>
            <input
              placeholder="搜索目标或负责人"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {list.map((item) => (
              <button
                type="button"
                className="allRow"
                key={item.id}
                onClick={() => m.detail(item.id)}
              >
                <Stamp name={item.mark} />
                <span>
                  {item.title}
                  <small>{m.summary(item)}</small>
                </span>
                <State g={item} />
              </button>
            ))}
            {!list.length && <p>没有匹配的目标</p>}
            <footer>
              <NewButton />
            </footer>
          </>
        )}
        {mode === "goal" && (
          <>
            <div className="row">
              <State g={g} />
              <Agent name={g.lead} />
              <span>{g.period}</span>
            </div>
            <p className="brief">{g.request}</p>
            <h4>{m.summary(g)}</h4>
            <p>{g.state === "paused" ? "已暂停，保留此前进展。" : g.next}</p>
            {id === "health" &&
              m.team.map((branch, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <button
                  type="button"
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline behavior
                  className="allRow"
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline behavior
                  key={i}
                  onClick={() => m.open("delegate", id, i)}
                >
                  <span>
                    {branch.title}
                    <small>
                      {branch.lead} · {branch.shared}
                    </small>
                  </span>
                  {m.stats[i]}
                  <Icon name="right" size={14} />
                </button>
              ))}
            {id === "product" &&
              metrics.map((metric, i) => (
                <button
                  type="button"
                  className="allRow"
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  key={i}
                  onClick={() => m.open(i === 2 ? "review" : "metric", id, i)}
                >
                  <span>
                    {metric.label}
                    <small>
                      目标 {metric.target} · {i === 2 ? m.review : metric.state}
                    </small>
                  </span>
                  {metric.now}
                  <Icon name="right" size={14} />
                </button>
              ))}
            {id === "code" && <p>消息可靠性 · 24 分 10 秒 · 28,650 / 80,000 token</p>}
            {id === "research" && <p>产品调研看板 · 目标模式已开启 · 最多执行 12 轮</p>}
            <h4>进展记录</h4>
            {g.log.map(([time, author, t], i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              <div className="logLine" key={i}>
                <time>{time}</time>
                <div>
                  <b>{author}</b>　{t}
                </div>
              </div>
            ))}
            <footer>
              {id === "code" && (
                <button type="button" className="lineBtn" onClick={() => m.open("edit", id)}>
                  编辑
                </button>
              )}
              {canPause && g.state === "active" && (
                <button type="button" className="lineBtn" onClick={() => m.open("pause", id)}>
                  暂停目标
                </button>
              )}
              {m.primary(g) !== "goal" && (
                <button type="button" className="solid" onClick={() => m.act(g)}>
                  {m.actionName(g)}
                </button>
              )}
            </footer>
          </>
        )}
        {mode === "workout" && (
          <>
            <p>12 月 18 日 · 本周已确认 {m.stats[0]}。更正只影响周五的记录。</p>
            <footer>
              {m.workout !== "待确认" && (
                <button type="button" className="lineBtn" onClick={() => m.train("待确认")}>
                  撤销记录
                </button>
              )}
              {m.workout !== "未完成" && (
                <button type="button" className="lineBtn" onClick={() => m.train("未完成")}>
                  今天没练
                </button>
              )}
              {m.workout !== "已完成" && (
                <button type="button" className="solid" onClick={() => m.train("已完成")}>
                  已完成
                </button>
              )}
            </footer>
          </>
        )}
        {(mode === "review" || mode === "metric") && (
          <>
            <div className="row">
              <Agent name={g.lead} />
              <span>{mode === "review" ? m.review : metric.state}</span>
            </div>
            <p className="brief">
              基线 {metric.base}　当前 {metric.now}　目标 {metric.target}
            </p>
            <h4>验收规则</h4>
            <p>{metric.rule}</p>
            <h4>已有证据</h4>
            <p>{metric.proof}</p>
            {mode === "review" && (
              <>
                {["新建会话", "发送任务", "查看结果"].map((path) => (
                  <div key={path} className="allRow">
                    <span>{path}</span>中英文 × 普通、沉浸　4 / 4 通过
                  </div>
                ))}
                <p>本次只验收关键路径。首次任务成功率还需再观察一周。</p>
              </>
            )}
            <footer>
              <button type="button" className="lineBtn" onClick={() => m.detail("product")}>
                查看整体目标
              </button>
              {mode === "review" && m.pending(g) && (
                <>
                  <button type="button" className="lineBtn" onClick={() => m.decide("待补充")}>
                    退回补充
                  </button>
                  <button type="button" className="solid" onClick={() => m.decide("已通过")}>
                    通过此项
                  </button>
                </>
              )}
            </footer>
          </>
        )}
        {mode === "delegate" && (
          <>
            <p>{b.plan}</p>
            <label>
              归属
              <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                {names}
              </select>
            </label>
            <label>
              负责人
              <select
                value={lead}
                onChange={(e) => {
                  setLead(e.target.value);
                  setScope("不共享");
                }}
              >
                {names}
              </select>
            </label>
            <label>
              向协调人共享
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                {["仅共享次数", "仅共享状态", "不共享"].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            <p>仅调整这一项的分工，历史明细不会转交。示例操作不会发送给助理。</p>
            <footer>
              <button
                type="button"
                className="solid"
                onClick={() => m.changeLead(part, { ...b, lead, owner, shared: scope })}
              >
                确认分工
              </button>
            </footer>
          </>
        )}
        {(mode === "add" || mode === "record" || mode === "edit") && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "add" && input) m.add(input, lead);
              if (mode === "edit" && input)
                m.update(id, "修改了会话目标", {
                  title: input,
                  request: input,
                  state: "active",
                  summary: "目标已更新",
                  next: "等待会话继续执行",
                });
              if (
                mode === "record" &&
                (id === "writing" || (id === "reading" ? book && !duplicate : input))
              )
                m.record(id, id === "reading" ? book : input);
            }}
          >
            {id === "writing" && mode === "record" ? (
              <p>确认第 {m.chapters + 1} 章初稿已完成？</p>
            ) : (
              <label>
                {mode === "add" || mode === "edit"
                  ? "想实现什么？"
                  : id === "reading"
                    ? "书名"
                    : "这次的进展"}
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  maxLength={80}
                  required
                />
              </label>
            )}
            {duplicate && <p>已读过这本书，本轮不重复计数。</p>}
            {mode === "add" && (
              <label>
                由谁负责
                <select value={lead} onChange={(e) => setLead(e.target.value)}>
                  {names}
                </select>
              </label>
            )}
            {mode === "edit" && <p>保存后会恢复会话目标。</p>}
            <footer>
              <button
                type="button"
                className="solid"
                disabled={duplicate || (id === "reading" ? !book : id !== "writing" && !input)}
              >
                {mode === "record" ? "确认记录" : "保存目标"}
              </button>
            </footer>
          </form>
        )}
        {(mode === "pause" || mode === "restore") && (
          <>
            <p>
              「{g.title}」
              {mode === "pause" ? "将暂停推进，保留已有进展。" : "将从上一次的进度继续。"}
            </p>
            <footer>
              <button type="button" className="lineBtn" onClick={m.close}>
                取消
              </button>
              <button type="button" className="solid" onClick={() => m.toggle(g)}>
                确认{mode === "pause" ? "暂停" : "恢复"}
              </button>
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}
