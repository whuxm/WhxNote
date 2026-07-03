import axios from "axios";
import xml2js from "xml2js";
import { createClient } from "@supabase/supabase-js";

/* ============================================================
   环境变量检查
   GitHub Actions Secrets 需配置：
     SUPABASE_URL
     SUPABASE_SERVICE_ROLE_KEY  (服务端写入用，不是 ANON_KEY)
   ============================================================ */
const required = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error(`❌ 缺少环境变量: ${missing.join(", ")}`);
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

const ARXIV_DELAY_MS = 1500; // arXiv API 限流：每次请求间隔

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ============================================================
   检索关键词
   ============================================================ */
const keywords = [
  "water jet cleaning",
  "heat exchanger cleaning",
  "structural optimization",
];

/* ============================================================
   单条插入（upsert —— 按 arxiv_id 去重，避免重复写入）
   ============================================================ */
async function upsertPaper(paper) {
  const { data: existing, error: lookupErr } = await supabase
    .from("raw_items")
    .select("id")
    .eq("arxiv_id", paper.arxiv_id)
    .maybeSingle();

  if (lookupErr) {
    console.warn(`  ⚠️  查找失败 [${paper.arxiv_id}]: ${lookupErr.message}`);
    return { status: "error", arxiv_id: paper.arxiv_id };
  }

  if (existing) {
    return { status: "skipped", arxiv_id: paper.arxiv_id };
  }

  const { error: insertErr } = await supabase.from("raw_items").insert(paper);
  if (insertErr) {
    console.warn(`  ⚠️  插入失败 [${paper.arxiv_id}]: ${insertErr.message}`);
    return { status: "error", arxiv_id: paper.arxiv_id };
  }

  return { status: "inserted", arxiv_id: paper.arxiv_id };
}

/* ============================================================
   按关键词检索 arXiv
   ============================================================ */
async function fetchArxiv(keyword) {
  console.log(`\n📡 检索 arXiv: "${keyword}"`);

  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(keyword)}&start=0&max_results=3`;

  let data;
  try {
    const res = await axios.get(url, { timeout: 30_000 });
    data = res.data;
  } catch (err) {
    console.error(`  ❌ HTTP 请求失败: ${err.message}`);
    return [];
  }

  let parsed;
  try {
    parsed = await xml2js.parseStringPromise(data);
  } catch (err) {
    console.error(`  ❌ XML 解析失败: ${err.message}`);
    return [];
  }

  const entries = parsed.feed.entry || [];
  console.log(`  找到 ${entries.length} 条结果`);

  const papers = [];
  for (const item of entries) {
    // arXiv ID 从 URL 中提取（形如 http://arxiv.org/abs/2301.00001v1）
    const rawId = item.id?.[0] || "";
    const arxivMatch = rawId.match(/(\d{4}\.\d{4,5})/);
    const arxivId = arxivMatch ? arxivMatch[1] : rawId;

    papers.push({
      title: (item.title?.[0] || "").replace(/\s+/g, " ").trim(),
      url: item.id?.[0],
      arxiv_id: arxivId,
      source: "arXiv",
      abstract: (item.summary?.[0] || "").replace(/\s+/g, " ").trim(),
      keyword: keyword,
      published_at: item.published?.[0],
    });
  }

  return papers;
}

/* ============================================================
   主流程
   ============================================================ */
async function main() {
  console.log("🚀 arXiv 论文抓取开始\n");

  const stats = { inserted: 0, skipped: 0, error: 0 };

  for (let i = 0; i < keywords.length; i++) {
    const keyword = keywords[i];
    const papers = await fetchArxiv(keyword);

    for (const paper of papers) {
      const result = await upsertPaper(paper);
      const symbol =
        result.status === "inserted"
          ? "✅"
          : result.status === "skipped"
            ? "⏭️ "
            : "❌";
      console.log(`  ${symbol} [${result.status}] ${paper.title?.slice(0, 70)}...`);
      stats[result.status] = (stats[result.status] || 0) + 1;
    }

    // 限流：非最后一个关键词时等待
    if (i < keywords.length - 1) {
      await sleep(ARXIV_DELAY_MS);
    }
  }

  console.log(
    `\n📊 完成: 新增 ${stats.inserted} · 跳过 ${stats.skipped} · 失败 ${stats.error}`,
  );
}

main().catch((err) => {
  console.error("💥 脚本异常退出:", err);
  process.exit(1);
});
