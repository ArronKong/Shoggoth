import { useState } from "react";
import { Agent, AllButton, Icon, NewButton, useGoals } from "./model";
import "./digest.css";

// A small printed landscape, switching subject as the next request comes into focus.
function Print({ product, finished }: { product: boolean; finished: boolean }) {
  return (
    <svg
      className="print"
      viewBox="0 0 650 330"
      preserveAspectRatio="xMaxYMax slice"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id="dots"
          width="4.6"
          height="4.6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(30)"
        >
          <circle r="1" cx="1.8" cy="1.8" fill="#204637" opacity=".46" />
        </pattern>
        <linearGradient id="mist">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".44" stopColor="white" />
        </linearGradient>
        <mask id="edge">
          <rect width="650" height="330" fill="url(#mist)" />
        </mask>
        <g id="tree">
          <path d="M0 2v64" stroke="#1f4839" strokeWidth="2" />
          <path d="M0 0q-32 53 0 54Q26 48 0 0" fill="#245540" />
          <path d="M0 0v54q27-5 0-54" fill="#183e31" />
        </g>
      </defs>
      <g mask="url(#edge)">
        <circle cx="436" cy="115" r="83" fill={finished ? "#edb336" : "#f97949"} />
        <path d="M0 198Q88 120 200 164T465 152Q558 89 665 98V330H0" fill="#efd088" />
        <path
          d="M0 198Q88 120 200 164T465 152Q558 89 665 98V330H0"
          fill="url(#dots)"
          opacity=".44"
        />
        <path d="M0 213Q156 72 379 188T669 125V330H0" fill="#aeb978" />
        <path d="M0 213Q156 72 379 188T669 125V330H0" fill="url(#dots)" />
        <path d="M172 270Q505 174 652 125V330H0Z" fill="#376647" />
        <path d="M-25 235Q114 172 300 203T672 214V340H0Z" fill="#fabc50" />
        <path d="M94 270c291 3 344-52 448-65-48 19-190 85-358 100Z" fill="#ffefc9" />
        <path d="M-40 263Q132 206 283 277T667 257V336H0" fill="#476f42" />
        <path d="M-40 263Q132 206 283 277T667 257V336H0" fill="url(#dots)" />
        <path d="M240 340Q507 218 660 206V340Z" fill="#173e31" />
        {[
          [551, 99, 1.25],
          [581, 63, 1.95],
          [626, 87, 1.15],
          [220, 164, 0.78],
          [241, 176, 0.56],
          [170, 148, 1],
        ].map(([x, y, s]) => (
          <use key={x} href="#tree" transform={`translate(${x} ${y}) scale(${s})`} />
        ))}
        <g fill="none" stroke="#1a362f" strokeWidth="2.4" strokeLinecap="round">
          <path d="M212 74q13-2 19 7 4-13 18-16m4 21q10 0 14 6 6-10 13-10m-5-31q7-2 10 2 3-7 10-8" />
        </g>
        {product ? (
          <g stroke="#122e26" strokeWidth="6">
            <circle cx="421" cy="155" r="78" fill="#fff2ce" />
            <circle cx="421" cy="155" r="54" fill="#f97849" />
            <circle cx="421" cy="155" r="32" fill="#fff2ce" />
            <circle cx="421" cy="155" r="11" fill="#183d32" />
            <path d="m421 155 99-96-1-22-24 26 1 23 23 1 24-26-23-2" fill="#16382d" />
          </g>
        ) : (
          <g transform="translate(360 72)">
            <path
              d="M62 97 49 126 4 134M77 98l35 26-21 35"
              fill="none"
              stroke="#152e28"
              strokeWidth="13"
              strokeLinejoin="round"
            />
            <path
              d="M68 71 98 36 116 62 141 43M80 39 49 42 26 68"
              fill="none"
              stroke="#172d26"
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path d="m41 107 24-44 28 8-3 41-23 1-4-5Z" fill="#142c27" />
            <path d="M83 36q8-10 17-2l7 18-10 5-7 28-35-7 11-23-7-10Z" fill="#fff4d7" />
            <path d="M70 23q0-9 8-12 17-5 28 3l3 13-8 1-3 10-14-4Z" fill="#142a24" />
            <path d="M85 11Q78-4 62 9T32 10Q46 40 68 25Z" fill="#142a24" />
            <path d="m3 127-5 15-4 2-2-22 12-4Zm91 25 9 12 12 1-5 5-25-1-1-9Z" fill="#fff4d7" />
          </g>
        )}
        <g stroke="#a9bc75" fill="none" strokeWidth="2">
          {Array.from({ length: 23 }, (_, n) => (
            <path
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              key={n}
              d={`M${487 + n * 8} 340q${(n % 4) * 9 - 15} -55 ${(n % 3) * 17 - 12} -${36 + (n % 6) * 11}`}
            />
          ))}
        </g>
      </g>
    </svg>
  );
}
export function Digest() {
  const m = useGoals();
  const [index, setIndex] = useState(0);
  const [feed, setFeed] = useState("latest");
  const task = m.attention.length ? m.attention[index % m.attention.length] : null;
  const product = task?.id === "product";
  const rows =
    feed === "latest"
      ? ["health", "code", "research", "product", "reading"]
          .map(m.goal)
          .filter((g) => !m.pending(g))
          .sort((a, b) => Number(b.log[0][0] === "刚刚") - Number(a.log[0][0] === "刚刚"))
          .slice(0, 4)
      : m.goals.filter((g) => g.state !== "done");
  return (
    <main className="digest">
      <header>
        <div className="mast">
          <Icon name="sun" size={24} />
          目标简报
        </div>
        <div className="row">
          <AllButton />
          <NewButton />
        </div>
      </header>
      <div className="issue">
        <span>2026 年 12 月 18 日　星期五</span>
        <span>第 51 周　/　晚间</span>
      </div>
      <section className="feature">
        <Print product={product} finished={!task} />
        <div className="letter" key={task?.id || "empty"}>
          <div className="kicker">
            <i />
            {task ? "待我处理 · 还剩 " + m.attention.length + " 项" : "今日已处理完毕"}
          </div>
          <h1>
            {!task ? "今天的事，都办妥了。" : product ? "可以通过验收了吗？" : "今天，运动了吗？"}
          </h1>
          <p>
            {!task
              ? "周日晚上，小助手会整理本周进展。"
              : product
                ? "12 个关键场景已全部通过复测，等你验收。"
                : "周一和周三已完成，今天是本周第三次。"}
          </p>
          {task && (
            <button type="button" className="by" onClick={() => m.detail(task.id)}>
              <Agent name={product ? task.lead : m.team[0].lead} /> · {task.title}
              <Icon name="right" size={13} />
            </button>
          )}
          <div className="row">
            {!task ? (
              <AllButton />
            ) : product ? (
              <button type="button" className="solid" onClick={() => m.act(task)}>
                查看验收证据
                <Icon name="arrow" />
              </button>
            ) : (
              <>
                <button type="button" className="solid" onClick={() => m.train("已完成")}>
                  <Icon name="check" />
                  已完成
                </button>
                <button type="button" className="lineBtn" onClick={() => m.train("未完成")}>
                  今天没练
                </button>
              </>
            )}
            {m.attention.length > 1 && (
              <button type="button" className="later" onClick={() => setIndex(index + 1)}>
                下一项
                <Icon name="arrow" size={16} />
              </button>
            )}
          </div>
        </div>
      </section>
      <div className="digestGrid">
        <section>
          <div className="row subhead">
            <h2>{feed === "latest" ? "最近进展" : "当前目标"}</h2>
            <button type="button" onClick={() => setFeed(feed === "latest" ? "all" : "latest")}>
              {feed === "latest" ? "查看全部" : "只看最近"}
              <Icon name="right" size={13} />
            </button>
          </div>
          {rows.map((g) => (
            <button type="button" key={g.id} className="dispatch" onClick={() => m.detail(g.id)}>
              <Agent name={g.lead} solo />
              <span>
                <b>{g.title}</b>
                <small>{feed === "latest" ? g.log[0][2] : m.summary(g)}</small>
              </span>
              <time>{feed === "latest" ? g.log[0][0] : m.state(g)}</time>
            </button>
          ))}
        </section>
        <aside>
          <h2>接下来</h2>
          {[
            ["19", "周六", "整理本周第三份饮食记录", "health"],
            ["20", "周日", "回顾四周的健康计划", "health"],
            ["25", "周五", "核对首次任务成功率", "product"],
          ].map(([d, w, label, id]) => (
            <button type="button" key={d} className="upNext" onClick={() => m.detail(id)}>
              <span>
                <b>{d}</b>
                {w}
              </span>
              <span>
                {label}
                <small>
                  {m.goal(id).state === "paused"
                    ? "已暂停"
                    : d === "19"
                      ? m.team[1].lead
                      : m.goal(id).lead}
                </small>
              </span>
              <Icon name="right" size={14} />
            </button>
          ))}
        </aside>
      </div>
    </main>
  );
}
