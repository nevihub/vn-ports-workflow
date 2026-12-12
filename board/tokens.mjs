#!/usr/bin/env node
// Token report for Claude Code sessions (JSONL usage fields only). Read-only.
//
//   npm run tokens                 last 7 days
//   npm run tokens -- --days 30
//   npm run tokens -- --since 2026-10-16
//   npm run tokens -- --json

import { createReadStream, existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import path from "node:path";
import { claudeUsage, summarizePrompts } from "./lib/token-usage.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
  if (i >= 0) return true;
  return fallback;
};

const json = Boolean(flag("json", false));
const days = Number(flag("days", 7));
const sinceArg = flag("since", null);
const since = sinceArg
  ? new Date(`${sinceArg}T00:00:00Z`).getTime()
  : Date.now() - days * 24 * 3600 * 1000;

const fmt = (n) => Math.round(n).toLocaleString("en-US");

async function claudeFiles (dir) {
  const out = [];
  async function visit (current) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl")) out.push(file);
    }
  }
  await visit(dir);
  return out;
}

async function reportClaude () {
  const dir = process.env.CLAUDE_PROJECTS_DIR || path.join(homedir(), ".claude", "projects");
  if (!existsSync(dir)) {
    console.error(`no Claude project logs at ${dir}`);
    process.exitCode = 1;
    return;
  }

  const end = Date.now();
  const files = await claudeFiles(dir);
  const sessions = new Map();
  const seenRequests = new Map();
  let malformedRows = 0;
  let missingTimestamps = 0;

  for (const file of files) {
    const input = createReadStream(file, { encoding: "utf8" });
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { malformedRows += 1; continue; }
      const usage = claudeUsage(record);
      if (!usage) continue;
      const sessionId = usage.sessionId || path.basename(file, ".jsonl");
      if (usage.requestId) {
        if (!seenRequests.has(sessionId)) seenRequests.set(sessionId, new Set());
        const seen = seenRequests.get(sessionId);
        if (seen.has(usage.requestId)) continue;
        seen.add(usage.requestId);
      }
      if (usage.timestampMs === null) { missingTimestamps += 1; continue; }
      if (!sessions.has(sessionId)) sessions.set(sessionId, { first: null, prompts: [] });
      const session = sessions.get(sessionId);
      if (!session.first || usage.timestampMs < session.first.timestampMs) session.first = usage;
      if (usage.timestampMs >= since && usage.timestampMs <= end) session.prompts.push(usage.prompt);
    }
  }

  const activeSessions = [...sessions.values()].filter(session => session.prompts.length);
  const prompts = activeSessions.flatMap(session => session.prompts);
  const requestSummary = summarizePrompts(prompts);
  const freshFirstPrompts = [...sessions.values()]
    .filter(session => session.first && session.first.timestampMs >= since && session.first.timestampMs <= end)
    .map(session => session.first.prompt);
  const firstSummary = summarizePrompts(freshFirstPrompts);
  const perSessionRequests = summarizePrompts(activeSessions.map(session => session.prompts.length));
  const perSessionAvgPrompt = summarizePrompts(activeSessions.map(session =>
    session.prompts.reduce((sum, prompt) => sum + prompt, 0) / session.prompts.length));
  const summary = {
    source: "claude",
    windowStart: new Date(since).toISOString().slice(0, 10),
    windowEnd: new Date(end).toISOString().slice(0, 10),
    sessions: activeSessions.length,
    requests: requestSummary.requests,
    avgPrompt: requestSummary.avgPrompt,
    p50Prompt: requestSummary.p50Prompt,
    p90Prompt: requestSummary.p90Prompt,
    over128k: requestSummary.over128k,
    over128kPct: requestSummary.over128kPct,
    over200k: requestSummary.over200k,
    over200kPct: requestSummary.over200kPct,
    firstRequest: {
      sessions: firstSummary.requests,
      avgPrompt: firstSummary.avgPrompt,
      p50Prompt: firstSummary.p50Prompt,
      p90Prompt: firstSummary.p90Prompt,
      over128kPct: firstSummary.over128kPct,
    },
    perSession: {
      avgRequests: perSessionRequests.avgPrompt,
      p50Requests: perSessionRequests.p50Prompt,
      p90Requests: perSessionRequests.p90Prompt,
      avgPrompt: perSessionAvgPrompt.avgPrompt,
      p50Prompt: perSessionAvgPrompt.p50Prompt,
      p90Prompt: perSessionAvgPrompt.p90Prompt,
    },
    malformedRows,
    missingTimestamps,
  };

  if (json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`Claude token report  ${summary.windowStart} .. ${summary.windowEnd}`);
  console.log(`requests        ${fmt(summary.requests)} across ${summary.sessions} sessions`);
  console.log(`prompt avg/p50/p90 ${fmt(summary.avgPrompt)} / ${fmt(summary.p50Prompt)} / ${fmt(summary.p90Prompt)}`);
  console.log(`over 128K       ${summary.over128kPct}%   over 200K: ${summary.over200kPct}%`);
  console.log(`first request   ${fmt(summary.firstRequest.sessions)} fresh sessions; avg/p50/p90 ${fmt(summary.firstRequest.avgPrompt)} / ${fmt(summary.firstRequest.p50Prompt)} / ${fmt(summary.firstRequest.p90Prompt)}`);
  console.log(`per session     avg ${fmt(summary.perSession.avgRequests)} requests (p50 ${fmt(summary.perSession.p50Requests)}, p90 ${fmt(summary.perSession.p90Requests)}); mean prompt avg/p50/p90 ${fmt(summary.perSession.avgPrompt)} / ${fmt(summary.perSession.p50Prompt)} / ${fmt(summary.perSession.p90Prompt)}`);
  if (summary.malformedRows || summary.missingTimestamps) {
    console.log(`omitted rows     malformed ${fmt(summary.malformedRows)}; missing timestamps ${fmt(summary.missingTimestamps)}`);
  }
}

await reportClaude();
