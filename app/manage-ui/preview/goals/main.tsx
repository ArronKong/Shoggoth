import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { PageHead } from "../../src/components/PageHead";
import SearchCapsule from "../../src/components/SearchCapsule";
import FilterTabs from "../../src/components/FilterTabs";
import Modal from "../../src/components/Modal";
import glass from "../../src/components/SearchCapsule.module.css";
import "../../src/styles.css";
import "../../src/manage-skin.css";
import "./style.css";
import { Icon, Landscape, Stamp } from "./art";
import {
  Actor,
  Facts,
  Focus,
  FourWeeks,
  OtherProgress,
  Results,
  Timeline,
  Weekly,
} from "./progress";
import { branches, me, metrics, people, samples, type Goal } from "./examples";

// Isolated preview. All changes belong to this render session only.
void i18next.use(initReactI18next).init({
  lng: "zh-CN",
  resources: {
    "zh-CN": { translation: { common: { close: "关闭" } } },
  },
});
const params = new URLSearchParams(location.search);
const groups = ["待我处理", "进行中", "已暂停", "历史目标"];
const states = { active: "进行中", paused: "已暂停", done: "已达成" };
const panels = {
  list: "小助手",
  filter: "筛选目标",
  create: "新建目标",
  more: "管理目标",
  record: "记录进展",
  detail: "原始委托",
  metric: "验收依据",
  assign: "调整分工",
  today: "周五运动记录",
  edit: "编辑会话目标",
  clear: "清除会话目标",
};
type Popup = keyof typeof panels;
const tabs = { overview: "目标概览", history: "进展记录", plan: "计划与分工" };
const normalFilters = { owner: "", lead: "", origin: "" };
const origin = (g: Goal) =>
  g.id === "code" ? "会话目标" : g.id === "research" ? "看板目标" : "长期目标";
const isRuntime = (g: Goal) => ["code", "research"].includes(g.id);

