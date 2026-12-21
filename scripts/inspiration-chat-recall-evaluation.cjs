"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const {
  InspirationChatRecall,
  modelEvidence,
} = require("../app/agent-service/inspiration-chat-recall");
const { InspirationStore } = require("../app/agent-service/inspiration-store");
const { LocalEmbeddingService } = require("../app/agent-service/local-embedding-service");
const { hashText } = require("../app/agent-service/e5-encoder");
const { transaction } = require("../app/agent-service/inspiration-database");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");

// These topics and queries are fixed before running the local embedding model.
// The quiet cases include shared vocabulary paired with a different task.
const heldOut = [
  [
    "把处理结果悬浮在指针旁边，用户看完可以继续工作。",
    [
      "桌面组件的预览应该放哪里？",
      "怎么展示结果才不用换窗口？",
      "用户正在操作的时候怎么放反馈？",
      "能让桌面弹出内容紧贴当前工作吗？",
      "Where should the result appear without shifting focus?",
    ],
    [
      "网页证书过期怎么续签？",
      "鼠标滚轮反向了怎么改？",
      "C 语言指针有几种类型？",
      "怎么测试网页打印纸张大小？",
      "Who won the basketball game?",
    ],
  ],
  [
    "会议里切出去记想法容易漏听后半句，随手记要用快捷键打开，回车即收起。",
    [
      "菜单栏只留一个动作，会议期间应该放什么？",
      "怎么随手记一条又不离开会议？",
      "记录窗口要怎么快速打开和关闭？",
      "开讨论会的时候如何避免记想法打断注意力？",
      "How can I jot something down without missing the next sentence?",
    ],
    [
      "一个会议室的消防人数上限怎么查？",
      "怎么修改 Outlook 的会议时区？",
      "外接键盘的回车键坏了怎么办？",
      "请改一下会议纪要附件的文档格式。",
      "What's the UTC offset of Tokyo?",
    ],
  ],
  [
    "导出财务表前先保留原件，再生成脱敏副本给合作伙伴。",
    [
      "要给合作伙伴发账目时怎样保护隐私？",
      "给外部客户的财务文件能藏起个人信息吗？",
      "共享报表以前要先留一份原始数据吗？",
      "传送收入清单前要怎么处理敏感列？",
      "How should we redact a spreadsheet before sharing it with a partner?",
    ],
    [
      "财务表格里的百分号怎么显示两位小数？",
      "合作伙伴网站的首页字体是什么？",
      "财务季度的英文缩写怎么写？",
      "怎么更换收据打印机里的纸？",
      "How many columns are in a chessboard?",
    ],
  ],
  [
    "第一次尝试登山路线，先走靠近交通站点的短环线，天气变差可以撤回。",
    [
      "刚开始徒步，该挑哪种路线？",
      "怎样安排初次爬山才容易折返？",
      "天气不确定的话周末试走怎么选？",
      "新手想体验登山，怎么保留中途回去的选择？",
      "What's a first hike that is easy to bail out of?",
    ],
    [
      "交通站点能不能给公交卡充值？",
      "登山鞋的鞋带散了怎么系？",
      "怎么改日历的天气单位？",
      "SVG 怎么画一条闭合环线？",
      "What time does the museum open?",
    ],
  ],
  [
    "待读列表只保留正在读的一本和下一本，其他书先放回书架。",
    [
      "待阅读太多时怎么让书单保持可用？",
      "我总在不同书之间切换，能怎么收敛？",
      "书架应用的当前阅读区要显示几本？",
      "突然想读第三本的话要怎么记下来？",
      "How can I keep my reading queue short?",
    ],
    [
      "怎么查一本书的 ISBN？",
      "书架的板材宽度怎么量？",
      "电子书封面应该用 JPEG 吗？",
      "Python 中列表下标从几开始？",
      "What page size is A4?",
    ],
  ],
  [
    "商品发货后应从同一配送页查看进度和预计到达时间，避免用户来回找。",
    [
      "买家如何一次找到物流和什么时候到？",
      "配送详情如何减少重复打开页面？",
      "快递途中要把什么状态放在一起？",
      "订单一旦发出，怎么展示运输过程？",
      "Can I see the tracking progress and estimated delivery together?",
    ],
    [
      "如何开具商品的电子发票？",
      "配送车需要多宽的停车位？",
      "心率训练的进度条应该什么颜色？",
      "订单撤销后税率怎么算？",
      "Where should I fit a spare key?",
    ],
  ],
  [
    "每周整理研究资料时，先标注观点来自哪篇论文，再写自己的推测。",
    [
      "做一页课题总结时怎么区分证据和自己的猜想？",
      "整理读书笔记要怎样记录论据从哪里来？",
      "如何让研究文档的结论方便核对？",
      "从论文提取主张后怎么补充我们的分析？",
      "How can a research summary distinguish sources from inference?",
    ],
    [
      "论文脚注的字体大小在哪里设置？",
      "研究室的投影仪没声音怎么检查？",
      "Chrome 的书签怎么导出？",
      "每周一提醒我给植物浇水。",
      "How do I insert a table in a document?",
    ],
  ],
  [
    "远程讲解插画时共用一张画布，让听众点正在说的细节以免指错位置。",
    [
      "线上带人看插画时怎么避免说错哪个图块？",
      "两个人远程看设计细节时怎样指到同一个位置？",
      "讲解画稿需要什么协作方式？",
      "怎么让远程听众及时标一下不理解的图形？",
      "How can I point out a specific drawing detail during a remote walkthrough?",
    ],
    [
      "插画上色前要先用什么画布尺寸？",
      "远程桌面如何改变键盘布局？",
      "听众报名超过十个人怎么收款？",
      "PNG 和 WebP 的透明背景区别是什么？",
      "How do I turn up speaker volume?",
    ],
  ],
  [
    "给初次访问的用户展示一个可操作的示例，让他完成一次任务后再解释高级功能。",
    [
      "新手进应用第一步应该怎么引导？",
      "复杂功能太多时怎样安排首访体验？",
      "如何用一件实际任务教新用户入门？",
      "新手教程先解释全部功能还是先演示一个案例？",
      "How should a new user discover their first useful workflow?",
    ],
    [
      "网页访问量的日活数据哪里看？",
      "这个例句在语法上缺什么成分？",
      "怎么开浏览器的高级开发工具？",
      "第一次拜访客户应该坐地铁还是打车？",
      "Which function counts characters in a string?",
    ],
  ],
  [
    "录产品演示时保持实际窗口大小，使用更少的字幕，观众才能看清关键交互。",
    [
      "录制产品功能视频怎么保证交互看得清？",
      "教程视频的字幕和界面比例怎样分配？",
      "让观众看清真实操作该保留什么？",
      "录屏时界面太小应该怎么处理？",
      "How can I make the exact interaction visible in a product walkthrough?",
    ],
    [
      "产品演示要订几点的会议室？",
      "怎么给 MP4 字幕换一种语言？",
      "显示器的 HDR 和 SDR 有什么区别？",
      "怎样把 WAV 视频配乐转成 MP3？",
      "Where can I adjust my microphone input gain?",
    ],
  ],
];

