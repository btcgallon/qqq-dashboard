// 在 GitHub Actions 上抓 QQQ 看板的外部指标，输出 data/ext.json
// 页面从同源 data/ext.json 读取（公网版没有本机中继，浏览器又过不了 CORS）
// 本地调试：NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 node tools/fetch-ext.mjs
import fs from "node:fs";
import path from "node:path";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const ROOT = path.resolve(import.meta.dirname, "..");

async function get(url, ms = 40000) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctl = new AbortController();
    const tm = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, {
        signal: ctl.signal,
        headers: {
          "user-agent": UA,
          "accept": "text/html,application/json,text/plain,*/*",
          "accept-language": "en-US,en;q=0.9"
        },
        redirect: "follow"
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.text();
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(tm);
    }
  }
  throw lastErr;
}

// 直连被抓/被墙时退回 r.jina.ai 阅读器（每 30 分钟最多一两次，不会撞限速）
const JINA = "https://r.jina.ai/";
async function getAny(url, ms) {
  try {
    return await get(url, ms);
  } catch (e) {
    return await get(JINA + url, 90000);
  }
}

// 把 HTML 压成一行文本：表格里的数字才连得起来
function stripHtml(t) {
  return String(t)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function fredLast(t) {
  const res = [
    /\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*(-?[\d.]+)\s*\|/g,
    /^(\d{4}-\d{2}-\d{2})[ \t]+(-?[\d.]+)[ \t]*$/gm
  ];
  let last = null;
  for (const re of res) {
    let m;
    while ((m = re.exec(t))) {
      if (m[2] === "." || m[2] === "-") continue;
      if (!last || m[1] > last.t) last = { v: +m[2], t: m[1] };
    }
  }
  return last;
}

// FRED 的 CSV 接口比 data/*.txt 快得多
function fredLastCsv(t) {
  const lines = String(t).trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const [d, v] = lines[i].split(",");
    if (/^\d{4}-\d{2}-\d{2}$/.test((d || "").trim()) && v && v.trim() !== "." && isFinite(+v)) {
      return { t: d.trim(), v: +v };
    }
  }
  return null;
}

// 与 index.html 里的 EXT_SOURCES 保持一致
const SOURCES = [
  {
    key: "cape", label: "席勒 CAPE",
    urls: ["https://www.multpl.com/shiller-pe/table/by-month"],
    parse: raw => {
      const t = stripHtml(raw);
      const m = t.match(/([A-Z][a-z]{2} \d{1,2}, \d{4})\s+([\d.]+)/) ||
        t.match(/([A-Z][a-z]{2} \d{1,2}, \d{4})\s*\|\s*([\d.]+)/);
      return m ? +m[2] : null;
    }
  },
  {
    key: "buffett", label: "巴菲特指标",
    urls: ["https://www.currentmarketvaluation.com/models/buffett-indicator.php"],
    parse: raw => {
      const m = raw.match(/current ratio of\s*([\d.]+)%/i);
      return m ? +m[1] : null;
    }
  },
  {
    key: "fg", label: "CNN 恐惧贪婪",
    urls: ["https://production.dataviz.cnn.io/index/fearandgreed/graphdata"],
    parse: raw => {
      const m = raw.match(/"score"\s*:\s*([\d.]+)/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "us10y", label: "美债 10Y",
    urls: ["https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol" +
      "?symbols=US10Y&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json"],
    parse: raw => {
      const m = raw.match(/"last"\s*:\s*"([\d.]+)%"/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "aaii", label: "AAII 多空差",
    urls: ["https://www.aaii.com/sentimentsurvey/sent_results"],
    parse: raw => {
      const t = stripHtml(raw);
      const m = t.match(/([A-Z][a-z]{2} \d{1,2})\s+([\d.]+)%\s*([\d.]+)%\s*([\d.]+)%/);
      return m ? +(+m[2] - +m[4]).toFixed(1) : null;
    }
  },
  {
    key: "pc", label: "CBOE Put/Call",
    urls: ["https://www.cboe.com/us/options/market_statistics/daily/"],
    parse: raw => {
      const t = stripHtml(raw);
      const m = t.match(/TOTAL PUT\/CALL RATIO\s*\|?\s*([\d.]+)/i);
      return m ? +m[1] : null;
    }
  },
  {
    // FRED 对云端 IP 返 403；不要走 jina——匿名请求会把整域封得更久
    key: "hyoas", label: "HY OAS", noJina: true,
    urls: ["https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2&cosd=2025-01-01"],
    parse: raw => {
      const r = fredLastCsv(raw) || fredLast(raw);
      return r ? Math.round(r.v * 100) : null;
    }
  },
  {
    key: "liquidity", label: "流动性 SOFR−IORB", noJina: true,
    urls: ["https://fred.stlouisfed.org/graph/fredgraph.csv?id=SOFR&cosd=2025-01-01",
      "https://fred.stlouisfed.org/graph/fredgraph.csv?id=IORB&cosd=2025-01-01"],
    parse: ts => {
      const a = fredLastCsv(ts[0]) || fredLast(ts[0]);
      const b = fredLastCsv(ts[1]) || fredLast(ts[1]);
      return a && b ? +((a.v - b.v) * 100).toFixed(1) : null;
    }
  }
];

const out = { ts: new Date().toISOString(), vals: {}, errors: {} };
await Promise.allSettled(SOURCES.map(async s => {
  try {
    const texts = [];
    for (const u of s.urls) texts.push(s.noJina ? await get(u) : await getAny(u));
    const v = s.parse(texts.length === 1 ? texts[0] : texts);
    if (v != null && isFinite(v)) out.vals[s.key] = v;
    else out.errors[s.key] = "解析不到值";
  } catch (e) {
    out.errors[s.key] = String(e && e.message || e);
  }
}));

const dir = path.join(ROOT, "data");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "ext.json");
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ file, got: Object.keys(out.vals).length, vals: out.vals, errors: out.errors }, null, 2));
