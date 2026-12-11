import {
  Page,
  Section,
  Text,
  Callout,
  Metrics,
  LineChart,
  ColumnSeries,
  Table,
  Grid,
  Matrix2x2,
  Diagram,
  ProsCons,
  Properties,
  Segmented,
  Toggle,
  Status,
  CodeBlock,
  useState,
} from "shoggoth/page";

type MetricView = "latency" | "cost";

const days = ["11/15", "11/17", "11/19", "11/21", "11/23", "11/25", "11/27"];
const codexLatency = [2.4, 2.1, 2.3, 1.9, 1.8, 1.7, 1.6];
const grokLatency = [2.9, 2.8, 2.6, 2.5, 2.4, 2.2, 2.1];
const deepseekLatency = [3.6, 3.4, 3.2, 3.3, 3.0, 2.9, 2.8];

const codexCost = [4.2, 3.9, 4.5, 4.1, 3.8, 3.6, 3.4];
const grokCost = [3.1, 3.0, 3.4, 3.2, 2.9, 2.8, 2.7];
const deepseekCost = [0.9, 0.85, 0.95, 0.9, 0.82, 0.78, 0.75];

const runtimeRows = [
  ["Codex Harness", "1.6 s", "$3.40", "96.4%", <Status tone="success">主力推荐</Status>],
  ["Grok Build", "2.1 s", "$2.70", "93.8%", <Status tone="accent">长文分析</Status>],
  ["DeepSeek Harness", "2.8 s", "$0.75", "89.2%", <Status tone="warning">批量降本</Status>],
  ["Pi Local", "1.9 s", "$0.00", "84.5%", <Status tone="neutral">离线隐私</Status>],
];

const filteredRows = runtimeRows.slice(0, 3);

