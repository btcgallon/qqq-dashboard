// 在 GitHub Actions 上抓 QQQ 看板的外部指标，输出 data/ext.json
// 页面从同源 data/ext.json 读取（公网版没有本机中继，浏览器又过不了 CORS）
// 本地跑：node tools/fetch-ext.mjs
import fs from "node:fs";
import path from "node:path";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const ROOT = path.resolve(import.meta.dirname, "..");

async function get(url, ms = 25000) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: { "user-agent": UA, "accept": "text/html,application/json,text/plain,*/*" },
      redirect: "follow"
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally {
    clearTimeout(tm);
  }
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

// 与 index.html 里的 EXT_SOURCES 保持一致
const SOURCES = [
  {
    key: "cape", label: "席勒 CAPE",
    urls: ["https://www.multpl.com/shiller-pe/table/by-month"],
    parse: t => {
      const m = t.match(/\|\s*[A-Z][a-z]{2} \d{1,2}, \d{4}\s*\|\s*([\d.]+)\s*\|/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "buffett", label: "巴菲特指标",
    urls: ["https://www.currentmarketvaluation.com/models/buffett-indicator.php"],
    parse: t => {
      const m = t.match(/current ratio of\s*([\d.]+)%/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "fg", label: "CNN 恐惧贪婪",
    urls: ["https://production.dataviz.cnn.io/index/fearandgreed/graphdata"],
    parse: t => {
      const m = t.match(/"score"\s*:\s*([\d.]+)/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "us10y", label: "美债 10Y",
    urls: ["https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol" +
      "?symbols=US10Y&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json"],
    parse: t => {
      const m = t.match(/"last"\s*:\s*"([\d.]+)%"/);
      return m ? +m[1] : null;
    }
  },
  {
    key: "aaii", label: "AAII 多空差",
    urls: ["https://www.aaii.com/sentimentsurvey/sent_results"],
    parse: t => {
      const m = t.match(/[A-Z][a-z]{2} \d{1,2}\s+([\d.]+)%([\d.]+)%([\d.]+)%/);
      return m ? +(+m[1] - +m[3]).toFixed(1) : null;
    }
  },
  {
    key: "pc", label: "CBOE Put/Call",
    urls: ["https://www.cboe.com/us/options/market_statistics/daily/"],
    parse: t => {
      const m = t.match(/TOTAL PUT\/CALL RATIO\s*\|\s*([\d.]+)/i);
      return m ? +m[1] : null;
    }
  },
  {
    key: "hyoas", label: "HY OAS",
    urls: ["https://fred.stlouisfed.org/data/BAMLH0A0HYM2.txt"],
    parse: t => {
      const r = fredLast(t);
      return r ? Math.round(r.v * 100) : null;
    }
  },
  {
    key: "liquidity", label: "流动性 SOFR−IORB",
    urls: ["https://fred.stlouisfed.org/data/SOFR.txt",
      "https://fred.stlouisfed.org/data/IORB.txt"],
    parse: ts => {
      const a = fredLast(ts[0]), b = fredLast(ts[1]);
      return a && b ? +((a.v - b.v) * 100).toFixed(1) : null;
    }
  }
];

const out = { ts: new Date().toISOString(), vals: {}, errors: {} };
const tasks = SOURCES.map(async s => {
  try {
    const texts = [];
    for (const u of s.urls) texts.push(await get(u));
    const v = s.parse(texts.length === 1 ? texts[0] : texts);
    if (v != null && isFinite(v)) out.vals[s.key] = v;
    else out.errors[s.key] = "解析不到值";
  } catch (e) {
    out.errors[s.key] = String(e && e.message || e);
  }
});
await Promise.allSettled(tasks);

const dir = path.join(ROOT, "data");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "ext.json");
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ file, got: Object.keys(out.vals).length, vals: out.vals, errors: out.errors }, null, 2));
