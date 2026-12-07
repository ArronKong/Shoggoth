import {
  Audio,
  Avatar,
  AvatarStack,
  BackToTop,
  Bars,
  BulletList,
  Button,
  CalendarHeatmap,
  Callout,
  CardCarousel,
  CardGrid,
  Checkbox,
  Checklist,
  CodeBlock,
  Columns,
  ColumnSeries,
  Confirm,
  ConfirmButton,
  DayView,
  Diagram,
  Divider,
  Equation,
  Floating,
  Footnote,
  Frac,
  Gallery,
  Grid,
  Heatmap,
  Image,
  Input,
  Legend,
  LineChart,
  LinkButton,
  LinkCards,
  Matrix2x2,
  Metrics,
  MonthView,
  NumberedList,
  Page,
  PageHero,
  PageMeta,
  Paren,
  PhotoStrip,
  Pie,
  Pow,
  ProductCard,
  ProductRows,
  Properties,
  ProsCons,
  Quote,
  RatingSummary,
  Rows,
  Scatter,
  Section,
  Segmented,
  Select,
  Sequence,
  SourceStamp,
  Sqrt,
  StackedBars,
  Status,
  Stepper,
  Steps,
  Sum,
  SvgArrow,
  Table,
  TableOfContents,
  Text,
  TextLink,
  Toggle,
  Venn,
  Video,
  WeekView,
  computeDAGLayout,
  useGrokTheme,
  useMemo,
  useState,
} from "shoggoth/page";

