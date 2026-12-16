import { execFileSync } from "node:child_process";

// Read the base repository directly, regardless of the caller's local branch or fork.
const query = `query ShoggothPrQueue($endCursor: String) {
  repository(owner: "ArronKong", name: "Shoggoth") {
    pullRequests(states: OPEN, first: 50, after: $endCursor,
                 orderBy: {field: CREATED_AT, direction: ASC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url author { login } createdAt updatedAt
        isDraft isCrossRepository baseRefName baseRefOid headRefName headRefOid
        mergeable mergeStateStatus reviewDecision
        commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
      }
    }
  }
}`;

function readQueue() {
  const output = execFileSync(
    "gh",
    ["api", "--hostname", "github.com", "graphql", "--paginate", "--slurp", "-f", `query=${query}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 },
  );
  const pages = JSON.parse(output).map((page) => {
    if (page.errors?.length || !page.data?.repository?.pullRequests) {
      throw new Error("GitHub 未返回完整的 PR 队列。");
    }
    return page.data.repository.pullRequests;
  });
  const prs = pages.flatMap((page) => page.nodes);
  if (
    !pages.length ||
    pages.at(-1).pageInfo.hasNextPage ||
    pages.some((page) => page.totalCount !== prs.length) ||
    new Set(prs.map((pr) => pr.number)).size !== prs.length
  ) {
    throw new Error("分页期间 PR 清单有变化或未读完，请重新扫描。");
  }
  return prs.map(({ commits, ...pr }) => {
    const tip = commits.nodes[0]?.commit;
    const headChecks = tip?.oid === pr.headRefOid ? tip.statusCheckRollup?.state : null;
    return { ...pr, headChecks: headChecks ?? null };
  });
}

function nextStep(pr) {
  if (pr.isDraft) return "跟踪草稿";
  if (pr.mergeable === "CONFLICTING") return "处理冲突";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "复查修改要求";
  if (["FAILURE", "ERROR"].includes(pr.headChecks)) return "定位失败检查";
  if (pr.headChecks !== "SUCCESS") return "核对检查进度";
  if (
    pr.mergeable === "UNKNOWN" ||
    ["BEHIND", "BLOCKED", "UNKNOWN"].includes(pr.mergeStateStatus)
  ) {
    return "核对合并条件";
  }
  return "审阅改动";
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--json")) {
  console.error("用法: node scripts/pr-queue.mjs [--json]");
  process.exitCode = 2;
} else {
  try {
    const rows = readQueue().map((pr) => ({ ...pr, nextStep: nextStep(pr) }));
    if (args[0] === "--json") {
      console.log(JSON.stringify(rows, null, 2));
    } else {
      console.log(`开放 PR 共 ${rows.length} 条，按创建时间从早到晚排列。`);
      if (rows.length) console.log("PR\t下一步\t合并性\tHead 检查汇总\t标题");
      for (const row of rows) {
        const title = row.title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
        console.log(
          [`#${row.number}`, row.nextStep, row.mergeable, row.headChecks ?? "未知", title].join(
            "\t",
          ),
        );
      }
    }
  } catch (error) {
    console.error(
      error.status ? `gh 查询失败（退出码 ${error.status}），本轮没有生成队列。` : error.message,
    );
    process.exitCode = 1;
  }
}
