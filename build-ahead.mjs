// What's Next: Learn...Wow! News Ahead — weekly content builder
// Runs in GitHub Actions. Searches the web for each category and writes ahead.json.
// If a category fails, the previous week's items for that category are kept.

import fs from 'node:fs';

const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.AHEAD_MODEL || 'claude-sonnet-5-5';
const FILE = 'ahead.json';

if (!KEY) {
  console.error('Missing ANTHROPIC_API_KEY');
  process.exit(1);
}

const BANDS = ['This Month', 'Next 3 Months', 'Next 6 Months', 'Next Year', '2 to 3 Years', '3 to 5 Years'];

const CATS = [
  { id: 'science', name: 'Science', focus: 'general science: physics, chemistry, biology, materials, big research projects and discoveries expected to report results' },
  { id: 'medical', name: 'Medical', focus: 'medicine and health care: new treatments, drug approval decisions, clinical trial results due, new medical devices, public health programs' },
  { id: 'technology', name: 'Technology', focus: 'consumer and industrial technology (not AI-focused): devices, chips, batteries, cars and EVs, robots, quantum computing, wireless, energy tech' },
  { id: 'ai', name: 'AI', focus: 'artificial intelligence: new AI models and products, AI rules taking effect, AI in everyday life, research milestones' },
  { id: 'world', name: 'Our World', focus: 'earth science, space and weather: space missions and launches, eclipses and sky events, climate and weather outlooks, oceans, natural world (not general science)' },
  { id: 'wellbeing', name: 'Well-Being', focus: 'mental health and general wellness: new research due, wellness programs, sleep, fitness, healthy aging, workplace well-being trends' }
];

function today() {
  return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York' });
}

function buildPrompt(cat, used, bands) {
  const n = bands.length * 2;
  const list = bands.map((b, i) => `${i + 1}. "${b}"`).join('\n');
  return `Today is ${today()}. You are the researcher for "What's Next: Learn...Wow! News Ahead," a family-friendly learning website for curious adults in the United States.

Category: ${cat.name} — ${cat.focus}.

Use web search to find ${n} real, upcoming things in this category, ordered from closest to farthest away. Exactly 2 items for each of these time bands, counted from today:
${list}

Rules:
- Every item must be backed by a real source you found in this search (an announced date, an official plan, a scheduled launch, a rule taking effect, a trial due to report, a published roadmap or expert report). Do not guess or invent anything.
- "This Month" through "Next Year": use "Confirmed" if a date or event is officially set, "Likely" if it is planned or widely expected but not locked in.
- "2 to 3 Years" and "3 to 5 Years": use "Expert Forecast", based on published roadmaps, company plans or expert reports.
- Keep each item short: summary under 120 words, why under 60 words.
- Sources: use ONLY official sources (government agencies, the company or organization itself, journals, universities, event organizers' own sites) or major national news outlets (for example AP, Reuters, BBC, NPR, The New York Times, The Wall Street Journal, CNBC, The Verge, Wired, Ars Technica, Science, Nature, STAT). Never use blogs, Substack or Medium posts, newsletters, small tech-news sites, event-listing or "guide" sites, press-release reposting sites, social media, Wikipedia, or stock-trading, investing-tip or catalyst-calendar sites. If you can't find a strong source for an item, pick a different item.
- Do not repeat these items already covered in other categories: ${used.length ? used.join('; ') : 'none yet'}.
- National or global topics, not local. No elections, party politics, crime, war, or anything sexual, reproductive or graphic. (New laws or official rules that take effect, like safety or privacy rules, are fine to include as plain facts.)
- Write in plain English for a general adult reader. In "summary" and "why", wrap 2-3 key words in **double asterisks** to bold them.
- "summary": 2 short paragraphs (separate them with a blank line) explaining what is expected and the background.
- "why": 1 paragraph on what it could change for everyday people.
- "terms": 1-2 plain-English definitions of harder words used in the item.
- "when": a short, human date like "January 2027", "Spring 2027", "Late 2028" or "By 2030".
- "source": the publisher name. "url": the page you found it on.

Reply with ONLY this JSON, nothing before or after it:
{"items":[{"band":"This Month","when":"","title":"","sure":"Confirmed","summary":"","why":"","terms":[{"term":"","meaning":""}],"source":"","url":""}]}`;
}

function extractJSON(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('No JSON in reply');
  return JSON.parse(text.slice(start, end + 1));
}

// Sources that are never allowed, even if the AI picks them.
const BLOCKED = /(substack\.com|medium\.com|newsletter|blogspot\.|wordpress\.com|tumblr\.|reddit\.com|quora\.com|linkedin\.com|facebook\.com|twitter\.com|\/\/(www\.)?x\.com|youtube\.com|tiktok\.com|wikipedia\.org|prnewswire|globenewswire|businesswire|einpresswire|openpr\.com|aibase\.com|wokeey\.com|cloudspress\.com|awn\.com\/event|seekingalpha|fool\.com|benzinga|investorplace|biopharmcatalyst)/i;

