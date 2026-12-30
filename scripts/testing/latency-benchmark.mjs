#!/usr/bin/env node
/**
 * Zero-dependency latency benchmark for the Phase 0 baseline.
 * Measures sequential GET requests and parses Server-Timing fields
 * (auth, db, db_calls, work, total, cache) from each response.
 *
 * Example:
 *   node scripts/testing/latency-benchmark.mjs \
 *     --base http://localhost:3000 \
 *     --cookie "sb-<ref>-auth-token=<session>" \
 *     --token "<supabase-access-token-or-extension-credential>" \
 *     --iterations 30 --warmup 5 --out test-results/latency
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const ENDPOINTS = [
  { path: '/api/submissions', auth: 'cookie' },
  { path: '/api/outside-jobs', auth: 'cookie' },
  { path: '/api/candidates', auth: 'cookie' },
  { path: '/api/v1/me/autofill-profile', auth: 'bearer' },
];

const METRICS = ['client_ms', 'auth', 'db', 'work', 'total'];

function parseArgs(argv) {
  const options = {
    base: 'http://localhost:3000',
    cookie: '',
    token: '',
    iterations: 30,
    warmup: 5,
    out: 'test-results/latency',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    let value;
    if (eq !== -1) {
      value = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        value = next;
        i++;
      }
    }
    if (value === undefined) {
      console.warn(`Warning: ignoring flag --${name} without a value.`);
      continue;
    }
    if (name === 'base') options.base = value;
    else if (name === 'cookie') options.cookie = value;
    else if (name === 'token') options.token = value;
    else if (name === 'out') options.out = value;
    else if (name === 'iterations' || name === 'warmup') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        console.warn(`Warning: invalid --${name} value "${value}", using default.`);
      } else {
        options[name] = parsed;
      }
    } else {
      console.warn(`Warning: ignoring unknown flag --${name}.`);
    }
  }

  options.base = options.base.replace(/\/+$/, '');
  return options;
}

/** Split a header on a delimiter while ignoring delimiters inside quoted strings. */
function splitOutsideQuotes(text, delimiter) {
  const parts = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function emptyServerTiming() {
  return { auth: null, db: null, db_calls: null, work: null, total: null, cache: null };
}

/**
 * Parse a Server-Timing header into numeric dur fields and string desc fields.
 * Malformed entries are ignored. Commas inside quoted descriptions are safe.
 */
function parseServerTiming(header) {
  const timing = emptyServerTiming();
  const extra = {};
  if (!header) return { timing, extra };

  for (const rawEntry of splitOutsideQuotes(header, ',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const segments = splitOutsideQuotes(entry, ';');
    const name = segments[0].trim();
    if (!name || !/^[A-Za-z0-9_-]+$/.test(name)) continue;

    let dur;
    let desc;
    for (const segment of segments.slice(1)) {
      const trimmed = segment.trim();
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim().toLowerCase();
      let value = trimmed.slice(eq + 1).trim();
      if (key === 'dur') {
        if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
          value = value.slice(1, -1);
        }
        const parsed = Number(value);
        if (value !== '' && Number.isFinite(parsed)) dur = parsed;
      } else if (key === 'desc') {
        if (value.startsWith('"')) {
          if (!value.endsWith('"') || value.length < 2) continue;
          value = value.slice(1, -1);
        }
        desc = value.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }

    if (dur === undefined && desc === undefined) continue;

    if (name === 'auth' || name === 'db' || name === 'work' || name === 'total') {
      if (dur !== undefined) timing[name] = dur;
    } else if (name === 'db_calls' || name === 'cache') {
      if (desc !== undefined) timing[name] = desc;
    } else {
      extra[name] = { dur: dur ?? null, desc: desc ?? null };
    }
  }

  return { timing, extra };
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Nearest-rank percentile on a sorted ascending array. */
function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

function computeStats(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return { n: 0, min: null, p50: null, p95: null, max: null };
  return {
    n: sorted.length,
    min: round(sorted[0]),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1]),
  };
}

async function measureOnce(url, headers) {
  const startedAt = performance.now();
  let status = null;
  let serverTimingHeader = null;
  let error = null;

  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(30000)
        : undefined;
    const response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });
    status = response.status;
    serverTimingHeader = response.headers.get('server-timing');
    // Consume the body so client_ms covers the full response and connections are reused.
    await response.arrayBuffer();
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  const clientMs = round(performance.now() - startedAt);
  const { timing, extra } = parseServerTiming(serverTimingHeader);
  const sample = {
    client_ms: clientMs,
    status,
    server_timing: timing,
  };
  if (Object.keys(extra).length > 0) sample.extra_timing = extra;
  if (serverTimingHeader) sample.server_timing_header = serverTimingHeader;
  if (error) sample.error = error;
  return sample;
}