export default function App() {
  const [view, setView] = useState<MetricView>("latency");
  const [onlyCloud, setOnlyCloud] = useState(false);

  return (
    <Page
      title="Shoggoth 多 Runtime 效能与成本周报"
      summary="汇总 2026 年 11 月 15 日至 27 日期间 Shoggoth 本地联邦中 4 个主要 Runtime 的首字延迟、每日 Token 成本、工具一次通过率与选型建议。"
      lang="zh-Hans"
      width="wide"
      sources={[
        "Shoggoth Agent Service 本地运行账本（WorkRun 采样 N = 412，脱敏统计）",
        "各 Runtime 统一上下文基线：16K prompt + MCP 产品工具集",
      ]}
    >
      <Callout lead="Codex 延迟最低且工具稳定性最优，DeepSeek 适合定时批处理降本" tone="info">
        近两周开启上下文去重与 Codex 预热后，首字延迟中位数由 2.4 秒降至 1.6
        秒；对于不需要高难代码推理的 Cron 巡检与早报任务，切到 DeepSeek 可将日均成本压低约 78%。
      </Callout>

      <Section heading="核心概览">
        <Text>下列指标覆盖近 14 天内全部已结算原生 WorkRun，不含取消与预热探针回合。</Text>
        <Metrics
          metrics={[
            { value: "412", label: "采样回合", detail: "直聊 298 · 定时 114" },
            { value: "1.6 s", label: "Codex 首字中位", detail: "较上期 -33%", tone: "success" },
            { value: "$6.85", label: "日均总成本", detail: "启用去重后 -21%", tone: "success" },
            { value: "93.1%", label: "工具一次通过率", detail: "含页面编译校验" },
          ]}
        />
      </Section>

      <Section
        heading="趋势对比"
        caption={
          view === "latency"
            ? "单位：秒（首字响应中位数，越低越好）。"
            : "单位：美元/天（按公开费率估算）。"
        }
        actions={
          <Segmented
            options={[
              { value: "latency", label: "首字延迟" },
              { value: "cost", label: "每日成本" },
            ]}
            value={view}
            onChange={setView}
          />
        }
      >
        {view === "latency" ? (
          <LineChart
            points={days.map((label, i) => ({ label, value: codexLatency[i] }))}
            lines={[
              { label: "Grok Build", values: grokLatency },
              { label: "DeepSeek", values: deepseekLatency },
            ]}
            labels={["Codex"]}
            floor={1}
            ceiling={4}
            unit="s"
            secondary={{ label: "体验目标线 (2.0s)", values: days.map(() => 2.0) }}
            annotations={[{ at: 4, label: "开启上下文去重" }]}
          />
        ) : (
          <ColumnSeries
            labels={days}
            series={[
              { name: "Codex", values: codexCost },
              { name: "Grok Build", values: grokCost },
              { name: "DeepSeek", values: deepseekCost },
            ]}
            stacked
            unit="$"
            reference={{ value: 8.5, label: "日预算上限" }}
          />
        )}
      </Section>

      <Section
        heading="Runtime 综合清单"
        actions={<Toggle label="仅看云端模型" value={onlyCloud} onChange={setOnlyCloud} />}
      >
        <Table
          columns={["Runtime", "首字延迟", "日均成本", "工具通过率", "定位建议"]}
          align={["start", "end", "end", "end", "end"]}
          emphasis={0}
          rows={onlyCloud ? filteredRows : runtimeRows}
        />
      </Section>

      <Grid columns={2}>
        <Section
          heading="性价比与能力象限"
          caption="横轴为单次成本低到高，纵轴为复杂工具链成功率。"
        >
          <Matrix2x2
            axes={{ x: ["成本低", "成本高"], y: ["基础任务", "高难推理"] }}
            quadrants={["高性价比", "旗舰主力", "离线兜底", "需优化"]}
            points={[
              { label: "DeepSeek", x: 0.22, y: 0.68 },
              { label: "Grok Build", x: 0.62, y: 0.82 },
              { label: "Codex", x: 0.78, y: 0.92 },
              { label: "Pi Local", x: 0.12, y: 0.45 },
            ]}
          />
        </Section>
        <Section
          heading="页面组件发布链路"
          caption="编译与类型检查运行在独立 Worker，不阻塞 Service 主线程。"
        >
          <Diagram
            direction="vertical"
            nodes={[
              { id: "agent", label: "Agent 调用 page_write", kind: "terminal" },
              { id: "ast", label: "AST 安全与策略校验", kind: "decision" },
              { id: "tsc", label: "Worker TS 类型检查", kind: "box", detail: "内存虚拟 FS 校验" },
              { id: "sandbox", label: "沙箱渲染与离线导出", kind: "terminal" },
            ]}
            edges={[
              { from: "agent", to: "ast" },
              { from: "ast", to: "tsc", label: "通过" },
              { from: "tsc", to: "sandbox", label: "零错误" },
            ]}
          />
        </Section>
      </Grid>

      <Section heading="页面组件 vs 对话纯文本取舍">
        <ProsCons
          prosHeading="适合做成页面"
          consHeading="应留在对话里"
          pros={[
            "多组指标对比、图表趋势与宽表需要版面展开",
            "需要留下来反复回看、对比口径或导出分享给他人",
            "后续会在同一主题上多轮迭代修订新版",
          ]}
          cons={[
            "一次性问答、名词解释、邮件草稿或早报速览",
            "用户明确要求纯文本、Markdown 或压缩包形式",
            "只是篇幅较长，但并不需要图表或本地视图切换",
          ]}
        />
      </Section>

      <Section heading="推荐触发规则片段（内置提示）">
        <CodeBlock>{`Decision order:
1. Follow explicit user format request first.
2. Otherwise distinguish "a reusable artifact" vs "a one-off answer".
3. Call page_write when layout clarifies charts, wide tables, view filters, or source cross-checks.`}</CodeBlock>
        <Properties
          items={[
            {
              label: "统计口径",
              value: "2026-11-15 至 2026-11-27，所有采样均来自隔离基准测试集。",
            },
            {
              label: "沙箱策略",
              value: "connect-src 'none'，禁用外部请求与表单提交，组件只改本地视图。",
            },
            {
              label: "离线分享",
              value: "支持一键导出单文件自包含 HTML，双击即可离线交互与切换深浅主题。",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