const round = (value) => Math.round(value * 100) / 100;
const percentile = (times, at) =>
  round([...times].sort((a, b) => a - b)[Math.ceil(times.length * at) - 1]);
const metric = (times) => ({ p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95) });

async function main() {
  const fixture = contextFixture();
  const store = new InspirationStore({ paths: fixture.paths });
  const worker = new LocalEmbeddingService({ paths: fixture.paths });
  const recall = new InspirationChatRecall({
    paths: fixture.paths,
    store,
    embedding: () => worker,
    allowed: () => true,
  });
  const prepare = (query, sessionId = "recall-eval") =>
    recall.prepare({
      query,
      sessionId,
      operationId: randomUUID(),
      profile: fixture.profile,
      run: fixture.run,
      events: [],
    });
  const create = (body) => store.create({ operationId: randomUUID(), body });
  try {
    store.open();
    const cold = performance.now();
    await worker.start();
    const embedderStartupMs = round(performance.now() - cold);
    assert.equal((await prepare("桌面组件预览")).entries.length, 0);
    const ids = heldOut.map(([body]) => create(body).id);
    await recall.index();
    const missed = [],
      noisy = [],
      cases = [];
    for (const [index, [, positives, negatives]] of heldOut.entries()) {
      for (const prompt of positives) {
        const result = await prepare(prompt);
        if (!result?.entries.some((entry) => entry.ref.id === ids[index])) missed.push(prompt);
        cases.push({
          prompt,
          expectedId: ids[index],
          evidence: JSON.parse(modelEvidence(result?.entries ?? [])),
        });
      }
      for (const prompt of negatives) {
        const result = await prepare(prompt);
        if (result?.entries.length) noisy.push({ prompt, candidates: result.entries.length });
        cases.push({
          prompt,
          expectedId: null,
          evidence: JSON.parse(modelEvidence(result?.entries ?? [])),
        });
      }
    }
    const casesFile = process.argv.find((arg) => arg.startsWith("--cases-out="))?.slice(12);
    if (casesFile) fs.writeFileSync(casesFile, JSON.stringify(cases, null, 2), { mode: 0o600 });
    console.log(
      JSON.stringify(
        {
          embedderStartupMs,
          heldOutRetrieval: {
            positiveFound: 50 - missed.length,
            quietEmpty: 50 - noisy.length,
            missed,
            noisy,
          },
        },
        null,
        2,
      ),
    );

    // Reuse a real E5 embedding for repeated filler. This keeps the benchmark
    // focused on the production DB scan, encoding the live query, and ranking.
    const filler = "青苔和树皮样本先拍照，整理自然观察档案时按采集日期排序。";
    const [passage] = await worker.request(
      "encode-inspiration",
      { text: filler },
      { timeoutMs: 10_000 },
    );
    const vector = Buffer.from(
      passage.vector.buffer,
      passage.vector.byteOffset,
      passage.vector.byteLength,
    );
    const results = [];
    let count = ids.length;
    const runInput = {
      profile: fixture.profile,
      run: fixture.run,
      transcriptSessionId: fixture.transcriptSessionId,
      freshSession: false,
      contextLifecycleV1: true,
      currentPrompt: "桌面组件的预览应该放哪里？",
    };
    fixture.compiler.compile(runInput);
    for (const target of [1000, 10000]) {
      const rows = Array.from({ length: target - count }, () => create(filler));
      count = target;
      const cache = recall.database();
      transaction(cache, () => {
        const document = cache.prepare("INSERT INTO documents VALUES (?, ?, 'han')");
        const passage = cache.prepare("INSERT INTO passages VALUES (?, ?, ?, ?)");
        for (const note of rows) {
          document.run(note.id, hashText(filler));
          passage.run(note.id, 0, filler.length, vector);
        }
      });
      const warm = [],
        baseline = [];
      for (let i = 0; i < 12; i++) {
        let started = performance.now();
        const base = fixture.compiler.compile(runInput);
        baseline.push(performance.now() - started);
        started = performance.now();
        const found = await prepare(runInput.currentPrompt, `session-${i % 4}`);
        const withMaterial = fixture.compiler.compile({
          ...runInput,
          inspirationRecall: { ...found, isCurrent: (ref) => recall.isCurrent(ref) },
        });
        assert.ok(withMaterial.inspirationRefs.some((ref) => ref.id === ids[0]));
        assert.ok(
          withMaterial.dynamicContextWithoutTranscript.startsWith(
            base.dynamicContextWithoutTranscript,
          ),
        );
        warm.push(performance.now() - started);
      }
      const started = performance.now();
      const parallel = await Promise.all(
        Array.from({ length: 4 }, (_, i) => prepare(runInput.currentPrompt, `parallel-${i}`)),
      );
      assert.ok(
        parallel.every((result) => result.entries.some((entry) => entry.ref.id === ids[0])),
      );
      results.push({
        notes: count,
        baselineCompile: metric(baseline),
        recallWithCompile: metric(warm),
        fourConcurrentMs: round(performance.now() - started),
        indexBytes: ["", "-wal", "-shm"].reduce(
          (total, suffix) =>
            total + (fs.statSync(recall.cachePath + suffix, { throwIfNoEntry: false })?.size ?? 0),
          0,
        ),
        serviceRssBytes: process.memoryUsage().rss,
      });
    }
    console.log(JSON.stringify({ scale: results }, null, 2));
  } finally {
    recall.close();
    await worker.close();
    store.close();
    fixture.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