function buildHeaders(authMode, options) {
  const headers = { Accept: 'application/json' };
  if (authMode === 'cookie') headers.Cookie = options.cookie;
  else headers.Authorization = `Bearer ${options.token}`;
  return headers;
}

function formatCell(value, width, align = 'right') {
  const text = value === null || value === undefined ? '-' : String(value);
  return align === 'right' ? text.padStart(width) : text.padEnd(width);
}

function printTable(results, skipped) {
  const endpointWidth = Math.max(
    'Endpoint'.length,
    ...results.map((result) => result.endpoint.length)
  );
  const metricWidth = 9;
  const numberWidth = 9;
  const header = [
    'Endpoint'.padEnd(endpointWidth),
    'Metric'.padEnd(metricWidth),
    formatCell('n', 4),
    formatCell('min', numberWidth),
    formatCell('p50', numberWidth),
    formatCell('p95', numberWidth),
    formatCell('max', numberWidth),
  ].join('  ');
  const rule = '-'.repeat(header.length);
  console.log(`\n${header}`);
  console.log(rule);

  for (const result of results) {
    METRICS.forEach((metric, index) => {
      const stats = result.stats[metric];
      const row = [
        (index === 0 ? result.endpoint : '').padEnd(endpointWidth),
        metric.padEnd(metricWidth),
        formatCell(stats.n, 4),
        formatCell(stats.min === null ? null : stats.min.toFixed(2), numberWidth),
        formatCell(stats.p50 === null ? null : stats.p50.toFixed(2), numberWidth),
        formatCell(stats.p95 === null ? null : stats.p95.toFixed(2), numberWidth),
        formatCell(stats.max === null ? null : stats.max.toFixed(2), numberWidth),
      ].join('  ');
      console.log(row);
    });
  }

  if (skipped.length > 0) {
    console.log('\nSkipped endpoints:');
    for (const item of skipped) console.log(`  - ${item.endpoint}: ${item.reason}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  console.log(
    `Latency benchmark: base=${options.base} iterations=${options.iterations} warmup=${options.warmup}`
  );

  const results = [];
  const skipped = [];

  for (const endpoint of ENDPOINTS) {
    if (endpoint.auth === 'cookie' && !options.cookie) {
      const reason = 'missing --cookie for cookie-authenticated route';
      console.warn(`Warning: skipping ${endpoint.path}: ${reason}`);
      skipped.push({ endpoint: endpoint.path, reason });
      continue;
    }
    if (endpoint.auth === 'bearer' && !options.token) {
      const reason = 'missing --token for bearer-authenticated route';
      console.warn(`Warning: skipping ${endpoint.path}: ${reason}`);
      skipped.push({ endpoint: endpoint.path, reason });
      continue;
    }

    const url = `${options.base}${endpoint.path}`;
    const headers = buildHeaders(endpoint.auth, options);
    console.log(`Measuring ${endpoint.path} (${endpoint.auth} auth)`);

    for (let i = 0; i < options.warmup; i++) {
      await measureOnce(url, headers);
    }

    const samples = [];
    for (let i = 0; i < options.iterations; i++) {
      samples.push(await measureOnce(url, headers));
    }

    const valuesFor = (metric) =>
      samples
        .map((sample) =>
          metric === 'client_ms' ? sample.client_ms : sample.server_timing[metric]
        )
        .filter((value) => typeof value === 'number' && Number.isFinite(value));

    const stats = {};
    for (const metric of METRICS) stats[metric] = computeStats(valuesFor(metric));

    const statusCounts = {};
    for (const sample of samples) {
      const key = sample.status === null ? 'error' : String(sample.status);
      statusCounts[key] = (statusCounts[key] || 0) + 1;
    }

    results.push({
      endpoint: endpoint.path,
      auth: endpoint.auth,
      stats,
      status_counts: statusCounts,
      samples,
    });
  }

  const finishedAt = new Date().toISOString();
  const report = {
    startedAt,
    finishedAt,
    base: options.base,
    iterations: options.iterations,
    warmup: options.warmup,
    endpoints: results,
    skipped,
  };

  const outDir = path.resolve(process.cwd(), options.out);
  await fs.mkdir(outDir, { recursive: true });
  const stamp = startedAt.replace(/[:.]/g, '-');
  const outFile = path.join(outDir, `${stamp}.json`);
  await fs.writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  printTable(results, skipped);

  const summary = {
    startedAt,
    finishedAt,
    base: options.base,
    iterations: options.iterations,
    warmup: options.warmup,
    outFile,
    endpoints: results.map((result) => ({
      endpoint: result.endpoint,
      auth: result.auth,
      status_counts: result.status_counts,
      stats: result.stats,
    })),
    skipped,
  };
  console.log('\nJSON summary:');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nWrote ${outFile}`);
}

main().catch((error) => {
  console.error('Latency benchmark failed:', error);
  process.exitCode = 1;
});
