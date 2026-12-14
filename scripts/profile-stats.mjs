#!/usr/bin/env node
// Profile stats generator for the GitHub profile README.
//
// Reads contribution, pull request, repository and language data from the
// GitHub GraphQL API, renders light and dark SVG cards into assets/, and
// refreshes the achievements block in README.md. No dependencies: Node 20+.
//
// Usage:
//   GITHUB_TOKEN=<token> node scripts/profile-stats.mjs [--user <login>]
//
// A token owned by the profile owner (classic token with "repo" and
// "read:user", or a fine-grained token with read access to all repositories)
// includes private work. The default Actions token only sees public activity,
// and the cards say so in their footer.

import { readFile, writeFile, mkdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const ASSETS = path.join(ROOT, "assets")
const README = path.join(ROOT, "README.md")
const API = "https://api.github.com/graphql"
const USER_AGENT = "profile-stats-generator"

// Banner text. Edit here, then run the script to regenerate the banner.
export const BANNER = {
  name: "Larona Machinya",
  headline: "Full-Stack Software Developer | Business Systems & Process Automation",
  tagline: "Gaborone, Botswana  ·  Requirements to production: design, build, test, deploy, document",
}

// Colours follow the portfolio palette: navy, gold and emerald.
export const THEMES = {
  dark: {
    bg: "#0d1b36",
    border: "#24406f",
    title: "#d4af37",
    text: "#e5e7eb",
    muted: "#9ca3af",
    accent: "#10b981",
    accent2: "#d4af37",
    track: "#1e3358",
  },
  light: {
    bg: "#ffffff",
    border: "#d0d7de",
    title: "#163165",
    text: "#1f2937",
    muted: "#57606a",
    accent: "#047857",
    accent2: "#8a6d0b",
    track: "#e5e7eb",
  },
}

const FONT = "'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif"

// ---------------------------------------------------------------------------
// Pure helpers (covered by scripts/profile-stats.test.mjs)
// ---------------------------------------------------------------------------

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Current and longest streaks from contribution days.
 * The current streak survives a quiet "today" so it does not reset at
 * midnight before the day's work is pushed.
 */
export function computeStreaks(days, today) {
  const sorted = days
    .filter((d) => d.date <= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

  let longest = { length: 0, start: null, end: null }
  let run = { length: 0, start: null, end: null }
  let prev = null
  for (const d of sorted) {
    if (d.count > 0) {
      if (run.length > 0 && prev && addDays(prev, 1) === d.date) {
        run = { length: run.length + 1, start: run.start, end: d.date }
      } else {
        run = { length: 1, start: d.date, end: d.date }
      }
      if (run.length > longest.length) longest = { ...run }
    } else {
      run = { length: 0, start: null, end: null }
    }
    prev = d.date
  }

  const counts = new Map(sorted.map((d) => [d.date, d.count]))
  const end = counts.get(today) > 0 ? today : addDays(today, -1)
  let length = 0
  let cursor = end
  while (counts.get(cursor) > 0) {
    length += 1
    cursor = addDays(cursor, -1)
  }
  const current = length
    ? { length, start: addDays(end, -(length - 1)), end }
    : { length: 0, start: null, end: null }

  const total = sorted.reduce((sum, d) => sum + d.count, 0)
  const activeDays = sorted.filter((d) => d.count > 0).length
  const firstDay = sorted.find((d) => d.count > 0)?.date ?? null
  return { current, longest, total, activeDays, firstDay }
}

/**
 * Language shares across repositories, top N plus "Other". Each repository's bytes are split by its
 * own language shares, then weighted:
 *   "balanced" (default): by the square root of the repository's size, so large codebases count
 *     for more but one repository full of generated HTML or notebooks cannot drown out the rest;
 *   "repo": every repository counts the same;
 *   "bytes": raw bytes, the way GitHub's language bar works for a single repository.
 */
export function aggregateLanguages(repos, { top = 7, exclude = [], weight = "balanced" } = {}) {
  const repoWeight = { balanced: Math.sqrt, repo: () => 1, bytes: (b) => b }[weight]
  if (!repoWeight) throw new Error(`Unknown language weight "${weight}"`)
  const totals = new Map()
  for (const repo of repos) {
    const edges = (repo.languages?.edges ?? []).filter((e) => !exclude.includes(e.node.name))
    const repoBytes = edges.reduce((s, e) => s + e.size, 0)
    if (!repoBytes) continue
    for (const edge of edges) {
      const { name, color } = edge.node
      const entry = totals.get(name) ?? { name, color: color ?? "#8b949e", size: 0 }
      entry.size += (edge.size / repoBytes) * repoWeight(repoBytes)
      totals.set(name, entry)
    }
  }
  const list = [...totals.values()].sort((a, b) => b.size - a.size)
  const sum = list.reduce((s, l) => s + l.size, 0)
  if (!sum) return []
  const shares = list.slice(0, top).map((l) => ({ name: l.name, color: l.color, share: l.size / sum }))
  const rest = list.slice(top).reduce((s, l) => s + l.size, 0)
  if (rest > 0) shares.push({ name: "Other", color: "#8b949e", share: rest / sum })
  return shares
}

/** Merge rate and average pull requests per month since a start date. */
export function prSummary({ opened, merged, since, now }) {
  const msPerMonth = 1000 * 60 * 60 * 24 * 30.4375
  const months = Math.max(1, (new Date(now) - new Date(since)) / msPerMonth)
  return {
    opened,
    merged,
    mergeRate: opened ? merged / opened : 0,
    perMonth: opened / months,
  }
}

/** Achievements from the profile's achievements tab HTML. */
export function parseAchievements(html) {
  const chunks = html.split('data-achievement-slug="').slice(1)
  const seen = new Set()
  const out = []
  for (const chunk of chunks) {
    const slug = chunk.slice(0, chunk.indexOf('"'))
    if (!slug || seen.has(slug)) continue
    const name = chunk.match(/alt="Achievement: ([^"]+)"/)?.[1]
    const image = chunk.match(/src="(https:\/\/github\.githubassets\.com\/assets\/[^"]+\.png)"/)?.[1]
    if (!name || !image) continue
    const tier = chunk.match(/achievement-tier-label[^>]*>x(\d+)</)?.[1]
    seen.add(slug)
    out.push({ slug, name: decodeEntities(name), image, tier: tier ? Number(tier) : 1 })
  }
  return out
}

