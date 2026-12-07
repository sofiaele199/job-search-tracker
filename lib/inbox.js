// Reads Gmail for "thanks for applying" style emails, so applications sent outside the
// tracker (on LinkedIn, Indeed or an employer's own site) can be added with one click.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

const MAX_MESSAGES = 150;

export function gmailConfig() {
  const env = process.env;
  return {
    user: (env.GMAIL_ADDRESS || env.ALLOWED_EMAIL || "").trim(),
    pass: (env.GMAIL_APP_PASSWORD || "").replace(/["'\s]+/g, ""),
  };
}

// Senders that are job sites or applicant systems, never the employer itself.
const PLATFORM = /linkedin|indeed|glassdoor|ziprecruiter|greenhouse|lever\.co|hire\.lever|ashbyhq|workday|myworkday|smartrecruiters|icims|jobvite|workable|bamboohr|breezy|recruitee|teamtailor|jazzhr|applytojob|successfactors|taleo|oracle|adp|paylocity|dayforce|ultipro|ukg|rippling|gusto|wellfound|angel\.co|otta|welcometothejungle|builtin|dice|monster|careerbuilder|simplyhired|handshake|hiringthing|recruiterbox|pinpoint|personio|gem\.com|notifications?|no-?reply|mailer|gmail|outlook|yahoo|icloud|hotmail/i;

const CONFIRM = new RegExp([
  "thanks? (?:you )?for (?:applying|your (?:job )?application|submitting your application|your interest)",
  "application (?:was |has been )?(?:received|submitted|sent|complete)",
  "(?:we(?:'ve| have) |we )?received your (?:job )?application",
  "your application (?:to|for|with|at|was sent|has been)",
  "successfully (?:applied|submitted)",
  "indeed application:",
  "you applied (?:to|for)",
  "application confirmation",
].join("|"), "i");

// Subjects that mention applications but are not a confirmation of one you sent.
const NOT_CONFIRM = /job alert|jobs? (?:for you|you may|recommended|matching)|new jobs|recommended|newsletter|unfortunately|not (?:be )?(?:moving|proceed)|regret|other candidates|update on your application|status of your application|interview|schedul|assessment|complete your application|finish (?:your|applying)|incomplete|continue your application|verify|password|security|offer letter|viewed your application|saw your application/i;

const tidy = (s) => String(s || "")
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d"]/g, "")
  .replace(/\s+/g, " ")
  .replace(/^(?:the|our|a|an)\s+/i, "")
  .replace(/\s*(?:position|role|job|opening|posting|team)\s*$/i, "")
  .replace(/^[\s\-–—|:,.!]+|[\s\-–—|:,.!]+$/g, "")
  .trim();

const okName = (s, max) => s && s.length >= 2 && s.length <= max && !/https?:|www\.|@|\bapplication\b|\bapplying\b/i.test(s);

function fromSender(name, address) {
  const domain = String(address || "").split("@")[1] || "";
  const n = String(name || "")
    .replace(/\s+via\s+.*$/i, "")
    .replace(/\s+@\s+.*$/i, "")
    .replace(/\b(?:careers?|recruiting|recruitment|talent(?: acquisition)?|hiring(?: team)?|jobs|hr|people(?: team| ops)?|team|notifications?|no-?reply|do not reply|workday)\b/gi, "")
    .replace(/[|\-–—:,]+/g, " ");
  const clean = tidy(n);
  if (okName(clean, 80) && !PLATFORM.test(clean)) return clean;
  const parts = domain.toLowerCase().split(".");
  const base = parts.length >= 2 ? parts[parts.length - 2] : "";
  if (base && !PLATFORM.test(domain) && base.length > 1) return base[0].toUpperCase() + base.slice(1);
  return "";
}

function sourceOf(address) {
  if (/linkedin/.test(address)) return "LinkedIn";
  if (/indeed/.test(address)) return "Indeed";
  if (/glassdoor/.test(address)) return "Glassdoor";
  if (/ziprecruiter|wellfound|otta|builtin|dice|monster|simplyhired/.test(address)) return "Other";
  return "Company website";
}

// Pulls company and role out of one email. Returns null when it isn't an application confirmation.
export function readApplication({ subject = "", fromName = "", fromAddress = "", text = "" }) {
  const subj = tidy(subject.replace(/^(?:re|fwd?|fw):\s*/i, ""));
  const body = String(text || "").replace(/\r/g, "").slice(0, 6000);
  const head = body.slice(0, 2500).replace(/\s+/g, " ");
  if (NOT_CONFIRM.test(subj)) return null;
  if (!CONFIRM.test(subj) && !CONFIRM.test(head)) return null;

  let company = "", role = "";
  const take = (re, src, roleIdx, coIdx) => {
    const m = src.match(re);
    if (!m) return false;
    if (roleIdx && !role) role = tidy(m[roleIdx]);
    if (coIdx && !company) company = tidy(m[coIdx]);
    return true;
  };

  // Subject patterns, most specific first.
  take(/(?:applying|application|applied) (?:for|to) (?:the )?(.+?) (?:position |role |job )?(?:at|with) (.+)$/i, subj, 1, 2)
    || take(/your application was sent to (.+)$/i, subj, 0, 1)
    || take(/indeed application:\s*(.+)$/i, subj, 1, 0)
    || take(/(?:applying|application|interest) (?:to|with|in|at) (.+)$/i, subj, 0, 1)
    || take(/(?:applying|application) for (?:the )?(.+)$/i, subj, 1, 0)
    || take(/application (?:received|submitted|confirmation)\s*[:\-–|]\s*(.+)$/i, subj, 1, 0)
    || take(/^(.+?)\s*[:\-–|]\s*(?:thank|application|your application|we received)/i, subj, 0, 1);

  // Body patterns fill whatever the subject left out.
  const bodyRoleCo = /(?:applying|application|applied|interest) (?:for|to|in) (?:the |our )?(?:position of |role of )?([A-Z][^.\n!?]{2,90}?) (?:position |role |job |opening )?(?:at|with) ([A-Z][^.\n!?,]{1,60}?)(?:[.!,\n]| and | we | has | is |$)/;
  if (!role || !company) take(bodyRoleCo, head, role ? 0 : 1, company ? 0 : 2);
  if (!company) take(/(?:sent to|applying to|interest in|application to|applied to|joining) ([A-Z][A-Za-z0-9&'. -]{1,60}?)(?:[.!,\n]| and | we |$)/, head, 0, 1);
  if (!role) take(/(?:applying|application|applied) for (?:the |our )?([A-Z][^.\n!?]{2,90}?)(?: position| role| job| opening)?(?:[.!,\n]| and | we | has |$)/, head, 1, 0);
  // LinkedIn lists the job as "Role\nCompany · Location" under the headline.
  if (!role && /linkedin/i.test(fromAddress) && company) {
    const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
    const i = lines.findIndex((l) => l.startsWith(company) && /·/.test(l));
    if (i > 0) role = tidy(lines[i - 1]);
  }

  if (!okName(company, 80)) company = fromSender(fromName, fromAddress);
  if (!okName(role, 140)) role = "";
  if (!company || PLATFORM.test(company)) return null;
  return { company, role, source: sourceOf(fromAddress.toLowerCase()) };
}

const norm = (s) => String(s || "").toLowerCase()
  .replace(/\b(?:inc|llc|ltd|co|corp|corporation|company|group|the)\b/g, "")
  .replace(/[^a-z0-9]/g, "");
const close = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))));

// The application this email is about, if it's already tracked.
export function findMatch(apps, found) {
  const co = norm(found.company), ro = norm(found.role);
  const same = apps.filter((a) => close(norm(a.company), co));
  if (!same.length) return null;
  if (!ro) return same.find((a) => a.status === "saved") || same[0];
  return same.find((a) => close(norm(a.role), ro)) || null;
}

const gmailDate = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};

