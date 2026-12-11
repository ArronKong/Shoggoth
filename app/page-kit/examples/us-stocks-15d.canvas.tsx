import {
  Page,
  Section,
  Text,
  Callout,
  LineChart,
  Table,
  Columns,
  Grid,
  Properties,
  LinkCards,
  Segmented,
  useState,
} from "grok/canvas";

type DailyView = "close" | "chg";

const dates = [
  "11/6",
  "11/9",
  "11/10",
  "11/11",
  "11/12",
  "11/13",
  "11/16",
  "11/17",
  "11/18",
  "11/19",
  "11/20",
  "11/23",
  "11/24",
  "11/25",
  "11/27",
];

const dateLabels = [
  "11月6日",
  "11月9日",
  "11月10日",
  "11月11日",
  "11月12日",
  "11月13日",
  "11月16日",
  "11月17日",
  "11月18日",
  "11月19日",
  "11月20日",
  "11月23日",
  "11月24日",
  "11月25日",
  "11月27日",
];

const showLabel = [
  true,
  false,
  false,
  true,
  false,
  false,
  true,
  false,
  false,
  false,
  true,
  false,
  false,
  true,
  true,
];

const spxIdx = [
  100, 102.35, 101.95, 103.29, 102.92, 102.51, 100.54, 99.51, 99.28, 97.27, 93.68, 98.11, 97.62,
  97.37, 98.92,
];
const djiIdx = [
  100, 102.15, 101.84, 102.34, 101.97, 102.07, 100.63, 98.97, 97.88, 95.73, 93.88, 96.7, 97.53,
  97.85, 99,
];
const ndxIdx = [
  100, 103.4, 102.78, 105.13, 104.81, 103.53, 100.77, 100.04, 100.47, 98.25, 92.73, 99.1, 97.13,
  96.51, 99.02,
];

const spxClose = [
  7376.86, 7549.94, 7520.93, 7619.38, 7592.4, 7561.67, 7416.59, 7340.53, 7323.63, 7175.83, 6910.39,
  7237.17, 7201.09, 7182.78, 7297.49,
];
const djiClose = [
  51285.73, 52389.75, 52231.89, 52486.49, 52297.09, 52347.55, 51608.17, 50759.42, 50198.17,
  49097.06, 48147.33, 49595.31, 50018.7, 50182.95, 50774.94,
];
const ndxClose = [
  26989.99, 27907.63, 27740.79, 28374.25, 28289.19, 27943.74, 27197.15, 27001.78, 27116.26,
  26517.05, 25028.98, 26746.1, 26214.17, 26046.9, 26726.39,
];
const vixClose = [
  25.64, 19.92, 19.46, 17.49, 18.7, 19.3, 22.91, 25.46, 24.56, 28.44, 35.89, 26.62, 26.36, 28.29,
  23.81,
];
const spxVolBn = [
  5.7, 5.82, 5.06, 4.49, 4.69, 4.37, 5.15, 5.17, 5.39, 5.69, 6.68, 5.61, 5.24, 5.52, 1.72,
];

const spxChg = [
  "+0.31%",
  "+2.35%",
  "-0.38%",
  "+1.31%",
  "-0.35%",
  "-0.40%",
  "-1.92%",
  "-1.03%",
  "-0.23%",
  "-2.02%",
  "-3.70%",
  "+4.73%",
  "-0.50%",
  "-0.25%",
  "+1.60%",
];
const djiChg = [
  "-0.46%",
  "+2.15%",
  "-0.30%",
  "+0.49%",
  "-0.36%",
  "+0.10%",
  "-1.41%",
  "-1.64%",
  "-1.11%",
  "-2.19%",
  "-1.93%",
  "+3.01%",
  "+0.85%",
  "+0.33%",
  "+1.18%",
];
const ndxChg = [
  "+1.35%",
  "+3.40%",
  "-0.60%",
  "+2.28%",
  "-0.30%",
  "-1.22%",
  "-2.67%",
  "-0.72%",
  "+0.42%",
  "-2.21%",
  "-5.61%",
  "+6.86%",
  "-1.99%",
  "-0.64%",
  "+2.61%",
];
const vixChg = [
  "-9.01%",
  "-22.31%",
  "-2.31%",
  "-10.12%",
  "+6.92%",
  "+3.21%",
  "+18.70%",
  "+11.13%",
  "-3.53%",
  "+15.80%",
  "+26.20%",
  "-25.83%",
  "-0.98%",
  "+7.32%",
  "-15.84%",
];