export default function App() {
  const theme = useGrokTheme();
  const [view, setView] = useState<"count" | "share">("count");
  const [showExtra, setShowExtra] = useState(false);
  const [region, setRegion] = useState<"全区" | "东区" | "西区">("全区");
  const [keyword, setKeyword] = useState("示例");
  const [step, setStep] = useState(1);
  const [tally, setTally] = useState(3);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmNote, setConfirmNote] = useState("");

  const dag = useMemo(
    () =>
      computeDAGLayout({
        nodes: [{ id: "plan" }, { id: "build" }, { id: "review" }],
        edges: [
          { from: "plan", to: "build" },
          { from: "build", to: "review" },
        ],
        direction: "horizontal",
        nodeWidth: 96,
        nodeHeight: 40,
        rankGap: 52,
        nodeGap: 32,
        padding: 12,
      }),
    [],
  );

  const dagLabels: Record<string, string> = {
    plan: "规划",
    build: "制作",
    review: "验收",
  };

  const stepCopy = [
    "选择示例范围",
    "预览示例结果",
    "确认只切换视图，不写入数据",
  ];

  const countRows = [
    ["示例甲", "12", "8"],
    ["示例乙", "9", "11"],
    ["示例丙", "15", "7"],
  ];
  const shareRows = [
    ["示例甲", "33%", "31%"],
    ["示例乙", "25%", "42%"],
    ["示例丙", "42%", "27%"],
  ];

  const heatDays = [
    1, 2, 0, 3, 4, 1, 0, 2, 5, 3, 1, 0, 2, 4, 3, 2, 1, 0, 5, 4, 2, 3, 1, 0, 2, 4, 3, 1, 2, 0,
  ].map((value, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    value,
  }));

  return (
    <Page
      title="页面组件图鉴"
      summary="在一页里浏览 Shoggoth Page SDK 的 73 个组件。通过目录跳到布局、控件、图表、日历、图示、公式、卡片和媒体示例。"
      lang="zh-Hans"
      width="wide"
    >
      <TableOfContents
        title="目录"
        items={[
          { label: "页面骨架", id: "shell" },
          { label: "列表与状态", id: "lists" },
          { label: "人物", id: "people" },
          { label: "布局与控件", id: "controls" },
          { label: "图表", id: "charts" },
          { label: "日历", id: "calendars" },
          { label: "图示", id: "diagrams" },
          { label: "公式", id: "math" },
          { label: "消费者向组件", id: "consumer" },
          { label: "媒体", id: "media" },
          { label: "绘图工具", id: "tools" },
          { label: "数据来源标记", id: "sources" },
        ]}
      />
      <Callout tone="info">
        所有示例使用本地数据。可以直接试用切换、输入、确认和媒体播放。
      </Callout>
      <Section heading="页面骨架" id="shell">
        <Text>
          整页由 `Page` 包裹，标题、摘要、中文语言和宽版宽度都写在页面属性上。`TableOfContents` 在摘要之后列出各节。`Section` 提供分节标题，`Text` 写说明，开篇的提示是 `Callout`。
        </Text>
        <Divider />
        <Text>`Divider` 用在没有新标题、但需要分开两段内容的时候。</Text>
      </Section>
      <Section heading="列表与状态" id="lists">
        <Text>`Metrics` 用来展示少量标题数字，放在点明用途的句子后面，而不是一节的开头。</Text>
        <Metrics
          metrics={[
            { value: "128", label: "示例条目", detail: "虚构计数" },
            { value: "4.2", label: "示例评分", detail: "满分 5" },
            { value: "15", label: "示例天数", detail: "演示区间" },
            { value: "3", label: "示例分组" },
          ]}
        />
        <Text>`BulletList`：无序列表，可嵌套一层。</Text>
        <BulletList
          items={[
            { text: "适合并列要点", items: ["子项同样是示例", "再下一层不会再分节"] },
            "一条列表项保持一行",
          ]}
        />
        <Text>`NumberedList`：编号列表。</Text>
        <NumberedList
          items={[
            { text: "先看目录", items: ["再进入对应小节"], bullets: true },
            "对照清单里的 props",
            "需要时再复制用法",
          ]}
        />
        <Text>`Steps`：带标题和说明的步骤。</Text>
        <Steps
          steps={[
            { title: "打开图鉴", detail: "从目录跳到要看的组件。" },
            { title: "对照清单", detail: "清单写清了用途和主要 props。" },
            { title: "试用清单", detail: "点一下条目即可勾选，再点一次取消。" },
          ]}
        />
        <Text>
          `Checklist` 支持逐项勾选。重新打开同一版本，可继续上次的进度。
        </Text>
        <Checklist
          items={[
            { text: "查看页面骨架", done: true, meta: "页面骨架" },
            { text: "浏览图表示例", done: true },
            { text: "试用音视频控件" },
          ]}
        />
        <Text>`Rows`：一行一项的摘要，可带状态。</Text>
        <Rows
          rows={[
            {
              lead: "01",
              title: "示例任务甲",
              detail: "虚构安排",
              meta: "上午",
              status: { label: "进行中", tone: "success" },
            },
            {
              lead: "02",
              title: "示例任务乙",
              detail: "虚构安排",
              meta: "下午",
              status: { label: "待开始" },
            },
          ]}
        />
        <Text>`ProsCons`：优点与缺点并排。</Text>
        <ProsCons
          pros={["示例方案便于对照组件", "数据写在页里，打开即可看"]}
          cons={["图表视图每次打开时复位", "没有资源的媒体组件不能硬放"]}
          prosHeading="示例优点"
          consHeading="示例限制"
        />
        <Text>`Status`：状态胶囊。</Text>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Status tone="success">已完成</Status>
          <Status tone="warning">需留意</Status>
          <Status tone="danger">已阻塞</Status>
          <Status tone="accent">进行中</Status>
          <Status tone="neutral">未开始</Status>
        </div>
        <Text>`Quote`：引用他人的话。</Text>
        <Quote cite="示例撰稿人，并非真实评论">
          组件应把数据讲清楚，而不是把页面装成别的产品。
        </Quote>
        <Text>`CodeBlock`：可复制的片段。</Text>
        <CodeBlock>{`# 示例配置，可复制，不会在本页执行
locale: zh-Hans
width: wide`}</CodeBlock>
        <Text>`Properties`：同一对象的键值。</Text>
        <Properties
          items={[
            { label: "页面宽度", value: "wide" },
            { label: "语言", value: "zh-Hans" },
            { label: "时区", value: "北京时间（UTC+8）" },
          ]}
        />
        <Text>`Table`：表格。第一列是标签，数值右对齐。</Text>
        <Table
          columns={["组别", "示例计数", "状态"]}
          rows={[
            ["示例甲", "12", { text: "稳定", tone: "success" }],
            ["示例乙", "9", { text: "波动", tone: "warning" }],
            ["示例丙", "3", { text: "不足", tone: "danger" }],
          ]}
          emphasis={0}
          align={["start", "end", "end"]}
        />
        <Text>`LinkCards`：离开本页的链接。下面指向预留的示例域名，不是真实来源。</Text>
        <LinkCards
          links={[
            {
              title: "示例说明页",
              site: "example.com",
              date: "2026-11-28",
              href: "https://example.com/",
            },
            {
              title: "示例参考页",
              site: "example.com",
              date: "2026-11-27",
              href: "https://example.com/help",
            },
          ]}
        />
      </Section>
      <Section heading="人物" id="people">
        <Text>`Avatar` 是单人首字母头像，`AvatarStack` 是多人叠放。人名均为虚构。</Text>
        <Avatar name="林小秋" size={32} />
        <AvatarStack
          people={[
            { name: "林小秋" },
            { name: "周南" },
            { name: "陈一鸣" },
            { name: "苏晚" },
          ]}
          max={3}
          size={32}
          label="示例成员"
        />
        <Text>也可以放进表格单元格。</Text>
        <Table
          columns={["成员", "角色"]}
          rows={[
            [<Avatar name="林小秋" size={24} />, "示例负责人"],
            [
              <AvatarStack
                people={[{ name: "周南" }, { name: "陈一鸣" }]}
                size={24}
              />,
              "示例协作",
            ],
          ]}
        />
      </Section>
      <Section heading="布局与控件" id="controls">
        <Text>
          `Grid` 把块并排，窄屏会折成一列。下面的分段、输入和按钮只改变本页看到的文字，不会写入数据。
        </Text>
        <Text>`Segmented`：在示例计数和占比之间切换表格。</Text>
        <Segmented
          options={[
            { value: "count", label: "计数" },
            { value: "share", label: "占比" },
          ]}
          value={view}
          onChange={setView}
        />
        <Table
          columns={["组别", "本期", "上期"]}
          rows={view === "count" ? countRows : shareRows}
          align={["start", "end", "end"]}
        />
        <Grid columns={2}>
          <Input
            label="示例关键词"
            value={keyword}
            onChange={setKeyword}
            placeholder="输入示例文字"
          />
          <Select
            label="示例范围"
            options={["全区", "东区", "西区"]}
            value={region}
            onChange={setRegion}
          />
        </Grid>
        <Text>
          当前关键词是 {keyword || "（空）"}，范围是 {region}。
        </Text>
        <Toggle label="显示补充说明" value={showExtra} onChange={setShowExtra} />
        {showExtra ? (
          <Text>
            这是由 `Toggle` 打开的补充说明，关闭后只是不再显示，没有保存任何设置。
          </Text>
        ) : null}
        <Text>`Checkbox` 是只读状态，截至 2026 年 11 月 28 日（北京时间）。</Text>
        <Checkbox label="示例核对已完成，截至 2026 年 11 月 28 日" value={true} />
        <Checkbox label="外部复核尚未完成，截至 2026 年 11 月 28 日" value={false} />
        <Text>`Button`：主按钮增加示例计数，旁边的按钮打开确认框。</Text>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Button label="增加计数" variant="primary" onClick={() => setTally(tally + 1)} />
          <Button label="打开确认框" onClick={() => setConfirmOpen(true)} />
          <Button label="不可用示例" disabled onClick={() => undefined} />
        </div>
        <Text>当前示例计数是 {String(tally)}。</Text>
        <Confirm
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title="将示例计数重置为 0？"
          description="只改本页上看到的数字，不会保存或提交任何数据。"
          confirmLabel="重置计数"
          cancelLabel="取消"
          intent="neutral"
          presentation="inline"
          onConfirm={() => {
            setTally(0);
            setConfirmOpen(false);
          }}
        />
        <Text>`ConfirmButton`：按下后先询问再执行。</Text>
        <ConfirmButton
          label="应用示例筛选"
          description="只更新下面这句说明，不会写入数据。"
          confirmLabel="应用"
          cancelLabel="取消"
          intent="primary"
          presentation="inline"
          onConfirm={() => {
            setConfirmNote("已应用示例筛选，未写入任何数据。");
          }}
        />
        {confirmNote ? <Text>{confirmNote}</Text> : null}
        <Text>`Stepper`：按步查看说明。</Text>
        <Stepper step={step} count={3} onChange={setStep} noun="步骤" />
        <Text>{stepCopy[step - 1]}</Text>
        <Text>`Floating` 和 `BackToTop` 放在整页末尾，滚动后可回到顶部。</Text>
      </Section>
      <Section heading="图表" id="charts">
        <Text>
          `Bars` 和 `Columns` 适合少量可比数值，放在两列网格里，避免在宽页上被拉得过宽。数据均为虚构。
        </Text>
        <Grid columns={2}>
          <Bars
            bars={[
              { label: "示例甲", value: 36, display: "36 件" },
              { label: "示例乙", value: 28, display: "28 件" },
              { label: "示例丙", value: 15, display: "15 件" },
            ]}
            emphasis={0}
          />
          <Columns
            points={[
              { label: "第1周", value: 8, display: "8" },
              { label: "第2周", value: 11, display: "11" },
              { label: "第3周", value: 9, display: "9" },
              { label: "第4周", value: 13, display: "13" },
            ]}
            emphasis={3}
          />
        </Grid>
        <Text>`Pie`：整体的构成，`display` 写数量。`StackedBars` 是堆叠条形。</Text>
        <Grid columns={2}>
          <Pie
            parts={[
              { label: "规划", value: 12, display: "12 项" },
              { label: "进行", value: 18, display: "18 项" },
              { label: "收尾", value: 6, display: "6 项" },
            ]}
            total="36 项"
            label="示例构成"
          />
          <StackedBars
            series={["规划", "进行", "收尾"]}
            bars={[
              { label: "甲组", values: [4, 5, 2], display: "11" },
              { label: "乙组", values: [3, 6, 1], display: "10" },
              { label: "丙组", values: [5, 3, 3], display: "11" },
            ]}
          />
        </Grid>
        <Text>
          `LineChart`：多系列折线，自带图例；虚线是对照，点标注是示例低点。横轴只标首、中、末，避免逐点印日期。
        </Text>
        <LineChart
          points={[
            { label: "11-03", value: 22 },
            { label: "", value: 24 },
            { label: "11-10", value: 21 },
            { label: "", value: 26 },
            { label: "11-17", value: 19 },
            { label: "", value: 23 },
            { label: "11-24", value: 25 },
          ]}
          ceiling={30}
          floor={0}
          unit="件"
          lines={[{ label: "示例乙", values: [18, 20, 19, 22, 17, 21, 24] }]}
          secondary={{ label: "对照线", values: [20, 20, 20, 20, 20, 20, 20] }}
          labels={["示例甲"]}
          annotations={[{ at: 4, label: "示例低点" }]}
        />
        <Text>`ColumnSeries`：多系列柱形，带一条示例基准线。</Text>
        <ColumnSeries
          labels={["第1周", "第2周", "第3周", "第4周"]}
          series={[
            { name: "示例甲", values: [8, 10, 9, 12] },
            { name: "示例乙", values: [6, 7, 11, 10] },
          ]}
          unit="件"
          reference={{ value: 10, label: "示例基准" }}
        />
        <Text>`Scatter`：两项度量的散点，点的大小表示第三项，虚线是趋势。</Text>
        <Scatter
          points={[
            { x: 2, y: 8, label: "甲", size: 10, series: "一组" },
            { x: 4, y: 12, label: "乙", size: 16, series: "一组" },
            { x: 5, y: 7, label: "丙", size: 8, series: "二组" },
            { x: 8, y: 14, label: "丁", size: 20, series: "二组" },
            { x: 9, y: 11, label: "戊", size: 12, series: "一组" },
          ]}
          x={{ name: "投入", unit: "小时" }}
          y={{ name: "产出", unit: "件" }}
          size={{ name: "规模" }}
          trend
        />
        <Text>
          `Heatmap` 是行列矩阵；`CalendarHeatmap` 是按日着色，这里用 2026 年 11 月的虚构频次。
        </Text>
        <Heatmap
          rows={["周一", "周二", "周三", "周四", "周五"]}
          columns={["上午", "中午", "下午", "晚间"]}
          values={[
            [2, 4, 3, 1],
            [1, 5, 2, 0],
            [3, 3, 4, 2],
            [0, 2, 5, 1],
            [1, 1, 3, 2],
          ]}
        />
        <CalendarHeatmap
          days={heatDays}
          from="2026-11-01"
          to="2026-11-30"
          note="示例频次，并非真实记录"
        />
      </Section>
      <Section heading="日历" id="calendars">
        <Text>
          下面三块都是示例日程，日期按 2026 年 11 月，标注的「今天」是 11 月 28 日（北京时间）。
        </Text>
        <Text>`DayView`：一天的小时安排。</Text>
        <DayView
          start={9}
          end={18}
          events={[
            { start: 10, end: 11.5, title: "示例晨会", selected: true },
            { start: 13, end: 14, title: "空档", free: true },
            { start: 15, end: 16.5, title: "示例评审", flag: true },
          ]}
          mark={{ at: 12, label: "示例时刻" }}
        />
        <Text>`WeekView`：一周，从 11 月 23 日（周一）起。</Text>
        <WeekView
          week="2026-11-23"
          start={9}
          end={18}
          today="2026-11-28"
          now={10}
          events={[
            { date: "2026-11-23", start: 10, end: 11, title: "示例开工" },
            { date: "2026-11-25", start: 14, end: 16, title: "示例评审" },
            { date: "2026-11-27", start: 9, end: 12, title: "示例整理" },
          ]}
        />
        <Text>`MonthView`：整月日期格。</Text>
        <MonthView
          month="2026-11"
          today="2026-11-28"
          events={[
            { date: "2026-11-06", title: "示例启动" },
            { date: "2026-11-18", title: "示例检查" },
            { date: "2026-11-28", title: "示例回顾" },
          ]}
        />
      </Section>
      <Section heading="图示" id="diagrams">
        <Text>`Diagram`：流程或关系图，组件自行布局。节点和文字都是虚构示例。</Text>
        <Diagram
          nodes={[
            { id: "start", label: "开始", kind: "terminal" },
            { id: "review", label: "是否通过", kind: "decision" },
            { id: "work", label: "示例处理", kind: "box", detail: "虚构步骤" },
            { id: "owner", label: "林小秋", kind: "person", detail: "示例负责人" },
            { id: "done", label: "完成", kind: "terminal" },
          ]}
          edges={[
            { from: "start", to: "review" },
            { from: "owner", to: "review" },
            { from: "review", to: "work", label: "是" },
            { from: "review", to: "done", label: "否", dashed: true },
            { from: "work", to: "done" },
          ]}
        />
        <Text>`Sequence`：参与者之间的消息顺序，不是聊天记录。</Text>
        <Sequence
          actors={[
            { id: "plan", label: "策划", detail: "示例角色" },
            { id: "make", label: "制作", detail: "示例角色" },
            { id: "check", label: "验收", detail: "示例角色" },
          ]}
          messages={[
            { from: "plan", to: "make", label: "提交示例提纲" },
            { from: "make", to: "make", label: "整理示例稿" },
            { note: "以下为回复示意", over: "make" },
            { from: "make", to: "check", label: "送审示例稿" },
            { from: "check", to: "make", label: "通过", reply: true },
          ]}
        />
        <Text>`Matrix2x2` 把条目放进四个象限；`Venn` 表示集合重叠。坐标和条目都是示例。</Text>
        <Grid columns={2}>
          <Matrix2x2
            axes={{ x: ["投入低", "投入高"], y: ["影响低", "影响高"] }}
            quadrants={["优先", "规划", "暂缓", "观察"]}
            points={[
              { label: "示例甲", x: 0.25, y: 0.8 },
              { label: "示例乙", x: 0.7, y: 0.75 },
              { label: "示例丙", x: 0.3, y: 0.25 },
              { label: "示例丁", x: 0.8, y: 0.3 },
            ]}
          />
          <Venn
            sets={[
              { label: "设计", count: 8, items: ["示例稿面", "示例配色"] },
              { label: "工程", count: 10, items: ["示例结构", "示例接口"] },
              { label: "文档", count: 6, items: ["示例说明"] },
            ]}
            overlap="3 项共用"
          />
        </Grid>
      </Section>
      <Section heading="公式" id="math">
        <Text>
          `Equation` 是独立一行的展示公式。下面 (1) 用到 `Frac`、`Pow`、`Sqrt`；第二行用到 `Sum` 与 `Paren`。
        </Text>
        <Equation label="(1)">
          {"x ="}
          <Frac
            num={
              <>
                {"-b ±"}
                <Sqrt>
                  <Pow base="b" exp="2" />
                  {" - 4ac"}
                </Sqrt>
              </>
            }
            den="2a"
          />
        </Equation>
        <Equation>
          <Sum from="k = 1" to="n" />
          <Paren>
            <Frac num="1" den={<Pow base="k" exp="2" />} />
          </Paren>
        </Equation>
      </Section>
      <Section heading="消费者向组件" id="consumer">
        <PageMeta>示例图鉴 · 2026年11月28日</PageMeta>
        <Text>
          下面的商品、店铺和评分都是中性虚构示例，不冒充真实品牌。`PageHero` 是主图与眉题行。
        </Text>
        <PageHero eyebrow="示例陈列">
          <Image
            src="asset:sample-b.png"
            alt="青绿色底上的圆形色块，标有示例照片乙"
            ratio="3/2"
          />
        </PageHero>
        <Text>`Gallery`：可滑动的示例相册。</Text>
        <Gallery
          height={280}
          photos={[
            {
              src: "asset:sample-a.png",
              alt: "浅褐色底上的圆形色块，标有示例照片甲",
            },
            {
              src: "asset:sample-c.png",
              alt: "紫灰色底上的圆形色块，标有示例照片丙",
            },
            {
              src: "asset:sample-d.png",
              alt: "暖黄色底上的圆形色块，标有示例照片丁",
            },
          ]}
        />
        <Text>`PhotoStrip`：横向滚动的示例瓦片。</Text>
        <PhotoStrip
          tileWidth={160}
          imageHeight={160}
          items={[
            {
              image: "asset:sample-a.png",
              alt: "浅褐色底上的圆形色块，标有示例照片甲",
              title: "北窗帆布托特包",
              price: "¥128",
              note: "虚构商品",
              store: "示例杂货铺",
            },
            {
              image: "asset:sample-b.png",
              alt: "青绿色底上的圆形色块，标有示例照片乙",
              title: "晨雾陶瓷杯",
              price: "¥56",
              note: "虚构商品",
              store: "示例工坊",
            },
            {
              image: "asset:sample-c.png",
              alt: "紫灰色底上的圆形色块，标有示例照片丙",
              title: "窗台阅读灯",
              price: "¥189",
              note: "虚构商品",
              store: "示例工坊",
            },
            {
              image: "asset:sample-d.png",
              alt: "暖黄色底上的圆形色块，标有示例照片丁",
              title: "溪石笔记本",
              price: "¥42",
              note: "虚构商品",
              store: "示例杂货铺",
            },
          ]}
        />
        <Text>`RatingSummary`：评分与评价数量。</Text>
        <RatingSummary rating={4.6} reviews={48} />
        <Text>`ProductCard` 与 `CardCarousel`：单件商品卡片的小组陈列。</Text>
        <CardCarousel label="示例商品">
          <ProductCard
            title="北窗帆布托特包"
            price="¥128"
            note="示例商品，店铺为虚构"
            store="示例杂货铺"
            rating={4.6}
            reviews={48}
            image="asset:sample-a.png"
            alt="浅褐色底上的圆形色块，标有示例照片甲"
            badge="示例首选"
            imageHeight={200}
          />
          <ProductCard
            title="晨雾陶瓷杯"
            price="¥56"
            note="示例商品，店铺为虚构"
            store="示例工坊"
            rating={4.4}
            reviews={26}
            image="asset:sample-b.png"
            alt="青绿色底上的圆形色块，标有示例照片乙"
            imageHeight={200}
          />
          <ProductCard
            title="窗台阅读灯"
            price="¥189"
            note="示例商品，店铺为虚构"
            store="示例工坊"
            rating={4.8}
            reviews={19}
            image="asset:sample-c.png"
            alt="紫灰色底上的圆形色块，标有示例照片丙"
            imageHeight={200}
          />
        </CardCarousel>
        <Text>`ProductRows`：多件商品的缩略图列表。</Text>
        <ProductRows
          items={[
            {
              title: "溪石笔记本",
              price: "¥42",
              note: "虚构商品",
              store: "示例杂货铺",
              rating: 4.3,
              reviews: 31,
              image: "asset:sample-d.png",
              alt: "暖黄色底上的圆形色块，标有示例照片丁",
            },
            {
              title: "山径折叠椅",
              price: "¥260",
              note: "虚构商品",
              store: "示例工坊",
              rating: 4.1,
              reviews: 14,
              image: "asset:sample-e.png",
              alt: "蓝灰色底上的圆形色块，标有示例照片戊",
            },
          ]}
        />
        <Text>`CardGrid`：多张紧凑卡片网格。</Text>
        <CardGrid label="示例紧凑陈列">
          <ProductCard
            compact
            title="北窗帆布托特包"
            price="¥128"
            note="虚构商品"
            store="示例杂货铺"
            rating={4.6}
            reviews={48}
            image="asset:sample-a.png"
            alt="浅褐色底上的圆形色块，标有示例照片甲"
          />
          <ProductCard
            compact
            title="晨雾陶瓷杯"
            price="¥56"
            note="虚构商品"
            store="示例工坊"
            rating={4.4}
            reviews={26}
            image="asset:sample-b.png"
            alt="青绿色底上的圆形色块，标有示例照片乙"
          />
          <ProductCard
            compact
            title="窗台阅读灯"
            price="¥189"
            note="虚构商品"
            store="示例工坊"
            rating={4.8}
            reviews={19}
            image="asset:sample-c.png"
            alt="紫灰色底上的圆形色块，标有示例照片丙"
          />
          <ProductCard
            compact
            title="溪石笔记本"
            price="¥42"
            note="虚构商品"
            store="示例杂货铺"
            rating={4.3}
            reviews={31}
            image="asset:sample-d.png"
            alt="暖黄色底上的圆形色块，标有示例照片丁"
          />
          <ProductCard
            compact
            title="山径折叠椅"
            price="¥260"
            note="虚构商品"
            store="示例工坊"
            rating={4.1}
            reviews={14}
            image="asset:sample-e.png"
            alt="蓝灰色底上的圆形色块，标有示例照片戊"
          />
          <ProductCard
            compact
            title="林间羊毛毯"
            price="¥320"
            note="虚构商品"
            store="示例杂货铺"
            rating={4.5}
            reviews={22}
            image="asset:sample-f.png"
            alt="朴色底上的圆形色块，标有示例照片己"
          />
        </CardGrid>
        <Text>`LinkButton` 与 `TextLink` 指向预留的示例域名。</Text>
        <LinkButton label="查看说明" href="https://example.com/" />
        <LinkButton label="了解更多" href="https://example.com/help" variant="text" />
        <Properties
          items={[
            {
              label: "示例站点",
              value: <TextLink href="https://example.com/">example.com</TextLink>,
            },
          ]}
        />
        <Footnote>本页为组件图鉴中的虚构示例，商品与店铺均不存在。</Footnote>
      </Section>
      <Section heading="媒体" id="media">
        <Grid columns={2}>
          <Image
            src="asset:sample-a.png"
            alt="浅褐色底上的圆形色块，标有示例照片甲"
            caption="Image · 本地示例图片"
            ratio="16 / 9"
          />
          <Video
            src="asset:sample-motion.mp4"
            alt="蓝色方块沿网格移动的短片"
            caption="Video · 本地动效短片"
            autoplay={false}
          />
        </Grid>
        <Audio
          src="asset:sample-tone.mp3"
          alt="简短的合成提示音"
          caption="Audio · 本地合成提示音"
          width={440}
        />
      </Section>
      <Section heading="绘图工具" id="tools">
        <Text>
          `Legend` 只放在自定义图形上方。`computeDAGLayout` 计算节点位置，`SvgArrow` 画箭头，颜色和字体取自 `useGrokTheme()`。
        </Text>
        <Legend names={["示例步骤"] } dots />
        <svg
          width="100%"
          height={dag.height}
          viewBox={`0 0 ${dag.width} ${dag.height}`}
          preserveAspectRatio="xMinYMid meet"
          role="img"
          aria-label="用 computeDAGLayout 和 SvgArrow 绘制的示例流程"
        >
          {dag.edges.map((edge) => (
            <SvgArrow
              key={`${edge.from}-${edge.to}`}
              from={[edge.sourceX, edge.sourceY]}
              to={[edge.targetX, edge.targetY]}
              color={theme.border.strong}
              strokeWidth={2}
            />
          ))}
          {dag.nodes.map((node) => (
            <g key={node.id}>
              <rect
                x={node.x}
                y={node.y}
                width={96}
                height={40}
                rx={theme.radius.md}
                fill={theme.fill.secondary}
                stroke={theme.border.default}
              />
              <text
                x={node.x + 48}
                y={node.y + 20}
                dominantBaseline="central"
                textAnchor="middle"
                fill={theme.text.primary}
                fontFamily={theme.font.family}
                fontSize={theme.font.label.fontSize}
              >
                {dagLabels[node.id] ?? node.id}
              </text>
            </g>
          ))}
        </svg>
      </Section>
      <Section heading="数据来源标记" id="sources">
        <Text>`SourceStamp` 显示来源的快照时间或更新状态。</Text>
        <SourceStamp visible source={{ value: null, asOf: "2026-11-27T08:00:00Z", fresh: false }} />
        <SourceStamp visible source={{ value: null, asOf: "2026-11-27T08:00:00Z", fresh: true }} />
      </Section>
      <Floating edge="bottom" align="end">
        <BackToTop label="回到顶部" />
      </Floating>
    </Page>
  );
}
