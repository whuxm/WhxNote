const axios = require("axios");
const xml2js = require("xml2js");
const { createClient } = require("@supabase/supabase-js");

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

const keywords = [
  "water jet cleaning",
  "heat exchanger cleaning",
  "structural optimization"
];

async function fetchArxiv(keyword) {
  const url = `http://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
    keyword
  )}&start=0&max_results=3`;

  const res = await axios.get(url);
  const parsed = await xml2js.parseStringPromise(res.data);

  const entries = parsed.feed.entry || [];

  for (const item of entries) {
    await supabase.from("raw_items").insert({
      title: item.title[0],
      url: item.id[0],
      source: "arXiv",
      abstract: item.summary[0],
      keyword: keyword,
      published_at: item.published[0]
    });
  }
}

(async () => {
  for (const keyword of keywords) {
    await fetchArxiv(keyword);
  }
})();