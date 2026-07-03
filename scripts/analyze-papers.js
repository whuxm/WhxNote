import axios from "axios";
import { createClient } from "@supabase/supabase-js";

/* ============================================================
   环境变量检查
   GitHub Actions Secrets 需配置：
     SUPABASE_URL
     SUPABASE_SERVICE_ROLE_KEY
     DEEPSEEK_API_KEY
   ============================================================ */
const required = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DEEPSEEK_API_KEY"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error(`❌ 缺少环境变量: ${missing.join(", ")}`);
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const DEEPSEEK_MODEL = "deepseek-chat";
const DELAY_MS = 1500; // 每次 API 调用间隔，防止触发限流

/* ============================================================
   工具函数
   ============================================================ */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ============================================================
   获取未分析的 raw_items（用 raw_id 精确匹配，避免全表扫描）
   ============================================================ */
async function getUnprocessedItems() {
  // 1. 取最新的 N 条 raw_items
  const { data: rawItems, error: rawErr } = await supabase
    .from("raw_items")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(20); // 每次最多处理 20 条，控制成本

  if (rawErr) {
    console.error(`❌ 查询 raw_items 失败: ${rawErr.message}`);
    process.exit(1);
  }

  if (rawItems.length === 0) return [];

  // 2. 只查这 N 条对应的 processed_items（避免全表扫描）
  const rawIds = rawItems.map((r) => r.id);
  const { data: processed, error: lookupErr } = await supabase
    .from("processed_items")
    .select("raw_id")
    .in("raw_id", rawIds);

  if (lookupErr) {
    console.error(`❌ 查询 processed_items 失败: ${lookupErr.message}`);
    process.exit(1);
  }

  // 3. 过滤掉已处理的
  const processedIds = new Set(processed.map((p) => p.raw_id));
  const unprocessed = rawItems.filter((item) => !processedIds.has(item.id));

  console.log(`📋 共 ${rawItems.length} 条 raw_items，其中 ${unprocessed.length} 条待分析`);
  return unprocessed;
}

/* ============================================================
   调用 DeepSeek 分析单篇论文
   ============================================================ */
async function analyzePaper(paper) {
  const prompt = `你是一位科研论文评审专家。请分析以下论文，用 JSON 格式输出（不要输出任何其他内容）：

**论文标题**：${paper.title}
**摘要**：${paper.abstract || "无"}

请返回如下 JSON：
{
  "summary": "用中文写一段 100-150 字的论文核心内容总结",
  "innovation": "论文的创新点（中文，50-100 字）",
  "relevance_score": 1-10 的整数，评估与你研究方向的关联度（研究方向：水射流清洗、换热器清洗、结构优化），
  "application_hint": "该论文成果在实际工程中的应用前景（中文，50-100 字）",
  "importance_score": 1-10 的整数，评估论文本身的学术价值与创新水平，
  "tags": ["标签1", "标签2", "标签3"] 3-5 个中文标签
}`;

  try {
    const res = await axios.post(
      DEEPSEEK_URL,
      {
        model: DEEPSEEK_MODEL,
        messages: [
          { role: "system", content: "你是一位严谨的科研论文评审专家。请始终以 JSON 格式回复，不要输出 markdown 代码块。" },
          { role: "user", content: prompt },
        ],
        temperature: 0.3,
        max_tokens: 2048,
        response_format: { type: "json_object" },
      },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
        },
        timeout: 60_000,
      },
    );

    const content = res.data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("DeepSeek 返回为空");
    }

    const analysis = JSON.parse(content);
    return analysis;
  } catch (err) {
    if (err.response) {
      console.error(`  ❌ DeepSeek API 错误 [${err.response.status}]: ${JSON.stringify(err.response.data)}`);
    } else {
      console.error(`  ❌ 请求失败: ${err.message}`);
    }
    return null;
  }
}

/* ============================================================
   写入 processed_items
   ============================================================ */
async function insertProcessed(rawId, analysis) {
  const { error } = await supabase.from("processed_items").insert({
    raw_id: rawId,
    summary: analysis.summary,
    innovation: analysis.innovation,
    relevance_score: analysis.relevance_score,
    application_hint: analysis.application_hint,
    importance_score: analysis.importance_score,
    tags: analysis.tags,
  });

  if (error) {
    console.error(`  ❌ 写入 processed_items 失败 [raw_id=${rawId}]: ${error.message}`);
    return false;
  }
  return true;
}

/* ============================================================
   主流程
   ============================================================ */
async function main() {
  console.log("🧠 论文 AI 分析开始\n");

  const unprocessed = await getUnprocessedItems();

  if (unprocessed.length === 0) {
    console.log("✅ 没有待分析的论文，结束。");
    return;
  }

  let success = 0;
  let failed = 0;

  for (let i = 0; i < unprocessed.length; i++) {
    const paper = unprocessed[i];
    console.log(`\n[${i + 1}/${unprocessed.length}] 📄 ${paper.title?.slice(0, 60)}...`);

    const analysis = await analyzePaper(paper);
    if (!analysis) {
      failed++;
      continue;
    }

    const ok = await insertProcessed(paper.id, analysis);
    if (ok) {
      console.log(`  ✅ 分析完成 · 关联度 ${analysis.relevance_score}/10 · 重要度 ${analysis.importance_score}/10`);
      success++;
    } else {
      failed++;
    }

    // 限流：非最后一条时等待
    if (i < unprocessed.length - 1) {
      await sleep(DELAY_MS);
    }
  }

  console.log(`\n📊 完成: 成功 ${success} · 失败 ${failed}`);
}

main().catch((err) => {
  console.error("💥 脚本异常退出:", err);
  process.exit(1);
});
