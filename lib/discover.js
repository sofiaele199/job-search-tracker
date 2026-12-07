// Finds remote job listings that fit the search brief below from public job APIs and the
// career boards of watched companies, then scores them.
import { createHash } from "node:crypto";

const UA = "JobSearchTracker/1.0 (personal job tracker)";
// Optional place to look for in listings, for example "Texas" (TARGET_LOCATION in Vercel).
export const LOCATION = (process.env.TARGET_LOCATION || "").trim().slice(0, 60);
const LOC_RE = LOCATION ? new RegExp(`\\b${LOCATION.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
const DAY = 86400000;

// ---------- the brief, as rules ----------
const STRONG = [/\be-?commerce\b/, /\bdigital commerce\b/, /\bd2c\b/, /\bdtc\b/, /\bdirect[- ]to[- ]consumer\b/, /\bshopify\b/, /\bmerchandis/, /\bonline store\b/, /\bsite operations\b/, /\bwebstore\b/];
const MEDIUM = [/\bcrm\b/, /\blifecycle\b/, /\bretention\b/, /\bemail marketing\b/, /\bemail (?:and|&|\+) sms\b/, /\bmarketing operations\b/, /\bdigital marketing\b/, /\bgrowth marketing\b/, /\bdigital project manager\b/, /\bweb(?:site)? (?:manager|operations|producer|project)\b/, /\bproduct owner\b/, /\bconversion\b/, /\bcro\b/, /\bbrand manager\b/];
const EXCLUDE_TITLE = [/\bengineer/, /\bdeveloper\b/, /\bintern\b/, /\binternship\b/, /\bjunior\b/, /\bjr\.?\b/, /\bdata scientist\b/, /\bsales (?:rep|representative|development)\b/, /\baccount executive\b/, /\bsdr\b/, /\bbdr\b/, /\brecruit/, /\bcustomer (?:support|service)\b/, /\bwarehouse\b/, /\bdriver\b/, /\bnurse\b/, /\bteacher\b/, /\barchitect\b/, /\bdevops\b/, /\bqa engineer\b/, /\bcopywriter\b/, /\bgraphic designer\b/, /\bvideo editor\b/, /atenci[oó]n al cliente/, /\bcustomer (?:care|experience) (?:specialist|associate|agent|representative)\b/, /\bcall cent(?:er|re)\b/, /\bagente\b/, /\bdata entry\b/, /\bvirtual assistant\b/];
const SENIOR = /\b(manager|senior|sr\.?|lead|head|director|principal|owner|specialist|strategist)\b/;
const INDUSTRY = /\b(fashion|luxury|beauty|apparel|skincare|skin care|cosmetic|jewel|lifestyle|wellness|footwear|accessor|clothing|retail|consumer|home goods|fragrance|boutique|designer brands?)\b/;
const TOOLS = [["Shopify", /\bshopify\b/], ["Klaviyo", /\bklaviyo\b/], ["GA4", /\bga4\b|google analytics/], ["merchandising", /\bmerchandis/], ["SEO", /\bseo\b/]];

const OTHER_REGION = /\b(europe|emea|uk|united kingdom|germany|france|spain|netherlands|poland|portugal|ireland|india|apac|asia|australia|new zealand|philippines|south africa|africa|canada only|brazil|argentina|mexico|colombia|israel)\b/;
const AMERICAS = /\b(usa|u\.s\.|us|united states|north america|americas|anywhere|worldwide|global)\b/;

export function textOf(html) {
  return String(html || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, "&")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function locationStatus(locationText, description, restrictions) {
  const loc = (locationText || "").toLowerCase();
  const desc = (description || "").toLowerCase();
  const list = (restrictions || []).map((c) => String(c).toLowerCase());
  if (LOC_RE && (LOC_RE.test(loc) || list.some((c) => LOC_RE.test(c)) || LOC_RE.test(desc))) return "local";
  if (list.length) {
    if (list.some((c) => /united states|^us$|^usa$/.test(c))) return "us";
    return "other";
  }
  if (!loc) return "unclear";
  if (/\b(worldwide|anywhere|global)\b/.test(loc)) return "world";
  if (/\b(latam|latin america)\b/.test(loc)) return "latam";
  if (/\b(usa|u\.s\.|us|united states)\b/.test(loc)) return "us";
  if (/\b(north america|americas)\b/.test(loc)) return "us";
  if (/\bremote\b/.test(loc) && !OTHER_REGION.test(loc)) return "remote";
  if (/\b(latam|latin america)\b/.test(loc)) return "latam";
  if (OTHER_REGION.test(loc)) return "other";
  return "unclear";
}

export function scoreJob(job) {
  const title = job.title.toLowerCase();
  const desc = (job.description || "").toLowerCase();
  const all = `${title} ${job.company.toLowerCase()} ${desc.slice(0, 6000)}`;
  if (EXCLUDE_TITLE.some((r) => r.test(title))) return null;
  let score = 0;
  const reasons = [];
  const strong = STRONG.some((r) => r.test(title));
  if (!strong && /\bproduct manag/.test(title)) return null;
  if (strong) { score += 40; reasons.push("E-commerce role"); }
  else if (MEDIUM.some((r) => r.test(title))) { score += 25; reasons.push("Close role family"); }
  else return null;
  if (SENIOR.test(title)) score += 10;
  const ind = all.match(INDUSTRY);
  if (ind) { score += 15; reasons.push(`${ind[1][0].toUpperCase()}${ind[1].slice(1)} brand`); }
  const tools = TOOLS.filter(([, r]) => r.test(all)).map(([n]) => n);
  if (tools.length) { score += Math.min(15, tools.length * 5); reasons.push(`Mentions ${tools.slice(0, 3).join(", ")}`); }

  const where = locationStatus(job.location, desc, job.restrictions);
  if (where === "other") return null;
  if (where === "local") { score += 15; reasons.push(`Mentions ${LOCATION}`); }

  const top = job.salaryMax || job.salaryMin || 0;
  if (top >= 90000) { score += 15; reasons.push("Pay reaches your range"); }
  else if (top && top < 75000) score -= 15;

  const years = [...desc.matchAll(/(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?years?/g)].map((m) => Number(m[1])).filter((n) => n >= 2 && n <= 20);
  const askYears = years.length ? Math.max(...years) : 0;
  if (askYears >= 8) score -= 15;

  const type = (job.type || "").toLowerCase();
  const contract = /contract|freelance|part[- ]time|temporary/.test(type);
  if (contract) score -= 10;

  const ageDays = job.posted ? (Date.now() - job.posted) / DAY : 0;
  if (ageDays > 45) return null;
  if (ageDays <= 7) score += 5;

  if (score < 40) return null;
  return { score: Math.max(0, Math.min(100, score)), reasons, where, askYears, contract };
}

// ---------- sources ----------
async function getJSON(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
  return r.json();
}
const num = (v) => (typeof v === "number" ? v : Number(String(v || "").replace(/[^\d.]/g, "")) || 0);
const annual = (v, period) => {
  const n = num(v);
  if (!n) return 0;
  const p = String(period || "").toLowerCase();
  if (/hour/.test(p)) return Math.round(n * 2080);
  if (/month/.test(p)) return n * 12;
  return n;
};

const SOURCES = {
  async remotive() {
    const out = [];
    for (const cat of ["marketing", "product", "project-management"]) {
      const d = await getJSON(`https://remotive.com/api/remote-jobs?category=${cat}&limit=150`);
      for (const j of d.jobs || []) {
        const sal = String(j.salary || "");
        const nums = [...sal.matchAll(/\$?\s?(\d{2,3})(?:[,.](\d{3}))?\s?(k)?/gi)].map((m) => (m[3] ? num(m[1]) * 1000 : num(m[1] + (m[2] || ""))) ).filter((n) => n >= 20000);
        out.push({
          source: "Remotive", sourceUrl: j.url, sid: j.id, title: j.title, company: j.company_name, url: j.url,
          location: j.candidate_required_location, type: j.job_type, posted: Date.parse(j.publication_date) || 0,
          description: textOf(j.description), salaryMin: nums[0] || 0, salaryMax: nums[1] || nums[0] || 0, currency: "USD", salaryText: sal,
        });
      }
    }
    return out;
  },
  async himalayas() {
    const out = [];
    for (const q of ["ecommerce", "e-commerce manager", "digital commerce", "shopify", "lifecycle marketing", "crm manager", "merchandising"]) {
      const d = await getJSON(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(q)}&sort=recent`);
      for (const j of d.jobs || []) {
        const per = j.salaryPeriod;
        out.push({
          source: "Himalayas", sourceUrl: `https://himalayas.app/companies/${j.companySlug}/jobs`, sid: j.guid || j.applicationLink, title: j.title,
          company: j.companyName, url: j.applicationLink, location: (j.locationRestrictions || []).join(", ") || "Worldwide",
          restrictions: j.locationRestrictions || [], type: j.employmentType, posted: (j.pubDate || 0) * 1000,
          description: textOf(j.description || j.excerpt), salaryMin: annual(j.minSalary, per), salaryMax: annual(j.maxSalary, per), currency: j.currency || "USD",
        });
      }
    }
    return out;
  },
  async jobicy() {
    const tags = "ecommerce,e-commerce,shopify,crm,merchandising,lifecycle,retention";
    let d;
    try { d = await getJSON(`https://jobicy.com/api/jobs?count=100&tag=${tags}`); }
    catch { d = await getJSON(`https://jobicy.com/api/v2/remote-jobs?count=50&tag=ecommerce`); }
    return (d.jobs || []).map((j) => ({
      source: "Jobicy", sourceUrl: j.url, sid: j.id, title: textOf(j.jobTitle), company: j.companyName, url: j.url,
      location: j.jobGeo, type: [].concat(j.jobType || []).join(", "), posted: Date.parse(j.pubDate) || 0,
      description: textOf(j.jobDescription || j.jobExcerpt),
      salaryMin: annual(j.salaryMin ?? j.annualSalaryMin, j.salaryPeriod), salaryMax: annual(j.salaryMax ?? j.annualSalaryMax, j.salaryPeriod), currency: j.salaryCurrency || "USD",
    }));
  },
};