async function callClaude(messages, useSearch = true) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      ...(useSearch ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 6 }] } : {}),
      messages
    })
  });
  if (res.status === 429 || res.status === 529) {
    const secs = Number(res.headers.get('retry-after')) || 90;
    console.log(`  API busy (${res.status}), waiting ${secs}s...`);
    await new Promise(r => setTimeout(r, secs * 1000));
    return callClaude(messages, useSearch);
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

// Each category is researched in two smaller halves (near future, far future).
// Smaller replies are less likely to break, run long, or hit rate limits.
const HALVES = [BANDS.slice(0, 3), BANDS.slice(3)];

async function research(cat, used) {
  const all = [];
  for (let h = 0; h < HALVES.length; h++) {
    if (h > 0) await new Promise(r => setTimeout(r, 45000));
    let got = null;
    for (let attempt = 1; attempt <= 2 && !got; attempt++) {
      try {
        got = await researchPart(cat, used.concat(all.map(it => it.title)), HALVES[h]);
        console.log(`  ${HALVES[h][0]} to ${HALVES[h][HALVES[h].length - 1]}: ${got.length} items`);
      } catch (err) {
        console.error(`  part ${h + 1} try ${attempt} failed: ${err.message}`);
        if (attempt < 2) await new Promise(r => setTimeout(r, 60000));
      }
    }
    if (got) all.push(...got);
  }
  if (all.length < 6) throw new Error(`Only ${all.length} usable items`);
  return all.sort((a, b) => BANDS.indexOf(a.band) - BANDS.indexOf(b.band));
}

async function researchPart(cat, used, bands) {
  const messages = [{ role: 'user', content: buildPrompt(cat, used, bands) }];
  let data = await callClaude(messages);
  // Long searches can pause; continue up to 3 times.
  for (let i = 0; i < 3 && data.stop_reason === 'pause_turn'; i++) {
    messages.push({ role: 'assistant', content: data.content });
    data = await callClaude(messages);
  }
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  if (data.stop_reason === 'max_tokens') console.log('  reply hit the length limit');
  let parsed;
  try {
    parsed = extractJSON(text);
  } catch (e) {
    console.log('  JSON broken, asking for a clean copy...');
    const fix = await callClaude([{ role: 'user', content: 'Turn this into valid JSON in the shape {"items":[...]}, keeping only complete items. Reply with ONLY the JSON.\n\n' + text.slice(0, 60000) }], false);
    parsed = extractJSON((fix.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'));
  }
  const items = (parsed.items || [])
    .filter(it => it && it.title && it.summary && bands.includes(it.band) && /^https?:\/\//.test(it.url || '') && !BLOCKED.test(it.url) && !/substack|newsletter/i.test(it.source || ''))
    .map(it => ({
      band: it.band,
      when: String(it.when || '').slice(0, 40),
      title: String(it.title).slice(0, 160),
      sure: ['Confirmed', 'Likely', 'Expert Forecast'].includes(it.sure) ? it.sure : (BANDS.indexOf(it.band) >= 4 ? 'Expert Forecast' : 'Likely'),
      summary: String(it.summary),
      why: String(it.why || ''),
      terms: Array.isArray(it.terms) ? it.terms.filter(t => t && t.term && t.meaning).slice(0, 3) : [],
      source: String(it.source || 'Source'),
      url: it.url
    }))
    .sort((a, b) => BANDS.indexOf(a.band) - BANDS.indexOf(b.band));
  if (items.length < 2) throw new Error(`Only ${items.length} usable items`);
  return items;
}

async function main() {
  let old = { categories: {} };
  try { old = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}

  const out = { updated: new Date().toISOString(), checked: today(), bands: BANDS, categories: {} };
  let anyNew = false;

  const used = [];
  let didOne = false;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (let c = 0; c < CATS.length; c++) {
    const cat = CATS[c];
    const prev = old.categories && old.categories[cat.id];
    const prevTime = prev && Date.parse(prev.updatedAt || old.updated || '');
    const fresh = prev && prev.items && prev.items.length >= 6 && prevTime && (Date.now() - prevTime) < 3 * 24 * 3600 * 1000;
    // The Monday schedule always refreshes every button; hand-run updates skip fresh ones.
    const forceAll = process.env.FORCE_ALL === '1' || process.env.GITHUB_EVENT_NAME === 'schedule';
    if (fresh && !forceAll) {
      out.categories[cat.id] = prev;
      (prev.items || []).forEach(it => used.push(it.title));
      console.log(`${cat.name}: already fresh, skipping`);
      continue;
    }
    if (didOne) await wait(45000); // pause between categories so we don't hit the per-minute limit
    didOne = true;
    let items = null;
    for (let attempt = 1; attempt <= 2 && !items; attempt++) {
      try {
        console.log(`Researching ${cat.name} (try ${attempt})...`);
        items = await research(cat, used);
        console.log(`  ${items.length} items`);
      } catch (err) {
        console.error(`  ${cat.name} try ${attempt} failed: ${err.message}`);
        if (attempt < 2) await wait(90000);
      }
    }
    if (items) {
      out.categories[cat.id] = { name: cat.name, checked: today(), updatedAt: new Date().toISOString(), items };
      items.forEach(it => used.push(it.title));
      anyNew = true;
    } else if (old.categories && old.categories[cat.id] && old.categories[cat.id].items && old.categories[cat.id].items.length) {
      out.categories[cat.id] = old.categories[cat.id];
      console.log('  kept last week\'s items');
    } else {
      out.categories[cat.id] = { name: cat.name, checked: '', items: [] };
    }
  }

  if (!anyNew) {
    console.log('Nothing new this run; leaving file unchanged.');
    return;
  }
  fs.writeFileSync(FILE, JSON.stringify(out, null, 2));
  console.log('Wrote ahead.json');
}

main();