// Confirmation emails received since `sinceMs`, newest last. Skips message ids in `seen`.
export async function fetchConfirmations(sinceMs, seen) {
  const { user, pass } = gmailConfig();
  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user, pass }, logger: false, socketTimeout: 45000,
  });
  await client.connect();
  const out = [];
  try {
    const boxes = await client.list();
    const allMail = boxes.find((b) => b.specialUse === "\\All")?.path || "INBOX";
    const lock = await client.getMailboxLock(allMail, { readOnly: true });
    try {
      const query = `after:${gmailDate(sinceMs)} -from:me -in:spam -in:trash `
        + `(subject:applying OR subject:application OR subject:applied OR subject:"your interest" OR subject:candidacy OR subject:"thank you" OR subject:thanks)`;
      const uids = (await client.search({ gmraw: query }, { uid: true })) || [];
      const pick = uids.slice(-MAX_MESSAGES);
      if (pick.length) {
        for await (const msg of client.fetch(pick, { envelope: true, source: { maxLength: 150000 } }, { uid: true })) {
          const id = msg.envelope?.messageId || `uid:${msg.uid}`;
          if (seen.has(id)) continue;
          const parsed = await simpleParser(msg.source).catch(() => null);
          const from = msg.envelope?.from?.[0] || {};
          out.push({
            id,
            subject: msg.envelope?.subject || "",
            fromName: from.name || "",
            fromAddress: from.address || "",
            date: (msg.envelope?.date ? new Date(msg.envelope.date) : new Date()).getTime(),
            text: parsed?.text || (parsed?.html ? String(parsed.html).replace(/<[^>]+>/g, " ") : ""),
          });
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return out.sort((a, b) => a.date - b.date);
}