async function companyBoard(w) {
  const slug = encodeURIComponent(w.slug);
  const name = w.name || w.slug;
  if (w.ats === "greenhouse") {
    const d = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
    return (d.jobs || []).map((j) => ({
      source: name, sourceUrl: j.absolute_url, sid: j.id, title: j.title, company: name, url: j.absolute_url,
      location: j.location?.name || "", posted: Date.parse(j.updated_at) || 0, description: textOf(j.content), board: true,
    }));
  }
  if (w.ats === "lever") {
    const d = await getJSON(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    return (d || []).map((j) => ({
      source: name, sourceUrl: j.hostedUrl, sid: j.id, title: j.text, company: name, url: j.hostedUrl,
      location: [j.categories?.location, j.workplaceType].filter(Boolean).join(", "), type: j.categories?.commitment,
      posted: j.createdAt || 0, description: textOf(j.descriptionPlain || j.description),
      salaryMin: annual(j.salaryRange?.min, j.salaryRange?.interval), salaryMax: annual(j.salaryRange?.max, j.salaryRange?.interval),
      currency: j.salaryRange?.currency || "USD", board: true,
    }));
  }
  if (w.ats === "ashby") {
    const d = await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
    return (d.jobs || []).map((j) => {
      const comp = (j.compensation?.summaryComponents || []).find((c) => c.compensationType === "Salary");
      return {
        source: name, sourceUrl: j.jobUrl, sid: j.id, title: j.title, company: name, url: j.jobUrl,
        location: [j.location, j.isRemote ? "Remote" : ""].filter(Boolean).join(", "), type: j.employmentType,
        posted: Date.parse(j.publishedAt) || 0, description: textOf(j.descriptionPlain || j.descriptionHtml),
        salaryMin: annual(comp?.minValue, comp?.interval), salaryMax: annual(comp?.maxValue, comp?.interval), currency: comp?.currencyCode || "USD", board: true,
      };
    });
  }
  return [];
}

const isRemote = (j) => j.board ? /remote|anywhere|distributed/i.test(`${j.location} ${j.title}`) : true;

// Runs every source, scores and de-duplicates. Returns {leads, report}.
export async function findJobs(watchlist) {
  const tasks = [
    ...Object.entries(SOURCES).map(([name, fn]) => [name, fn]),
    ...watchlist.map((w) => [`${w.name || w.slug} (${w.ats})`, () => companyBoard(w)]),
  ];
  const settled = await Promise.allSettled(tasks.map(([, fn]) => fn()));
  const report = {};
  const seen = new Map();
  settled.forEach((res, i) => {
    const name = tasks[i][0];
    if (res.status === "rejected") { report[name] = { error: String(res.reason?.message || res.reason).slice(0, 160) }; return; }
    let kept = 0;
    for (const j of res.value) {
      if (!j.title || !j.company || !j.url || !/^https:\/\//.test(j.url) || !isRemote(j)) continue;
      const s = scoreJob(j);
      if (!s) continue;
      const key = `${j.company}|${j.title}`.toLowerCase().replace(/[^a-z0-9|]/g, "");
      const id = createHash("sha1").update(key).digest("hex").slice(0, 20);
      const lead = {
        id, feed: name, title: j.title.slice(0, 160), company: String(j.company).slice(0, 100), url: j.url, source: j.source,
        sourceUrl: /^https:\/\//.test(j.sourceUrl || "") ? j.sourceUrl : j.url, location: String(j.location || "").slice(0, 120),
        type: String(j.type || "").slice(0, 60), posted: j.posted || 0, salaryMin: j.salaryMin || 0, salaryMax: j.salaryMax || 0,
        currency: j.currency || "USD", salaryText: j.salaryText || "", excerpt: (j.description || "").slice(0, 600), ...s,
      };
      const prev = seen.get(id);
      if (!prev || lead.score > prev.score || (j.board && !prev.board)) seen.set(id, lead);
      kept++;
    }
    report[name] = { found: res.value.length, matched: kept };
  });
  return { leads: [...seen.values()], report };
}

export const DEFAULT_WATCHLIST = [
  { ats: "greenhouse", slug: "glossier", name: "Glossier" },
];