/** Replace the content between <!-- NAME:START --> and <!-- NAME:END -->. */
export function replaceBlock(text, name, content) {
  const start = `<!-- ${name}:START -->`
  const end = `<!-- ${name}:END -->`
  const i = text.indexOf(start)
  const j = text.indexOf(end)
  if (i === -1 || j === -1 || j < i) return text
  return `${text.slice(0, i + start.length)}\n${content}\n${text.slice(j)}`
}

export function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function decodeEntities(value) {
  return value
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

const numberFormat = new Intl.NumberFormat("en-GB")
export const fmt = (n) => numberFormat.format(Math.round(n))
export const pct = (r) => `${(r * 100).toFixed(1)}%`

export function shortDate(iso) {
  if (!iso) return ""
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  })
}

function range(start, end, today) {
  if (!start) return "No activity yet"
  const to = end && end >= addDays(today, -1) ? "Present" : shortDate(end)
  return `${shortDate(start)} - ${to}`
}

// ---------------------------------------------------------------------------
// SVG renderers
// ---------------------------------------------------------------------------

function frame(width, height, t, title, body, footer) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <title>${escapeXml(title)}</title>
  <style>
    text { font-family: ${FONT}; }
    .title { font-size: 17px; font-weight: 700; fill: ${t.title}; }
    .label { font-size: 13px; fill: ${t.muted}; }
    .value { font-size: 14px; font-weight: 700; fill: ${t.text}; }
    .big { font-size: 26px; font-weight: 700; fill: ${t.text}; }
    .foot { font-size: 10.5px; fill: ${t.muted}; }
    .fade { opacity: 0; animation: fade 0.8s ease forwards; }
    @keyframes fade { to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${t.bg}" stroke="${t.border}"/>
  <text x="24" y="34" class="title">${escapeXml(title)}</text>
${body}
  <text x="24" y="${height - 14}" class="foot">${escapeXml(footer)}</text>
</svg>
`
}

export function renderStatsCard(s, t) {
  const rows = [
    ["Contributions", fmt(s.contributions)],
    ["Active days", fmt(s.activeDays)],
    ["Pull requests opened", fmt(s.prs.opened)],
    ["Pull requests merged", fmt(s.prs.merged)],
    ["Merge rate", pct(s.prs.mergeRate)],
    ["Average PRs per month", s.prs.perMonth.toFixed(1)],
    ["Issues opened", fmt(s.issues)],
    ["Repositories", fmt(s.repos)],
  ]
  const body = rows
    .map(([label, value], i) => {
      const col = i < 4 ? 0 : 1
      const row = i % 4
      const x = col ? 256 : 24
      const vx = col ? 456 : 224
      const y = 68 + row * 28
      const delay = (i * 0.08).toFixed(2)
      return `  <g class="fade" style="animation-delay:${delay}s">
    <circle cx="${x + 4}" cy="${y - 5}" r="3.5" fill="${i % 2 ? t.accent2 : t.accent}"/>
    <text x="${x + 14}" y="${y}" class="label">${escapeXml(label)}</text>
    <text x="${vx}" y="${y}" class="value" text-anchor="end">${escapeXml(value)}</text>
  </g>`
    })
    .join("\n")
  return frame(480, 200, t, "GitHub activity", body, s.footer)
}

export function renderStreakCard(st, t, today, footer) {
  const ring = 2 * Math.PI * 38
  const body = `  <line x1="160" y1="52" x2="160" y2="166" stroke="${t.border}"/>
  <line x1="320" y1="52" x2="320" y2="166" stroke="${t.border}"/>
  <g class="fade">
    <text x="80" y="104" class="big" text-anchor="middle">${fmt(st.total)}</text>
    <text x="80" y="130" class="label" text-anchor="middle">Total contributions</text>
    <text x="80" y="150" class="foot" text-anchor="middle">${escapeXml(range(st.firstDay, today, today))}</text>
  </g>
  <g class="fade" style="animation-delay:0.15s">
    <circle cx="240" cy="94" r="38" fill="none" stroke="${t.track}" stroke-width="6"/>
    <circle cx="240" cy="94" r="38" fill="none" stroke="${t.accent}" stroke-width="6" stroke-linecap="round"
      stroke-dasharray="${ring.toFixed(1)}" stroke-dashoffset="0" transform="rotate(-90 240 94)"/>
    <text x="240" y="103" class="big" text-anchor="middle">${fmt(st.current.length)}</text>
    <text x="240" y="150" class="value" text-anchor="middle" style="fill:${t.accent2}">Current streak</text>
    <text x="240" y="168" class="foot" text-anchor="middle">${escapeXml(range(st.current.start, st.current.end, today))}</text>
  </g>
  <g class="fade" style="animation-delay:0.3s">
    <text x="400" y="104" class="big" text-anchor="middle">${fmt(st.longest.length)}</text>
    <text x="400" y="130" class="label" text-anchor="middle">Longest streak (days)</text>
    <text x="400" y="150" class="foot" text-anchor="middle">${escapeXml(range(st.longest.start, st.longest.end, today))}</text>
  </g>`
  return frame(480, 200, t, "Contribution streak", body, footer)
}

export function renderLanguagesCard(langs, t, footer) {
  const barX = 24
  const barW = 432
  let x = barX
  const segments = langs
    .map((l) => {
      const w = Math.max(l.share * barW, 2)
      const seg = `    <rect x="${x.toFixed(2)}" y="50" width="${w.toFixed(2)}" height="10" fill="${l.color}"/>`
      x += l.share * barW
      return seg
    })
    .join("\n")
  const legend = langs
    .map((l, i) => {
      const col = i % 2
      const row = Math.floor(i / 2)
      const lx = col ? 256 : 24
      const ly = 92 + row * 22
      return `  <g class="fade" style="animation-delay:${(i * 0.06).toFixed(2)}s">
    <circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${l.color}"/>
    <text x="${lx + 16}" y="${ly}" class="label" style="fill:${t.text}">${escapeXml(l.name)}</text>
    <text x="${lx + 200}" y="${ly}" class="label" text-anchor="end">${pct(l.share)}</text>
  </g>`
    })
    .join("\n")
  const body = `  <clipPath id="bar"><rect x="${barX}" y="50" width="${barW}" height="10" rx="5"/></clipPath>
  <g clip-path="url(#bar)">
${segments}
  </g>
${legend}`
  return frame(480, 200, t, "Most used languages", body, footer)
}

/** Intensity level 0 to 4 for each count, using quartiles of the non-zero days. */
export function heatLevels(counts) {
  const active = counts.filter((c) => c > 0).sort((a, b) => a - b)
  if (!active.length) return counts.map(() => 0)
  const q = (p) => active[Math.max(0, Math.ceil(p * active.length) - 1)]
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)]
  return counts.map((c) => (c <= 0 ? 0 : c <= q1 ? 1 : c <= q2 ? 2 : c <= q3 ? 3 : 4))
}

/** Contribution heatmap for the last `weeks` weeks, Sunday-first columns. */
export function renderHeatmapCard(days, t, today, footer, weeks = 26) {
  const counts = new Map(days.map((d) => [d.date, d.count]))
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
  const start = addDays(today, -(dow + (weeks - 1) * 7))
  const cells = []
  for (let date = start, i = 0; date <= today; date = addDays(date, 1), i += 1) {
    cells.push({ date, count: counts.get(date) ?? 0, col: Math.floor(i / 7), row: i % 7 })
  }
  const levels = heatLevels(cells.map((c) => c.count))
  const palette = [t.track, `${t.accent}55`, `${t.accent}99`, `${t.accent}cc`, t.accent]
  const size = 12
  const gap = 3
  const x0 = 24 + Math.floor((432 - weeks * (size + gap) + gap) / 2)
  const rects = cells
    .map((c, i) => {
      const x = x0 + c.col * (size + gap)
      const y = 52 + c.row * (size + gap)
      return `    <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="2.5" fill="${palette[levels[i]]}"><title>${c.date}: ${c.count}</title></rect>`
    })
    .join("\n")
  const active = cells.filter((c) => c.count > 0).length
  const legendX = 456 - 5 * (10 + 3) - 34
  const legend = palette
    .map((fill, i) => `    <rect x="${legendX + 30 + i * 13}" y="${166 - 9}" width="10" height="10" rx="2" fill="${fill}"/>`)
    .join("\n")
  const body = `  <g class="fade">
${rects}
  </g>
  <text x="24" y="166" class="label">${fmt(active)} active ${active === 1 ? "day" : "days"} in ${weeks} weeks</text>
  <text x="${legendX}" y="166" class="foot">Less</text>
${legend}
  <text x="${legendX + 30 + 5 * 13 + 2}" y="166" class="foot">More</text>`
  return frame(480, 200, t, "Last six months", body, footer)
}

export function renderBanner(b, t) {
  const nodes = [
    [760, 60], [840, 40], [900, 96], [820, 130], [930, 170], [720, 150], [980, 70], [870, 190],
  ]
  const links = [[0, 1], [1, 2], [2, 3], [3, 0], [2, 4], [3, 5], [2, 6], [4, 7], [3, 7]]
  const lines = links
    .map(([a, c]) => `    <line x1="${nodes[a][0]}" y1="${nodes[a][1]}" x2="${nodes[c][0]}" y2="${nodes[c][1]}"/>`)
    .join("\n")
  const dots = nodes
    .map(([cx, cy], i) => `    <circle cx="${cx}" cy="${cy}" r="${i % 3 ? 4 : 6}" fill="${i % 2 ? t.accent : t.accent2}"/>`)
    .join("\n")
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="220" viewBox="0 0 1000 220" role="img" aria-label="${escapeXml(b.name)}">
  <title>${escapeXml(`${b.name}, ${b.headline}`)}</title>
  <style>
    text { font-family: ${FONT}; }
    .fade { opacity: 0; animation: fade 0.9s ease forwards; }
    .d1 { animation-delay: 0.25s; } .d2 { animation-delay: 0.5s; }
    .pulse { animation: pulse 3.2s ease-in-out infinite; }
    @keyframes fade { to { opacity: 1; } }
    @keyframes pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.75; } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } .pulse { animation: none; } }
  </style>
  <rect x="0.5" y="0.5" width="999" height="219" rx="16" fill="${t.bg}" stroke="${t.border}"/>
  <rect x="48" y="44" width="56" height="5" rx="2.5" fill="${t.accent2}"/>
  <g class="pulse" stroke="${t.border}" stroke-width="1.5">
${lines}
  </g>
  <g class="pulse">
${dots}
  </g>
  <text x="48" y="104" font-size="44" font-weight="700" fill="${t.title}" class="fade">${escapeXml(b.name)}</text>
  <text x="48" y="142" font-size="20" fill="${t.text}" class="fade d1">${escapeXml(b.headline)}</text>
  <text x="48" y="178" font-size="15" fill="${t.muted}" class="fade d2">${escapeXml(b.tagline)}</text>
</svg>
`
}

