import "./base.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon, Workspace } from "./model";
import { Digest } from "./Digest";
import { Board } from "./Board";
import { Calendar } from "./Calendar";
import { MapView } from "./MapView";
import { Ledger } from "./Ledger";
import logo from "../../public/logo.png?inline";

declare const __thumbs__: string[] | undefined;
declare const __previous__: string | undefined;
const previews = typeof __thumbs__ === "undefined" ? [] : __thumbs__;
const previous = typeof __previous__ === "undefined" ? "" : __previous__;
const designs = [
  {
    id: "original",
    title: "原版",
    label: "双栏详情",
    note: "在目标列表和单项目标的进展之间切换。",
  },
  {
    id: "a",
    title: "今日简报",
    label: "逐项处理",
    note: "今天要我拍板的事，逐件看完就能处理。",
    View: Digest,
  },
  {
    id: "b",
    title: "目标看板",
    label: "拖动排序",
    note: "横向看所有目标，拖动卡片调整关注顺序。",
    View: Board,
  },
  {
    id: "c",
    title: "进度日历",
    label: "按日回看",
    note: "点选日期，查看当天的记录、安排和验收。",
    View: Calendar,
  },
  {
    id: "d",
    title: "分工地图",
    label: "沿分支探索",
    note: "从目标追到子目标和负责人，点开节点调整分工。",
    View: MapView,
  },
  {
    id: "e",
    title: "目标清单",
    label: "展开对照",
    note: "按负责人筛选，在同一张表里核对多项目标。",
    View: Ledger,
  },
];
function readRoute() {
  const id = location.hash.slice(1);
  return designs.some((d) => d.id === id) ? id : "";
}
function App() {
  const [route, setRoute] = useState(readRoute);
  const [visited, setVisited] = useState([route]);
  const [serial, setSerial] = useState<Record<string, number>>({});
  const [clean, setClean] = useState(new URLSearchParams(location.search).has("clean"));
  const item = designs.find((d) => d.id === route);
  useEffect(() => {
    function change() {
      const id = readRoute();
      setVisited((old) => (old.includes(id) ? old : [...old, id]));
      setRoute(id);
    }
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    document.title = (item ? item.title : "六种查看方式") + " · Shoggoth 目标";
  }, [item]);
  return (
    <>
      <div className="switch" hidden={!item || clean}>
        {/* biome-ignore lint/a11y/useValidAnchor: preserve baseline anchor element */}
        <a href="#" className="gallerylink" title="查看方案总览">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
          >
            {[1, 9].flatMap((x) =>
              [1, 9].map((y) => (
                <rect x={x} y={y} width="6" height="6" rx="1.5" key={x + "-" + y} />
              )),
            )}
          </svg>
          <span>方案总览</span>
        </a>
        <nav>
          {designs.map((d) => (
            <a key={d.id} href={"#" + d.id} aria-current={d === item ? "page" : undefined}>
              {d.id === "original" ? null : <b>{d.id.toUpperCase()}</b>}
              <span>{d.title}</span>
            </a>
          ))}
        </nav>
        <div className="tools">
          <button
            type="button"
            title="重置当前示例"
            aria-label="重置当前示例"
            onClick={() => setSerial({ ...serial, [route]: (serial[route] || 0) + 1 })}
          >
            <Icon name="history" />
            <span>重置</span>
          </button>
          <button
            type="button"
            title="收起切换栏"
            aria-label="收起切换栏"
            onClick={() => setClean(true)}
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
            >
              <path d="M1 5V1h4m6 0h4v4m0 6v4h-4m-6 0H1v-4" />
            </svg>
          </button>
        </div>
      </div>
      {!item && (
        <main className="gallery">
          <header>
            <div className="brand">
              <img src={logo} alt="" />
              Shoggoth
            </div>
            <span>交互预览　/　示例数据</span>
          </header>
          <div className="intro">
            <h1>
              我的目标<span> · </span>六种查看方式
            </h1>
            <p>选择一版试用。各方案独立保留本次操作，刷新后还原。</p>
          </div>
          <div className="tiles">
            {designs.map((d, i) => (
              <a href={"#" + d.id} key={d.id} className={"tile tile-" + d.id}>
                <div className="thumbnail">
                  {previews[i] ? (
                    <img src={previews[i]} alt={d.title + "预览"} />
                  ) : (
                    <iframe
                      tabIndex={-1}
                      aria-hidden="true"
                      title={d.title}
                      src={i ? "?clean#" + d.id : "../goals/"}
                    />
                  )}
                </div>
                <div className="caption">
                  <b>{i ? d.id.toUpperCase() : "原"}</b>
                  <strong>{i ? d.title : "原版 · 双栏详情"}</strong>
                  {i > 0 && <span>{d.label}</span>}
                  <Icon name="arrow" size={17} />
                </div>
                <p>{d.note}</p>
              </a>
            ))}
          </div>
        </main>
      )}
      {designs.map(
        ({ id, View }) =>
          visited.includes(id) && (
            <div
              hidden={id !== route}
              key={id + serial[id]}
              className={"stage concept-" + id}
              data-clean={clean}
            >
              {View ? (
                <Workspace>
                  <View />
                </Workspace>
              ) : (
                <iframe
                  title="原版双栏"
                  src={previous ? undefined : "../goals/"}
                  srcDoc={previous || undefined}
                />
              )}
            </div>
          ),
      )}
      {item && clean && !location.search.includes("shot") && (
        <button type="button" className="returnSwitch" onClick={() => setClean(false)}>
          切换方案
        </button>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
