import axios from "axios";
import { createClient } from "@supabase/supabase-js";

/* ============================================================
   环境变量检查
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

/* ============================================================
   获取最近 N 条已分析的论文（join raw_items 拿标题摘要）
   ============================================================ */
async function getRecentProcessed(limit = 10) {
  const { data, error } = await supabase
    .from("processed_items")
    .select(`
      id,
      summary,
      innovation,
      relevance_score,
      application_hint,
      importance_score,
      tags,
      raw_id,
      raw:raw_items (
        title,
        keyword,
        abstract
      )
    `)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    console.error(`❌ 查询 processed_items 失败: ${error.message}`);
    process.exit(1);
  }

  // 把嵌套结果展平
  const items = data.map((p) => ({
    title: p.raw?.title || "无标题",
    keyword: p.raw?.keyword || "",
    abstract: (p.raw?.abstract || "").slice(0, 300),
    summary: p.summary,
    innovation: p.innovation,
    relevance_score: p.relevance_score,
    application_hint: p.application_hint,
    importance_score: p.importance_score,
    tags: p.tags,
  }));

  console.log(`📋 获取到 ${items.length} 条已分析论文:`);
  items.forEach((p, i) => {
    console.log(`  ${i + 1}. [${p.keyword}] ${p.title.slice(0, 55)}... | 关联${p.relevance_score}/10 重要${p.importance_score}/10`);
  });
  return items;
}

/* ============================================================
   调用 DeepSeek 生成日报
   ============================================================ */
async function generateDailyReport(items) {
  const paperList = items
    .map((p, i) =>
      `${i + 1}. **${p.title}**
   关键词：${p.keyword} | 关联度：${p.relevance_score}/10 | 重要度：${p.importance_score}/10
   摘要：${p.summary}
   创新点：${p.innovation}
   应用前景：${p.application_hint}
   标签：${(p.tags || []).join("、")}`,
    )
    .join("\n\n");

  const today = new Date().toISOString().slice(0, 10);

  const prompt = `你是一位科研日报编辑。今天日期是 ${today}，以下是最近收录并分析的论文：

${paperList}

请根据以上论文，生成今日科研早报，用 JSON 格式输出（不要输出其他内容）：

{
  "morning_brief": "今日研究简报，总结上述论文的核心趋势和亮点，200-300 字，使用中文，可适当用 markdown 排版（加粗、列表）",
  "noon_knowledge": "从上述论文中提取一个有趣的知识点或方法，深入浅出地讲解，150-200 字，可作为知识卡片分享",
  "quote": "一句真实存在的、有明确出处的科研、创新或工程相关名言（务必来自真实人物，如爱因斯坦、费曼、图灵、乔布斯等），不要编造",
  "quote_author": "该名言的作者/出处（如"阿尔伯特·爱因斯坦"或"Steve Jobs, WWDC 2005"），确保真实可查证"
}`;

  try {
    const res = await axios.post(
      DEEPSEEK_URL,
      {
        model: DEEPSEEK_MODEL,
        messages: [
          { role: "system", content: "你是一位经验丰富的科研日报编辑，擅长提炼论文精华，生成高质量的每日科研简报。请始终以 JSON 格式回复，不要输出 markdown 代码块。" },
          { role: "user", content: prompt },
        ],
        temperature: 0.5,
        max_tokens: 4096,
        response_format: { type: "json_object" },
      },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
        },
        timeout: 120_000,
      },
    );

    const content = res.data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("DeepSeek 返回为空");
    }

    const usage = res.data.usage;
    console.log(`  📊 Token 用量: 输入 ${usage?.prompt_tokens || "?"} · 输出 ${usage?.completion_tokens || "?"}`);

    return JSON.parse(content);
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
   写入 daily_reports（upsert by date）
   ============================================================ */
async function upsertDailyReport(report) {
  const today = new Date().toISOString().slice(0, 10);

  const { error } = await supabase.from("daily_reports").upsert(
    {
      date: today,
      morning_brief: report.morning_brief,
      noon_knowledge: report.noon_knowledge,
      quote: report.quote,
      quote_author: report.quote_author || "",
    },
    { onConflict: "date" },
  );

  if (error) {
    console.error(`❌ 写入 daily_reports 失败: ${error.message}`);
    return false;
  }
  return true;
}

/* ============================================================
   主流程
   ============================================================ */
async function main() {
  console.log("📰 日报生成开始\n");

  // 1. 获取最近论文
  const items = await getRecentProcessed(10);
  if (items.length === 0) {
    console.log("⚠️  没有已分析的论文，跳过日报生成");
    return;
  }

  // 2. 调用 AI 生成日报
  console.log("\n🤖 调用 DeepSeek 生成日报...");
  const report = await generateDailyReport(items);
  if (!report) {
    console.error("❌ 日报生成失败");
    process.exit(1);
  }

  console.log(`\n${"─".repeat(50)}`);
  console.log("📝 日报预览:");
  console.log(`  ☀️  早报 (${report.morning_brief?.length || 0}字):`);
  console.log(`     ${report.morning_brief?.slice(0, 120)}...`);
  console.log(`  📚 知识点 (${report.noon_knowledge?.length || 0}字): ${report.noon_knowledge?.slice(0, 80)}...`);
  console.log(`  💬 每日一句: ${report.quote} — ${report.quote_author || "佚名"}`);
  console.log(`${"─".repeat(50)}`);

  // 3. 写入数据库
  const ok = await upsertDailyReport(report);
  if (ok) {
    const today = new Date().toISOString().slice(0, 10);
    console.log(`\n✅ 日报已写入 daily_reports (date: ${today}, 基于 ${items.length} 篇论文)`);
  }
}

main().catch((err) => {
  console.error("💥 脚本异常退出:", err);
  process.exit(1);
});