export function renderAchievements(list) {
  if (!list.length) return "<p><em>No achievements yet.</em></p>"
  const cells = list
    .map((a) => {
      const tier = a.tier > 1 ? ` x${a.tier}` : ""
      return `  <img src="${a.image}" alt="${escapeXml(a.name)}${tier}" title="${escapeXml(a.name)}${tier}" width="80"/>`
    })
    .join("\n")
  const names = list.map((a) => `${a.name}${a.tier > 1 ? ` x${a.tier}` : ""}`).join(" · ")
  return `<p>\n${cells}\n</p>\n<p><sub>${escapeXml(names)}</sub></p>`
}

// ---------------------------------------------------------------------------
// GitHub API
// ---------------------------------------------------------------------------

async function graphql(token, query, variables) {
  const res = await fetch(API, {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`GitHub GraphQL returned ${res.status}`)
  const json = await res.json()
  if (json.errors?.length) throw new Error(json.errors.map((e) => e.message).join("; "))
  return json.data
}

async function fetchProfile(token, login) {
  const data = await graphql(
    token,
    `query($login: String!) {
      user(login: $login) {
        createdAt
        contributionsCollection { contributionYears }
        pullRequests { totalCount }
        merged: pullRequests(states: MERGED) { totalCount }
        issues { totalCount }
      }
    }`,
    { login },
  )
  if (!data.user) throw new Error(`User ${login} not found`)
  return data.user
}

async function fetchCalendar(token, login, years, now) {
  const days = []
  for (const year of years) {
    const from = `${year}-01-01T00:00:00Z`
    const yearEnd = new Date(`${year}-12-31T23:59:59Z`)
    const to = (yearEnd > now ? now : yearEnd).toISOString()
    const data = await graphql(
      token,
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            contributionCalendar { weeks { contributionDays { date contributionCount } } }
          }
        }
      }`,
      { login, from, to },
    )
    for (const week of data.user.contributionsCollection.contributionCalendar.weeks) {
      for (const day of week.contributionDays) days.push({ date: day.date, count: day.contributionCount })
    }
  }
  return days
}

async function fetchRepositories(token, login) {
  const repos = []
  let cursor = null
  do {
    const data = await graphql(
      token,
      `query($login: String!, $cursor: String) {
        user(login: $login) {
          repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false) {
            pageInfo { hasNextPage endCursor }
            nodes {
              isPrivate
              languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
                edges { size node { name color } }
              }
            }
          }
        }
      }`,
      { login, cursor },
    )
    const page = data.user.repositories
    repos.push(...page.nodes)
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null
  } while (cursor)
  return repos
}

async function fetchAchievements(login) {
  const res = await fetch(`https://github.com/${login}?tab=achievements`, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
  })
  if (!res.ok) throw new Error(`Achievements page returned ${res.status}`)
  return parseAchievements(await res.text())
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function argValue(flag) {
  const i = process.argv.indexOf(flag)
  return i > -1 ? process.argv[i + 1] : undefined
}

