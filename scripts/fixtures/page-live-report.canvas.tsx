import {
  Page,
  TableOfContents,
  Section,
  Rows,
  LineChart,
  Metrics,
  Button,
  SourceStamp,
  Checklist,
  Segmented,
  useState,
  useSource,
  refreshSources,
} from "shoggoth/page";

const sections = [
  { id: "overview", label: "运行概览" },
  { id: "trend", label: "处理趋势" },
  { id: "details", label: "采样明细" },
];
const hours = ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"];
type Sample = { count: number; values: number[]; batches: string[] };

export default function Report() {
  const source = useSource<Sample>("activity");
  const sample = source.value ?? { count: 0, values: [0, 0, 0, 0, 0, 0], batches: [] };
  const [view, setView] = useState("单时段");
  let total = 0;
  const points = sample.values.map((value, i) => {
    total += value;
    return { label: hours[i], value: view === "累计" ? total : value };
  });
  return (
    <Page
      title="任务处理报告"
      summary="观察各时段的处理量与当日累计趋势。"
      width="wide"
      lang="zh-Hans"
    >
      <TableOfContents title="报告目录" items={sections} />
      <Section heading="运行概览" id="overview">
        <Rows rows={sample.batches.map((title) => ({ title }))} />
        <Checklist items={[{ text: "核对采样" }]} />
      </Section>
      <Section
        heading="处理趋势"
        id="trend"
        actions={<Button label="刷新数据" onClick={() => refreshSources(["activity"])} />}
      >
        <Segmented value={view} onChange={setView} options={["单时段", "累计"]} />
        <Metrics
          metrics={[{ label: "已处理任务", value: String(sample.count), detail: "当天合计" }]}
        />
        <LineChart ceiling={200} points={points} />
        <SourceStamp visible source={source} />
      </Section>
      <Section heading="采样明细" id="details">
        <Rows
          rows={hours.map((time, i) => ({
            title: time,
            detail: "时段处理量",
            meta: String(sample.values[i]),
          }))}
        />
        <Checklist
          items={[
            { text: "核对采样", meta: "明细" },
            { text: "确认时间范围", done: true },
          ]}
        />
      </Section>
    </Page>
  );
}
