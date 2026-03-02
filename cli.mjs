#!/usr/bin/env node

// cc-todo — How does Claude Code manage tasks? TodoWrite analysis.
// Zero dependencies. Reads ~/.claude/projects/ session transcripts.

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { createReadStream } from 'node:fs';

const CONCURRENCY = 8;

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  cyan: '\x1b[36m', blue: '\x1b[34m', purple: '\x1b[35m',
  orange: '\x1b[38;5;214m',
};

function bar(pct, width = 20, color = C.cyan) {
  const filled = Math.round(pct * width);
  return color + '█'.repeat(filled) + C.dim + '░'.repeat(width - filled) + C.reset;
}

function statusColor(s) {
  if (s === 'completed') return C.green;
  if (s === 'in_progress') return C.yellow;
  return C.dim;
}

async function analyzeFile(filePath) {
  let writes = 0;
  let totalTasks = 0;
  let completed = 0;
  let inProgress = 0;
  let pending = 0;
  let maxTasksInWrite = 0;
  let sessionTasks = 0;

  const rl = createInterface({
    input: createReadStream(filePath),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line || !line.includes('"TodoWrite"')) continue;

    let data;
    try { data = JSON.parse(line); } catch { continue; }

    const content = data?.message?.content;
    if (!Array.isArray(content)) continue;

    for (const block of content) {
      if (block?.type !== 'tool_use' || block?.name !== 'TodoWrite') continue;
      const todos = block?.input?.todos;
      if (!Array.isArray(todos)) continue;

      writes++;
      const n = todos.length;
      totalTasks += n;
      sessionTasks += n;
      if (n > maxTasksInWrite) maxTasksInWrite = n;

      for (const t of todos) {
        const s = t?.status ?? 'pending';
        if (s === 'completed') completed++;
        else if (s === 'in_progress') inProgress++;
        else pending++;
      }
    }
  }

  return { writes, totalTasks, completed, inProgress, pending, maxTasksInWrite, sessionTasks };
}

async function scan() {
  const projectsDir = join(homedir(), '.claude', 'projects');
  let projectDirs;
  try { projectDirs = await readdir(projectsDir); } catch { return null; }

  const tasks = [];
  for (const pd of projectDirs) {
    const pp = join(projectsDir, pd);
    const ps = await stat(pp).catch(() => null);
    if (!ps?.isDirectory()) continue;
    const files = await readdir(pp).catch(() => []);
    for (const f of files) {
      if (f.endsWith('.jsonl')) tasks.push(join(pp, f));
    }
    for (const f of files) {
      const sp = join(pp, f, 'subagents');
      const ss = await stat(sp).catch(() => null);
      if (!ss?.isDirectory()) continue;
      const sfs = await readdir(sp).catch(() => []);
      for (const sf of sfs) {
        if (sf.endsWith('.jsonl')) tasks.push(join(sp, sf));
      }
    }
  }

  let globalWrites = 0;
  let globalTasks = 0;
  let globalCompleted = 0;
  let globalInProgress = 0;
  let globalPending = 0;
  let globalMaxWrite = 0;
  let globalMaxSession = 0;
  let sessionsWithTodo = 0;
  const sessionSizes = [];

  for (let i = 0; i < tasks.length; i += CONCURRENCY) {
    const batch = tasks.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map(async p => {
      const st = await stat(p).catch(() => null);
      if (!st || st.size < 100) return null;
      return analyzeFile(p).catch(() => null);
    }));

    for (const r of results) {
      if (!r || r.writes === 0) continue;
      sessionsWithTodo++;
      globalWrites += r.writes;
      globalTasks += r.totalTasks;
      globalCompleted += r.completed;
      globalInProgress += r.inProgress;
      globalPending += r.pending;
      if (r.maxTasksInWrite > globalMaxWrite) globalMaxWrite = r.maxTasksInWrite;
      if (r.sessionTasks > globalMaxSession) globalMaxSession = r.sessionTasks;
      sessionSizes.push(r.writes); // writes per session
    }
  }

  // Session distribution
  const sessionBuckets = { '1': 0, '2-5': 0, '6-20': 0, '21+': 0 };
  for (const s of sessionSizes) {
    if (s === 1) sessionBuckets['1']++;
    else if (s <= 5) sessionBuckets['2-5']++;
    else if (s <= 20) sessionBuckets['6-20']++;
    else sessionBuckets['21+']++;
  }

  return {
    totalWrites: globalWrites,
    totalTasks: globalTasks,
    completed: globalCompleted,
    inProgress: globalInProgress,
    pending: globalPending,
    maxTasksInWrite: globalMaxWrite,
    maxSessionTasks: globalMaxSession,
    sessionsWithTodo,
    avgTasksPerWrite: globalTasks / globalWrites || 0,
    completionRate: globalTasks > 0 ? globalCompleted / globalTasks * 100 : 0,
    sessionBuckets,
  };
}

const jsonMode = process.argv.includes('--json');