async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (!token) throw new Error("Set GITHUB_TOKEN (or GH_TOKEN) to a token that can read the profile.")
  const login = argValue("--user") ?? process.env.PROFILE_USER ?? "machinya1701"
  const now = new Date()
  const today = now.toISOString().slice(0, 10)

  const profile = await fetchProfile(token, login)
  const days = await fetchCalendar(token, login, profile.contributionsCollection.contributionYears, now)
  const repos = await fetchRepositories(token, login)

  const streak = computeStreaks(days, today)
  const prs = prSummary({
    opened: profile.pullRequests.totalCount,
    merged: profile.merged.totalCount,
    since: profile.createdAt,
    now,
  })
  const languages = aggregateLanguages(repos, { top: 7 })
  const includesPrivate = repos.some((r) => r.isPrivate)
  const footer = `${includesPrivate ? "Includes private work" : "Public activity only"}  ·  updated ${shortDate(today)}`

  const stats = {
    contributions: streak.total,
    activeDays: streak.activeDays,
    prs,
    issues: profile.issues.totalCount,
    repos: repos.length,
    footer,
  }

  await mkdir(ASSETS, { recursive: true })
  for (const [name, theme] of Object.entries(THEMES)) {
    await writeFile(path.join(ASSETS, `banner-${name}.svg`), renderBanner(BANNER, theme))
    await writeFile(path.join(ASSETS, `stats-${name}.svg`), renderStatsCard(stats, theme))
    await writeFile(path.join(ASSETS, `streak-${name}.svg`), renderStreakCard(streak, theme, today, footer))
    await writeFile(path.join(ASSETS, `languages-${name}.svg`), renderLanguagesCard(languages, theme, footer))
    await writeFile(path.join(ASSETS, `heatmap-${name}.svg`), renderHeatmapCard(days, theme, today, footer))
  }

  try {
    const achievements = await fetchAchievements(login)
    if (achievements.length) {
      const readme = await readFile(README, "utf8")
      const next = replaceBlock(readme, "ACHIEVEMENTS", renderAchievements(achievements))
      if (next !== readme) await writeFile(README, next)
    }
  } catch (error) {
    // The achievements tab is HTML, not an API. Keep the last good block if it changes.
    console.warn(`Achievements not refreshed: ${error.message}`)
  }

  console.log(
    `Cards written for ${login}: ${fmt(streak.total)} contributions, ` +
      `${fmt(prs.opened)} PRs (${pct(prs.mergeRate)} merged), ${repos.length} repositories, ` +
      `current streak ${streak.current.length}, longest ${streak.longest.length}.`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
