// Tests for the pure helpers in profile-stats.mjs. Run: node --test "scripts/*.test.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  addDays,
  computeStreaks,
  aggregateLanguages,
  prSummary,
  parseAchievements,
  replaceBlock,
  escapeXml,
  renderStatsCard,
  heatLevels,
  renderHeatmapCard,
  THEMES,
} from "./profile-stats.mjs"

const day = (date, count) => ({ date, count })

test("addDays crosses month and year boundaries", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01")
  assert.equal(addDays("2026-12-31", 1), "2027-01-01")
  assert.equal(addDays("2026-03-01", -1), "2026-02-28")
})

test("no activity gives zero streaks", () => {
  const s = computeStreaks([day("2026-12-01", 0), day("2026-12-02", 0)], "2026-12-02")
  assert.equal(s.current.length, 0)
  assert.equal(s.longest.length, 0)
  assert.equal(s.total, 0)
  assert.equal(s.firstDay, null)
})

test("current streak counts back from today", () => {
  const s = computeStreaks(
    [day("2026-11-29", 0), day("2026-11-30", 2), day("2026-12-01", 1), day("2026-12-02", 4)],
    "2026-12-02",
  )
  assert.deepEqual(s.current, { length: 3, start: "2026-11-30", end: "2026-12-02" })
  assert.equal(s.total, 7)
  assert.equal(s.activeDays, 3)
})

test("a quiet today does not break the current streak", () => {
  const s = computeStreaks([day("2026-11-30", 1), day("2026-12-01", 1), day("2026-12-02", 0)], "2026-12-02")
  assert.deepEqual(s.current, { length: 2, start: "2026-11-30", end: "2026-12-01" })
})

test("two quiet days end the current streak", () => {
  const s = computeStreaks(
    [day("2026-11-29", 3), day("2026-11-30", 0), day("2026-12-01", 0), day("2026-12-02", 0)],
    "2026-12-02",
  )
  assert.equal(s.current.length, 0)
  assert.equal(s.longest.length, 1)
})

test("longest streak is found across gaps and unsorted input", () => {
  const s = computeStreaks(
    [
      day("2026-10-05", 1),
      day("2026-10-01", 1),
      day("2026-10-02", 1),
      day("2026-10-03", 1),
      day("2026-10-04", 0),
      day("2026-10-06", 1),
    ],
    "2026-10-06",
  )
  assert.deepEqual(s.longest, { length: 3, start: "2026-10-01", end: "2026-10-03" })
  assert.deepEqual(s.current, { length: 2, start: "2026-10-05", end: "2026-10-06" })
})

test("missing calendar days break a run", () => {
  const s = computeStreaks([day("2026-10-01", 1), day("2026-10-03", 1)], "2026-10-03")
  assert.equal(s.longest.length, 1)
})

test("future days are ignored", () => {
  const s = computeStreaks([day("2026-12-02", 1), day("2026-12-03", 5)], "2026-12-02")
  assert.equal(s.total, 1)
})

const langRepo = (...edges) => ({ languages: { edges: edges.map(([name, size]) => ({ size, node: { name, color: "#000" } })) } })
const shares = (langs) => langs.map((l) => [l.name, Number(l.share.toFixed(2))])

test("languages aggregate by bytes with an Other bucket", () => {
  const langs = aggregateLanguages(
    [langRepo(["TypeScript", 600], ["CSS", 100]), langRepo(["TypeScript", 200], ["Python", 100])],
    { top: 2, weight: "bytes" },
  )
  assert.deepEqual(shares(langs), [["TypeScript", 0.8], ["CSS", 0.1], ["Other", 0.1]])
})

test("repo weighting stops one huge repository dominating", () => {
  const repos = [
    langRepo(["TypeScript", 100]),
    langRepo(["TypeScript", 100]),
    langRepo(["TypeScript", 80], ["CSS", 20]),
    langRepo(["HTML", 6000], ["Jupyter Notebook", 4000]),
  ]
  assert.deepEqual(shares(aggregateLanguages(repos, { weight: "repo" })), [
    ["TypeScript", 0.7],
    ["HTML", 0.15],
    ["Jupyter Notebook", 0.1],
    ["CSS", 0.05],
  ])
  assert.equal(aggregateLanguages(repos, { weight: "bytes" })[0].name, "HTML")
})