if (!jsonMode) process.stdout.write(`  ${C.dim}Scanning TodoWrite calls...${C.reset}\r`);

const data = await scan();
if (!data) {
  console.error('Could not read ~/.claude/projects/');
  process.exit(1);
}

const {
  totalWrites, totalTasks, completed, inProgress, pending,
  maxTasksInWrite, maxSessionTasks, sessionsWithTodo,
  avgTasksPerWrite, completionRate, sessionBuckets,
} = data;

if (jsonMode) {
  console.log(JSON.stringify({
    version: '1.0.0',
    totalTodoWrites: totalWrites,
    totalTasks,
    completionRate: +completionRate.toFixed(1),
    byStatus: { completed, inProgress, pending },
    avgTasksPerWrite: +avgTasksPerWrite.toFixed(1),
    maxTasksInSingleWrite: maxTasksInWrite,
    maxTasksInSession: maxSessionTasks,
    sessionsWithTodo,
    sessionBuckets,
  }, null, 2));
  process.exit(0);
}

// ── Display ──────────────────────────────────────────────────────

console.log(`\n  ${C.bold}${C.cyan}cc-todo — Task Management${C.reset}`);
console.log(`  ${'═'.repeat(40)}`);

// Overview
console.log(`\n  ${C.bold}▸ Overview${C.reset}`);
console.log(`    TodoWrite calls:    ${C.bold}${totalWrites.toLocaleString()}${C.reset}`);
console.log(`    Total tasks:        ${C.bold}${totalTasks.toLocaleString()}${C.reset}`);
console.log(`    Completion rate:    ${C.green}${C.bold}${completionRate.toFixed(1)}%${C.reset}`);
console.log(`    Avg tasks/write:    ${C.dim}${avgTasksPerWrite.toFixed(1)}${C.reset}`);
console.log(`    Max tasks in write: ${C.dim}${maxTasksInWrite}${C.reset}`);
console.log(`    Max session total:  ${C.yellow}${C.bold}${maxSessionTasks.toLocaleString()}${C.reset}`);
console.log(`    Sessions with todo: ${C.dim}${sessionsWithTodo.toLocaleString()}${C.reset}`);

// Status breakdown
console.log(`\n  ${C.bold}▸ Task status breakdown${C.reset}`);
const statusTotal = completed + inProgress + pending;
const statuses = [
  { label: 'Completed    ✓', count: completed, color: C.green },
  { label: 'In progress  ◎', count: inProgress, color: C.yellow },
  { label: 'Pending      ○', count: pending, color: C.dim },
];
const maxStatus = Math.max(completed, inProgress, pending);
for (const { label, count, color } of statuses) {
  const pct = count / statusTotal * 100;
  const b = bar(count / maxStatus, 16, color);
  console.log(`    ${color}${label}${C.reset}  ${b}  ${C.dim}${pct.toFixed(1)}%  (${count.toLocaleString()})${C.reset}`);
}

// Session distribution
console.log(`\n  ${C.bold}▸ TodoWrite calls per session${C.reset}`);
const bucketEntries = [
  ['1 write', sessionBuckets['1'], C.dim],
  ['2-5 writes', sessionBuckets['2-5'], C.blue],
  ['6-20 writes', sessionBuckets['6-20'], C.cyan],
  ['21+ writes', sessionBuckets['21+'], C.yellow],
];
const maxBucket = Math.max(...bucketEntries.map(e => e[1]));
for (const [label, count, color] of bucketEntries) {
  const pct = sessionsWithTodo > 0 ? count / sessionsWithTodo * 100 : 0;
  const b = bar(count / (maxBucket || 1), 14, color);
  console.log(`    ${color}${label.padEnd(12)}${C.reset}  ${b}  ${C.dim}${pct.toFixed(1)}%${C.reset}`);
}

// Insights
console.log(`\n  ${C.bold}▸ Insights${C.reset}`);
const unfinished = inProgress + pending;
const unfinishedPct = (unfinished / totalTasks * 100).toFixed(1);
console.log(`    ${C.dim}${completionRate.toFixed(1)}% of ${totalTasks.toLocaleString()} tasks were marked done.${C.reset}`);
console.log(`    ${C.dim}${unfinishedPct}% (${unfinished.toLocaleString()} tasks) remain open or in-flight.${C.reset}`);
if (maxSessionTasks > 100) {
  console.log(`    ${C.yellow}Longest session tracked ${maxSessionTasks.toLocaleString()} task snapshots — heavy planner.${C.reset}`);
}

console.log();
console.log(`  ${C.dim}─── Share ───${C.reset}`);
console.log(`  ${C.dim}${totalTasks.toLocaleString()} tasks across ${totalWrites.toLocaleString()} todo lists. ${completionRate.toFixed(1)}% completion rate.`);
console.log(`  ${C.dim}Avg ${avgTasksPerWrite.toFixed(1)} tasks per list. #ClaudeCode${C.reset}`);
console.log();