function fmtIdx(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const closeRows = dateLabels.map((label, i) => [
  label,
  fmtIdx(spxClose[i]),
  fmtIdx(djiClose[i]),
  fmtIdx(ndxClose[i]),
  fmtIdx(vixClose[i]),
]);
const chgRows = dateLabels.map((label, i) => [label, spxChg[i], djiChg[i], ndxChg[i], vixChg[i]]);

export default function App() {
  const [view, setView] = useState<DailyView>("close");

  return (
    <Page
      title="美股近15个交易日行情"
      summary="以2026年11月6日至11月27日这15个交易日计，标普500、道琼斯工业和纳斯达克100均先扬后抑再部分回升，区间分别下跌1.08%、1.00%和0.98%。"
      lang="zh-Hans"
      width="wide"
      sources={[
        "Yahoo Finance 日线收盘价：^GSPC、^DJI、^NDX、^IXIC、^VIX，于2026年11月28日 10:07（北京时间）拉取",
        "11月27日标普500、道指、纳斯达克综指收盘与路透社、CNBC报道交叉核对",
        "NYSE 2026年节假日与提早收市安排",
      ]}
    >
      <Callout lead="三大指数区间均收跌约1%">
        走势高度同步：11月上旬先反弹，11月16日至20日连续回落，20日探出区间低点，随后五个交易日部分收复。以11月6日收盘为100，截至11月27日，标普500、道指和纳斯达克100分别收于98.92、99.00和99.02。11月27日为感恩节后半日市，成交量明显偏低，不能与全日市直接比较。
      </Callout>

      <Section heading="三大指数同步走势" caption="以11月6日收盘为100。虚线为基期水平。">
        <LineChart
          points={dates.map((label, i) => ({
            label: showLabel[i] ? label : "",
            value: spxIdx[i],
          }))}
          lines={[
            { label: "道琼斯工业", values: djiIdx },
            { label: "纳斯达克100", values: ndxIdx },
          ]}
          labels={["标普500", "11月6日＝100"]}
          secondary={{ label: "11月6日＝100", values: dates.map(() => 100) }}
          floor={90}
          ceiling={110}
          format={(v: number) => String(v)}
          annotations={[{ at: 10, label: "11/20 低点" }]}
        />
        <Text>纳斯达克100弹性更大：上旬反弹更高，11月20日回撤也更深，后续修复幅度同样更大。</Text>
      </Section>

      <Section heading="期初与期末点位" caption="涨跌幅为11月27日收盘相对11月6日收盘。">
        <Table
          columns={["指数", "11月6日收盘", "11月27日收盘", "涨跌点", "涨跌幅"]}
          align={["start", "end", "end", "end", "end"]}
          rows={[
            ["标普500", "7,376.86", "7,297.49", "-79.37", { text: "-1.08%", tone: "warning" }],
            [
              "道琼斯工业",
              "51,285.73",
              "50,774.94",
              "-510.79",
              { text: "-1.00%", tone: "warning" },
            ],
            [
              "纳斯达克100",
              "26,989.99",
              "26,726.39",
              "-263.60",
              { text: "-0.98%", tone: "warning" },
            ],
            ["VIX", "25.64", "23.81", "-1.83", "-7.14%"],
          ]}
        />
      </Section>

      <Section
        heading="逐日收盘"
        caption="首日涨跌幅相对前一交易日（11月5日）收盘。"
        actions={
          <Segmented
            options={[
              { value: "close", label: "收盘价" },
              { value: "chg", label: "当日涨跌幅" },
            ]}
            value={view}
            onChange={setView}
          />
        }
      >
        <Table
          columns={["日期", "标普500", "道指", "纳斯达克100", "VIX"]}
          align={["start", "end", "end", "end", "end"]}
          rows={view === "close" ? closeRows : chgRows}
        />
      </Section>

      <Grid columns={2}>
        <Section
          heading="标普500成交量"
          caption="单位：十亿股。来自 Yahoo Finance 标普500成交量。11月27日为半日市，成交不能与全日市直接比较。"
        >
          <Columns
            emphasis={10}
            points={dates.map((label, i) => ({
              label,
              value: spxVolBn[i],
              display: spxVolBn[i].toFixed(2),
            }))}
          />
        </Section>
        <Section
          heading="VIX 收盘"
          caption="CBOE 波动率指数，Yahoo Finance 日线。Yahoo 在11月26日（感恩节休市）也有一条记录，已剔除，未纳入统计。"
        >
          <LineChart
            points={dates.map((label, i) => ({
              label: showLabel[i] ? label : "",
              value: vixClose[i],
            }))}
            labels={["VIX"]}
            floor={15}
            ceiling={40}
            format={(v: number) => String(v)}
            annotations={[{ at: 10, label: "收盘 35.89" }]}
          />
        </Section>
      </Grid>

      <Section heading="口径与来源">
        <Properties
          items={[
            {
              label: "统计口径",
              value: "最近15个美股交易日，以收盘价计。日历区间为2026年11月6日至11月27日。",
            },
            {
              label: "休市说明",
              value:
                "11月26日感恩节全天休市；周末不交易。11月27日为感恩节后半日市，东部时间 13:00 收市。",
            },
            {
              label: "数据截止",
              value:
                "2026年11月27日美股收盘。Yahoo Finance 记录的标普500收盘时间戳为东部时间 13:38:39，即北京时间 11月28日 02:38。数据于2026年11月28日 10:07（北京时间）拉取。",
            },
            {
              label: "核对",
              value:
                "11月27日标普500收于7,297.49、道指收于50,774.94、纳斯达克综指收于24,129.50，与路透社和CNBC报道一致。纳斯达克100收盘以 Yahoo Finance 为准。",
            },
          ]}
        />
        <LinkCards
          links={[
            {
              title: "Yahoo Finance 标普500历史行情",
              site: "Yahoo Finance",
              href: "https://finance.yahoo.com/quote/%5EGSPC/history/",
            },
            {
              title: "Yahoo Finance 道琼斯工业历史行情",
              site: "Yahoo Finance",
              href: "https://finance.yahoo.com/quote/%5EDJI/history/",
            },
            {
              title: "Yahoo Finance 纳斯达克100历史行情",
              site: "Yahoo Finance",
              href: "https://finance.yahoo.com/quote/%5ENDX/history/",
            },
            {
              title: "Yahoo Finance VIX 历史行情",
              site: "Yahoo Finance",
              href: "https://finance.yahoo.com/quote/%5EVIX/history/",
            },
            {
              title: "Wall Street ends higher as battered AI stocks gain in volatile week",
              site: "Reuters / Investing.com",
              date: "2026-11-27",
              href: "https://www.investing.com/news/stock-market-news/wall-st-futures-surge-as-investors-return-from-holiday-5053052",
            },
            {
              title: "Dow rallies nearly 600 points to close out best week since 2022",
              site: "CNBC",
              date: "2026-11-27",
              href: "https://www.cnbc.com/2026/11/26/stock-market-today-live-updates.html",
            },
            {
              title: "NYSE Holidays and Trading Hours",
              site: "NYSE",
              href: "https://www.nyse.com/trade/hours-calendars/",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