test("balanced weighting dampens repository size by its square root", () => {
  const repos = [
    langRepo(["TypeScript", 100]),
    langRepo(["TypeScript", 100]),
    langRepo(["TypeScript", 80], ["CSS", 20]),
    langRepo(["HTML", 6000], ["Jupyter Notebook", 4000]),
  ]
  // weights 10, 10, 10 and 100: TypeScript 28, CSS 2, HTML 60, Jupyter Notebook 40, out of 130
  assert.deepEqual(shares(aggregateLanguages(repos)), [
    ["HTML", 0.46],
    ["Jupyter Notebook", 0.31],
    ["TypeScript", 0.22],
    ["CSS", 0.02],
  ])
  assert.throws(() => aggregateLanguages(repos, { weight: "nope" }), /Unknown language weight/)
})

test("languages respect the exclude list and empty input", () => {
  const repo = { languages: { edges: [{ size: 10, node: { name: "HTML", color: null } }] } }
  assert.deepEqual(aggregateLanguages([repo], { exclude: ["HTML"] }), [])
  assert.deepEqual(aggregateLanguages([]), [])
})

test("pull request summary computes merge rate and monthly average", () => {
  const s = prSummary({ opened: 120, merged: 90, since: "2026-01-01T00:00:00Z", now: "2026-07-02T00:00:00Z" })
  assert.equal(s.mergeRate, 0.75)
  assert.ok(Math.abs(s.perMonth - 20) < 0.3)
})

test("pull request summary handles a brand new account", () => {
  const s = prSummary({ opened: 0, merged: 0, since: "2026-12-01T00:00:00Z", now: "2026-12-02T00:00:00Z" })
  assert.equal(s.mergeRate, 0)
  assert.equal(s.perMonth, 0)
})

test("achievements are parsed once each with tiers", () => {
  const html = `
    <div data-achievement-slug="pull-shark"><img src="https://github.githubassets.com/assets/pull-shark-silver-0643.png" alt="Achievement: Pull Shark"><span class="achievement-tier-label achievement-tier-label--silver">x3</span></div>
    <div data-achievement-slug="yolo"><img src="https://github.githubassets.com/assets/yolo-default-be0b.png" alt="Achievement: YOLO"></div>
    <div data-achievement-slug="yolo"><img src="https://github.githubassets.com/assets/yolo-default-be0b.png" alt="Achievement: YOLO"></div>`
  assert.deepEqual(parseAchievements(html), [
    { slug: "pull-shark", name: "Pull Shark", image: "https://github.githubassets.com/assets/pull-shark-silver-0643.png", tier: 3 },
    { slug: "yolo", name: "YOLO", image: "https://github.githubassets.com/assets/yolo-default-be0b.png", tier: 1 },
  ])
})

test("replaceBlock swaps content between markers and leaves text without markers alone", () => {
  const text = "a\n<!-- X:START -->\nold\n<!-- X:END -->\nb"
  assert.equal(replaceBlock(text, "X", "new"), "a\n<!-- X:START -->\nnew\n<!-- X:END -->\nb")
  assert.equal(replaceBlock("no markers", "X", "new"), "no markers")
})

test("escapeXml escapes markup characters", () => {
  assert.equal(escapeXml(`A & B <c> "d" 'e'`), "A &amp; B &lt;c&gt; &quot;d&quot; &#39;e&#39;")
})

test("heat levels use quartiles of active days and keep zero at level 0", () => {
  assert.deepEqual(heatLevels([0, 1, 2, 3, 4, 0]), [0, 1, 2, 3, 4, 0])
  assert.deepEqual(heatLevels([0, 0]), [0, 0])
  assert.deepEqual(heatLevels([5, 5, 5]), [1, 1, 1])
})

test("heatmap covers whole weeks ending today", () => {
  const svg = renderHeatmapCard([day("2026-12-02", 3)], THEMES.light, "2026-12-02", "f", 2)
  // 2026-12-02 is a Wednesday: one full week plus Sunday to Wednesday.
  assert.equal((svg.match(/<rect x="\d+" y="\d+" width="12"/g) ?? []).length, 7 + 4)
  assert.ok(svg.includes("2026-12-02: 3"))
  assert.ok(svg.includes("1 active day in 2 weeks"))
})

test("stats card renders every value", () => {
  const svg = renderStatsCard(
    {
      contributions: 2209,
      activeDays: 180,
      prs: { opened: 609, merged: 594, mergeRate: 594 / 609, perMonth: 67.4 },
      issues: 12,
      repos: 30,
      footer: "Includes private work",
    },
    THEMES.dark,
  )
  for (const expected of ["2,209", "609", "594", "97.5%", "67.4", "Includes private work"]) {
    assert.ok(svg.includes(expected), `missing ${expected}`)
  }
})