function App() {
  const [goals, setGoals] = useState(samples);
  const [selected, setSelected] = useState(params.get("goal") || "health");
  const [dark, setDark] = useState(params.get("theme") === "dark");
  const [showDetail, setShowDetail] = useState(params.has("goal"));
  const initialTab = params.get("tab");
  const [tab, setTab] = useState<string>(
    initialTab === "plan" || initialTab === "history" ? initialTab : "overview",
  );
  const detailRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(normalFilters);
  const [filterDraft, setFilterDraft] = useState(normalFilters);
  const [team, setTeam] = useState(branches);
  const [day, setDay] = useState("?");
  const [review, setReview] = useState("待我验收");
  const [books, setBooks] = useState(["乡土中国", "家", "置身事内"]);
  const bookCount = 17 + books.length;
  const [chapter, setChapter] = useState(3);
  const [history, setHistory] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(params.has("entry") ? "list" : null);
  const [metric, setMetric] = useState(2);
  const [draft, setDraft] = useState("");
  const bookName = draft
    .trim()
    .replace(/^《|》$/g, "")
    .trim();
  const [leader, setLeader] = useState(me);
  const [assignment, setAssignment] = useState(0);
  const [change, setChange] = useState(team[0]);
  const [entryTab, setEntryTab] = useState("follow");
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  function pending(g: Goal) {
    return (
      g.state === "active" &&
      ((g.id === "health" && day === "?") || (g.id === "product" && review === "待我验收"))
    );
  }
  const groupOf = (g: Goal) =>
    g.state === "done" ? 3 : g.state === "paused" ? 2 : pending(g) ? 0 : 1;
  const matches = goals.filter((g) => {
    const parts = g.id === "health" ? team : [];
    return (
      [g.title, g.lead, g.owner, ...parts.flatMap((b) => [b.title, b.lead, b.owner])]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (!filters.origin || origin(g) === filters.origin) &&
      [g, ...parts].some(
        (b) =>
          (!filters.owner || b.owner === filters.owner) &&
          (!filters.lead || b.lead === filters.lead),
      )
    );
  });
  const filtering = Object.values(filters).some(Boolean);
  const searching = !!query || filtering;
  const visible = matches.filter((g) => history || searching || g.state !== "done");
  const goal =
    visible.find((g) => g.id === selected) ||
    [...visible].sort((a, b) => groupOf(a) - groupOf(b))[0] ||
    goals[0];
  const { id, state, lead } = goal;
  const duplicateBook = id === "reading" && books.includes(bookName);
  const runtime = isRuntime(goal);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    detailRef.current?.scrollTo({ top: 0 });
  }, [id, tab]);
  const paused = state === "paused";
  const count = id === "reading" ? bookCount : chapter;
  const current = goals.filter((g) => g.state !== "done");
  const status = (g: Goal) => {
    if (pending(g)) return g.id === "health" ? "今天的运动待确认" : "关键路径待验收";
    if (g.id === "health") return "本周已运动 " + (day === "v" ? 3 : 2) + " / 3 次";
    if (g.id === "reading") return "已读 " + bookCount + " / 24 本";
    if (g.id === "writing") return "已完成 " + chapter + " / 8 章";
    if (g.id === "product" && review === "待补充") return "等待产品助理补充证据";
    if (g.id === "code" && g.state === "paused") return "Codex · 会话目标已暂停";
    return g.summary;
  };
  function choose(next: string) {
    setSelected(next);
    setShowDetail(true);
    setTab("overview");
    setPopup(null);
  }
  function resetFilters() {
    setQuery("");
    setFilters(normalFilters);
  }
  function update(text: string, patch: Partial<Goal> = {}) {
    setGoals(
      goals.map((g) => (g.id === id ? { ...g, ...patch, log: [["刚刚", me, text], ...g.log] } : g)),
    );
    setSelected(id);
    setPopup(null);
  }
  function record(value: string) {
    setDay(value);
    update(
      value === "?"
        ? "撤销了周五的运动记录。"
        : value === "v"
          ? "确认周五已完成运动，本周共 3 次。"
          : "确认周五没有运动，本周完成 2 次。",
    );
  }
  function openMetric(i: number) {
    setMetric(i);
    setPopup("metric");
  }
  function editBranch(i: number) {
    setAssignment(i);
    setChange(team[i]);
    setPopup("assign");
  }
  function create() {
    const title = draft.trim();
    if (!title) return;
    const next: Goal = {
      id: crypto.randomUUID(),
      title,
      mark: "flag",
      lead: leader,
      owner: me,
      state: "active",
      period: "长期目标",
      summary: leader === me ? "我自己管理" : "等待 " + leader + " 接手",
      request: title,
      next: leader === me ? "有了新进展时，随时在这里记录" : "等待 " + leader + " 确认分工",
      log: [
        [
          "刚刚",
          me,
          leader === me ? "创建目标，由我自己管理。" : "保存分工意向，等待 " + leader + " 接手。",
        ],
      ],
    };
    setGoals([next, ...goals]);
    resetFilters();
    choose(next.id);
  }
  function addRecord() {
    if (id === "reading") {
      if (!bookName || duplicateBook) return;
      setBooks([...books, bookName]);
      update(
        "读完《" + bookName + "》。",
        count === 23 ? { state: "done", next: "已读完 24 本书。" } : {},
      );
    } else if (id === "writing") {
      setChapter(count + 1);
      update("第 " + (count + 1) + " 章初稿已确认。", {
        next: count === 7 ? "初稿已完成" : "继续撰写第 " + (count + 2) + " 章",
        state: count === 7 ? "done" : "active",
      });
    } else if (draft.trim()) update(draft.trim());
    if (count === (id === "reading" ? 23 : 7) && (id === "reading" || id === "writing"))
      setHistory(true);
  }
  function togglePause() {
    update(paused ? "已恢复目标。" : "已暂停目标，保留已有记录。", {
      state: paused ? "active" : "paused",
    });
  }
  const allNames = Array.from(new Set([...people, ...goals.flatMap((g) => [g.owner, g.lead])]));
  const source = id === "research" ? "看板任务" : id === "code" ? "原会话" : "原始委托";
  const openSource = () => setPopup("detail");
  const list = (
    <aside className="goalsList" aria-label="目标列表">
      {searching && (
        <div className="resetLine">
          <span>{matches.length} 项匹配</span>
          <button type="button" className="plain smallLink" onClick={resetFilters}>
            重置筛选
          </button>
        </div>
      )}
      {groups.map((label, i) => {
        const rows = matches.filter((g) => groupOf(g) === i);
        if (!rows.length) return null;
        return (
          <section key={label} className="group">
            {i === 3 && !searching ? (
              <button
                type="button"
                className="plain historyToggle"
                aria-expanded={history}
                onClick={() => setHistory(!history)}
              >
                <Icon name="history" />
                {label}
                <span>{rows.length}</span>
                <Icon name={history ? "down" : "right"} size={13} />
              </button>
            ) : (
              <h2>
                {label} <span>{rows.length}</span>
              </h2>
            )}
            {(i !== 3 || history || searching) &&
              rows.map((g) => (
                <button
                  type="button"
                  key={g.id}
                  className="plain goalRow"
                  data-goal={g.id}
                  aria-current={g.id === id}
                  onClick={() => choose(g.id)}
                >
                  <Stamp name={g.mark} />
                  <span>
                    <strong>{g.title}</strong>
                    <small>{status(g)}</small>
                  </span>
                  {g.id === id && <Icon name="right" size={15} />}
                </button>
              ))}
          </section>
        );
      })}
      {!visible.length && <p>试试其他目标名称或负责人。</p>}
    </aside>
  );

  function prompt() {
    if (paused)
      return (
        <Focus title="目标已暂停" by={lead} detail="保留已有记录，恢复后继续推进。" quiet>
          <button type="button" className="btn-dark btn-sm" onClick={togglePause}>
            恢复目标
          </button>
        </Focus>
      );
    if (id === "health")
      return day === "?" ? (
        <Focus
          title="今天的运动完成了吗？"
          by={team[0].lead}
          detail="12 月 18 日，周五 · 本周已完成 2 / 3 次"
        >
          <button type="button" className="plain smallLink" onClick={() => record("x")}>
            今天没练
          </button>
          <button type="button" className="btn-dark btn-md" onClick={() => record("v")}>
            <Icon name="check" />
            已完成
          </button>
        </Focus>
      ) : (
        <Focus
          quiet
          title={day === "v" ? "本周 3 次运动都完成了" : "周五已记录为未完成"}
          by={team[0].lead}
          detail={goal.next}
        >
          <button type="button" className="plain smallLink" onClick={() => setPopup("today")}>
            修改
          </button>
          <button type="button" className="plain smallLink" onClick={() => record("?")}>
            撤销
          </button>
        </Focus>
      );
    if (id === "product" && pending(goal))
      return (
        <Focus
          by={lead}
          title="12 个关键场景均已通过复测"
          detail="请核对这项结果。首次任务成功率还需再观察一周。"
        >
          <button type="button" className="btn-dark btn-md" onClick={() => openMetric(2)}>
            查看并验收
          </button>
        </Focus>
      );
    return (
      <Focus
        by={lead}
        quiet
        title={state === "done" ? "目标已达成" : status(goal)}
        detail={id === "product" && review === "待补充" ? "补充后再验收关键路径" : goal.next}
      />
    );
  }

  const plan = (
    <div className="section">
      <h3>目标约定</h3>
      <p className="quote" data-selectable-text="">
        {goal.request}
      </p>
      <Facts
        data={[
          ["归属", goal.owner],
          ["负责人", <Actor key="lead" name={lead} />],
          ["下一步", paused ? "恢复后继续" : goal.next],
          ...((id === "health"
            ? [
                ["复盘", "每周日 20:00，向小助手共享获准的摘要"],
                ["试行时间", "11 月 23 日至 12 月 20 日，结束后由我决定是否继续"],
              ]
            : []) as [string, string][]),
        ]}
      />
      {id === "health" && (
        <>
          <h3>子目标分工</h3>
          {team.map((b, i) => (
            <button
              type="button"
              key={b.title}
              className="plain assignment"
              onClick={() => editBranch(i)}
            >
              <span>
                <strong>{b.title}</strong>
                <small>归属 · {b.owner}</small>
              </span>
              <Actor name={b.lead} />
              <span>
                <Icon name="lock" size={13} />
                {b.shared}
              </span>
              <Icon name="right" size={14} />
            </button>
          ))}
        </>
      )}
      {id === "product" && (
        <p>由产品助理独立推进，不向其他助理分派。三项结果全部达标后，由我验收。</p>
      )}
    </div>
  );
  const detail = (
    <article key={id} ref={detailRef} className="goalDetail">
      <div className="hero">
        <Landscape />
        <div className="heroCopy">
          <div className="titleLine">
            <h2>{goal.title}</h2>
            <span className="state" data-state={state}>
              {states[state]}
            </span>
          </div>
          <div className="metadata">
            <Actor
              name={lead}
              label={id === "health" ? "小助手协调" : lead === me ? "我自己管理" : lead}
            />
            <span>
              <Icon name={id === "code" ? "chat" : id === "research" ? "note" : "cal"} size={15} />
              {goal.period}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="plain circle more"
          title="管理目标"
          aria-label="管理目标"
          onClick={() => setPopup("more")}
        >
          <Icon name="more" size={19} />
        </button>
      </div>
      <div className="inside">
        <div className="viewBar">
          <FilterTabs
            value={runtime && tab === "plan" ? "overview" : tab}
            onChange={setTab}
            ariaLabel="目标详情"
            scrollable
            items={Object.entries(tabs)
              .filter(([key]) => !runtime || key !== "plan")
              .map(([value, label]) => ({ value, label }))}
          />
          <button type="button" className="plain smallLink source" onClick={openSource}>
            <Icon name={id === "research" ? "note" : "chat"} />
            {source}
          </button>
        </div>
        {tab === "plan" && !runtime ? (
          plan
        ) : tab === "history" ? (
          <>
            {id === "health" && <FourWeeks team={team} today={day} />}
            <div className="section">
              <h3>全部动态</h3>
              <Timeline log={goal.log} all />
            </div>
          </>
        ) : (
          <>
            {prompt()}
            {id === "health" ? (
              <Weekly team={team} today={day} onDay={() => setPopup("today")} />
            ) : id === "product" ? (
              <Results review={review} show={openMetric} />
            ) : (
              <OtherProgress
                goal={goal}
                count={count}
                add={() => {
                  setDraft("");
                  setPopup("record");
                }}
                source={openSource}
              />
            )}
            <section className="section recent">
              <div className="sectionLine">
                <h3>最近动态</h3>
                <button type="button" className="plain smallLink" onClick={() => setTab("history")}>
                  查看全部
                  <Icon name="right" size={13} />
                </button>
              </div>
              <Timeline log={goal.log} />
            </section>
          </>
        )}
      </div>
    </article>
  );

  const close = () => setPopup(null);
  const assignmentBefore = team[assignment];
  const choices = (names: string[]) => names.map((name) => <option key={name}>{name}</option>);
  const primary = (label: string, action: () => void, disabled = false) => (
    <button type="button" className="btn-primary btn-md" onClick={action} disabled={disabled}>
      {label}
    </button>
  );
  const field = (label: string, placeholder: string, action: () => void, max = 60) => (
    <label>
      {label}
      <input
        className="field-input"
        // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
        // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
        autoFocus
        value={draft}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && draft.trim()) action();
        }}
      />
    </label>
  );
  const editCode = () => {
    if (draft.trim())
      update("修改了会话目标。", {
        title: draft.trim(),
        request: draft.trim(),
        state: "active",
        summary: "Codex · 目标已更新",
        next: "等待会话继续执行",
      });
  };
  const confirmReview = (ok: boolean) => {
    setReview(ok ? "已通过" : "待补充");
    update(
      ok
        ? "关键路径已验收，首次任务成功率还需再观察一周。"
        : "已退回关键路径验收，请补充各场景复测记录。",
    );
  };
  function popupContent() {
    switch (popup) {
      case "list":
        return (
          <>
            <FilterTabs
              ariaLabel="任务面板"
              value={entryTab}
              onChange={setEntryTab}
              items={[
                { value: "cron", label: "定时任务" },
                { value: "follow", label: "正在跟进" },
              ]}
            />
            {entryTab === "follow" ? (
              <>
                <button
                  type="button"
                  className="plain entry"
                  onClick={() => {
                    resetFilters();
                    setShowDetail(false);
                    close();
                  }}
                >
                  <Icon name="target" size={20} />
                  我的全部目标
                  <Icon name="right" />
                </button>
                <p className="mutedText">小助手正在跟进</p>
                {goals
                  .filter((g) => g.lead === "小助手")
                  .map((g) => (
                    <button
                      type="button"
                      key={g.id}
                      className="plain goalRow"
                      onClick={() => {
                        resetFilters();
                        choose(g.id);
                      }}
                    >
                      <Stamp name={g.mark} />
                      <span>
                        <strong>{g.title}</strong>
                        <small>
                          {g.state === "paused"
                            ? "已暂停"
                            : g.id === "health"
                              ? team
                                  .map((b, i) =>
                                    b.shared === "不共享"
                                      ? null
                                      : b.title +
                                        " · " +
                                        (b.shared === "仅共享次数"
                                          ? (i === 2 ? 3 : i === 0 && day === "v" ? 3 : 2) +
                                            (i === 2 ? " 天" : " 次")
                                          : "进行中"),
                                  )
                                  .filter(Boolean)
                                  .join("　") || "暂无共享进展"
                              : g.summary}
                        </small>
                      </span>
                      <Icon name="right" />
                    </button>
                  ))}
                <Facts data={[["独立跟进", "供应商回信 · 周五 17:00 到期"]]} />
              </>
            ) : (
              <Facts
                data={[
                  [
                    "健康生活周复盘",
                    goals.some((g) => g.state === "paused" && g.id === "health")
                      ? "已暂停"
                      : "每周日 20:00",
                  ],
                  ["回顾灵感便签", "每周五 18:00"],
                ]}
              />
            )}
          </>
        );
      case "create":
        return (
          <>
            {field("想实现什么", "例如，每个月完成一篇深度文章", create)}
            <label>
              由谁负责
              <select value={leader} onChange={(e) => setLeader(e.target.value)}>
                {choices(people)}
              </select>
            </label>
            <p className="mutedText">
              目标归我。
              {leader === me
                ? "先保存目标，进展由自己记录。"
                : "只保存分工意向，不会发送给真实助理。"}
            </p>
            <div className="actions">{primary("保存目标", create, !draft.trim())}</div>
          </>
        );
      case "filter":
        return (
          <>
            <label>
              目标来源
              <select
                value={filterDraft.origin}
                onChange={(e) => setFilterDraft({ ...filterDraft, origin: e.target.value })}
              >
                <option value="">全部</option>
                {choices(["长期目标", "会话目标", "看板目标"])}
              </select>
            </label>
            {(["owner", "lead"] as const).map((key) => (
              <label key={key}>
                {key === "owner" ? "目标归属" : "负责人"}
                <select
                  value={filterDraft[key]}
                  onChange={(e) => setFilterDraft({ ...filterDraft, [key]: e.target.value })}
                >
                  <option value="">全部</option>
                  {choices(allNames)}
                </select>
              </label>
            ))}
            <p className="mutedText">同时搜索主目标和子目标。筛选只改变你的视图。</p>
            <div className="actions">
              <button
                type="button"
                className="btn-subtle btn-md"
                onClick={() => {
                  resetFilters();
                  close();
                }}
              >
                重置
              </button>
              {primary("应用筛选", () => {
                setFilters(filterDraft);
                setShowDetail(false);
                setTab("overview");
                close();
              })}
            </div>
          </>
        );
      case "more":
        return (
          <>
            <Facts
              data={[
                ["目标", goal.title],
                ["来源", origin(goal)],
                ["归属", goal.owner],
                ["负责人", goal.lead],
                ["状态", states[state]],
              ]}
            />
            {id === "research" ? (
              <p>目标模式和轮数上限在创建看板任务时设置。</p>
            ) : (
              state !== "done" && (
                <p>
                  {paused
                    ? "从暂停前的进度继续，已有记录保留。"
                    : id === "health"
                      ? "暂停后将停止本目标的提醒和周复盘，保留已有记录。"
                      : "暂停后保留已有记录。"}
                </p>
              )
            )}
            <div className="actions">
              {id === "code" && (
                <>
                  <button
                    type="button"
                    className="btn-subtle btn-md"
                    onClick={() => setPopup("clear")}
                  >
                    清除目标
                  </button>
                  <button
                    type="button"
                    className="btn-subtle btn-md"
                    onClick={() => {
                      setDraft(goal.request);
                      setPopup("edit");
                    }}
                  >
                    编辑
                  </button>
                </>
              )}
              {state === "done" || id === "research"
                ? primary("查看进展", () => {
                    setTab("history");
                    close();
                  })
                : primary(paused ? "恢复目标" : "暂停目标", togglePause)}
            </div>
          </>
        );
      case "clear":
        return (
          <>
            <p>从预览中移除这个会话目标。原会话不受影响，刷新可还原。</p>
            <div className="actions">
              <button type="button" className="btn-subtle btn-md" onClick={close}>
                取消
              </button>
              <button
                type="button"
                className="btn-danger btn-md"
                onClick={() => {
                  setGoals(goals.filter((g) => g.id !== id));
                  resetFilters();
                  choose("health");
                }}
              >
                确认清除
              </button>
            </div>
          </>
        );
      case "edit":
        return (
          <>
            {field("会话目标", "输入新的目标", editCode, 4000)}
            <p>保存后将恢复执行。</p>
            <div className="actions">{primary("保存", editCode, !draft.trim())}</div>
          </>
        );
      case "detail":
        return (
          <>
            <Actor name={lead} />
            <p className="quote" data-selectable-text="">
              {goal.request}
            </p>
            <Facts
              data={[
                [
                  "来源",
                  id === "code"
                    ? "Codex · 消息可靠性"
                    : id === "research"
                      ? "Hermes · 产品调研看板"
                      : lead === me
                        ? "个人记录"
                        : lead + " · 私聊",
                ],
                ["当前进展", state === "active" ? status(goal) : states[state]],
                ["后续安排", paused ? "已暂停" : goal.next],
              ]}
            />
          </>
        );
      case "today":
        return (
          <>
            <Facts
              data={[
                ["日期", "2026 年 12 月 18 日"],
                ["确认人", "我"],
                ["状态", day === "?" ? "待确认" : day === "v" ? "已完成" : "未完成"],
              ]}
            />
            <p>更正只影响这次运动和本周合计。</p>
            <div className="actions">
              {day !== "?" && (
                <button type="button" className="plain smallLink" onClick={() => record("?")}>
                  撤销记录
                </button>
              )}
              {day !== "x" && (
                <button type="button" className="btn-subtle btn-md" onClick={() => record("x")}>
                  今天没练
                </button>
              )}
              {day !== "v" && primary("已完成", () => record("v"))}
            </div>
          </>
        );
      case "metric":
        return (
          <>
            <h3>{metrics[metric].label}</h3>
            <p>{metrics[metric].rule}</p>
            <span className="mutedText">
              基线 {metrics[metric].base}　当前 {metrics[metric].now}　目标 {metrics[metric].target}
            </span>
            <h3>本次证据</h3>
            <p>{metrics[metric].proof}</p>
            {metric === 2 && (
              <Facts
                data={["新建会话", "发送任务", "查看结果"].map((name) => [
                  name,
                  "中文、英文 × 普通、沉浸 · 4 / 4 通过",
                ])}
              />
            )}
            {metric === 2 && pending(goal) && (
              <div className="actions">
                <button
                  type="button"
                  className="btn-subtle btn-md"
                  onClick={() => confirmReview(false)}
                >
                  退回补充
                </button>
                {primary("通过此项", () => confirmReview(true))}
              </div>
            )}
          </>
        );
      case "assign":
        return (
          <>
            <h3>{change.title}</h3>
            <p>{change.plan}</p>
            <label>
              目标归属
              <select
                value={change.owner}
                onChange={(e) => setChange({ ...change, owner: e.target.value })}
              >
                {choices(people)}
              </select>
            </label>
            <label>
              负责人
              <select
                value={change.lead}
                onChange={(e) => setChange({ ...change, lead: e.target.value, shared: "不共享" })}
              >
                {choices([...people, "待分配"])}
              </select>
            </label>
            <label>
              向协调人共享
              <select
                value={change.shared}
                onChange={(e) => setChange({ ...change, shared: e.target.value })}
              >
                {choices(["不共享", "仅共享次数", "仅共享状态"])}
              </select>
            </label>
            <p className="mutedText">
              仅调整「{change.title}」。
              {assignmentBefore.lead !== change.lead && "原负责人不再收到新记录。"}
              历史明细不随分工转交。
            </p>
            {assignmentBefore.lead !== change.lead && (
              <p>
                负责人由{assignmentBefore.lead}改为{change.lead}。
                {people.slice(1).includes(change.lead) && "本次只预览分工，不会通知助理。"}
              </p>
            )}
            <div className="actions">
              {primary(
                "确认调整",
                () => {
                  setTeam(team.map((b, i) => (i === assignment ? change : b)));
                  update(
                    "调整了「" +
                      change.title +
                      "」分工，归属 " +
                      change.owner +
                      "，负责人 " +
                      change.lead +
                      "，" +
                      change.shared +
                      "。",
                  );
                },
                JSON.stringify(change) === JSON.stringify(assignmentBefore),
              )}
            </div>
          </>
        );
      case "record":
        return (
          <>
            {id === "writing" ? (
              <p>确认第 {count + 1} 章初稿已完成？</p>
            ) : (
              field(
                id === "reading" ? "书名" : "进展",
                id === "reading" ? "输入书名" : "记录这次的进展",
                addRecord,
              )
            )}
            {duplicateBook && <p role="status">这本书已经记过了，本次不会重复计数。</p>}
            <div className="actions">
              {primary(
                "确认记录",
                addRecord,
                id === "reading" ? !bookName || duplicateBook : id !== "writing" && !draft.trim(),
              )}
            </div>
          </>
        );
    }
  }
  const backToList = () => {
    setShowDetail(false);
    setTab("overview");
  };
  return (
    <main className="page management-page goals" data-detail={showDetail && !!visible.length}>
      <PageHead
        title={
          <>
            <button
              type="button"
              className="plain circle back"
              title="返回正在跟进"
              aria-label="返回正在跟进"
              onClick={() => {
                setEntryTab("follow");
                setPopup("list");
              }}
            >
              <Icon name="back" size={20} />
            </button>
            我的目标<span className="sample">示例数据</span>
          </>
        }
        subtitle={
          <>
            当前 {current.length} · 待我处理 {goals.filter(pending).length} · 已暂停{" "}
            {goals.filter((g) => g.state === "paused").length}
          </>
        }
        actions={
          <>
            <SearchCapsule
              value={query}
              onChange={(value) => {
                setQuery(value);
                backToList();
              }}
              placeholder="搜索目标"
              ariaLabel="搜索目标或负责人"
            />
            <button
              type="button"
              className={glass.surface + " tool"}
              title="筛选目标"
              aria-label="筛选目标"
              data-applied={filtering}
              onClick={() => {
                setFilterDraft(filters);
                setPopup("filter");
              }}
            >
              <Icon name="filter" size={19} />
            </button>
            <button
              type="button"
              className={glass.surface + " tool"}
              title={dark ? "切换浅色" : "切换深色"}
              aria-label={dark ? "切换浅色" : "切换深色"}
              onClick={() => setDark(!dark)}
            >
              <Icon name={dark ? "sun" : "moon"} size={19} />
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                setDraft("");
                setLeader(me);
                setPopup("create");
              }}
            >
              <Icon name="plus" size={18} />
              新建目标
            </button>
          </>
        }
      />
      <button type="button" className="plain mobileBack" onClick={backToList}>
        <Icon name="left" />
        全部目标
      </button>
      <div className="columns">
        {list}
        {visible.length ? (
          detail
        ) : (
          <div className="goalDetail empty">
            <Icon name="target" size={34} />
            <h3>没有匹配的目标</h3>
            <button type="button" className="btn-subtle btn-md" onClick={resetFilters}>
              查看全部
            </button>
          </div>
        )}
      </div>
      <Modal
        open={!!popup}
        title={popup === "detail" ? source : popup && panels[popup]}
        width={popup === "metric" ? 620 : 540}
        onClose={close}
        className="goalPopup"
      >
        <div className="dialogStack">{popupContent()}</div>
      </Modal>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
