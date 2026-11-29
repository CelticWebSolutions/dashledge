// Checks a pull request's title, summary and type, then labels it and reports a
// commit status on its head commit. The PR workflow runs this file from the base
// branch, so a pull request can't change the rules it is checked against.

import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

export const TYPES = {
  feat: { label: 'type: feature', name: 'Feature' },
  fix: { label: 'type: fix', name: 'Fix' },
  docs: { label: 'type: docs', name: 'Docs' },
  refactor: { label: 'type: refactor', name: 'Refactor' },
  perf: { label: 'type: performance', name: 'Performance' },
  test: { label: 'type: tests', name: 'Tests' },
  chore: { label: 'type: chore', name: 'Chore' },
};
export const BREAKING_LABEL = 'breaking change';
export const STATUS_CONTEXT = 'PR title, summary and type';
export const COMMENT_MARKER = '<!-- dashledge-pr-check -->';

const TITLE_MAX = 90;
const SUBJECT_MIN = 10;
const SUMMARY_MIN = 50;
const TESTED_MIN = 20;
const VAGUE = new Set([
  'update', 'updates', 'updated', 'fix', 'fixes', 'fixed', 'change', 'changes',
  'wip', 'misc', 'stuff', 'test', 'tests', 'cleanup', 'clean up', 'minor changes',
  'small fixes', 'some fixes', 'various fixes', 'improvements', 'tweaks',
]);
const TITLE_RE = /^([a-z]+)(?:\(([^)]*)\))?(!)?: (.*)$/;
const SCOPE_RE = /^[a-z0-9][a-z0-9./-]*$/;

const typeList = () => Object.keys(TYPES).join(', ');

export function checkTitle(title) {
  const errors = [];
  const text = (title ?? '').trim();
  const m = TITLE_RE.exec(text);
  if (!m) {
    errors.push(`Write the title as \`type(scope): what changes\`, for example \`fix(spotify): keep the queue after a refresh\`. The type is one of ${typeList()}; the scope is optional.`);
    return { errors };
  }
  const [, type, scope, bang, subject] = m;
  if (!TYPES[type]) errors.push(`\`${type}\` isn't a PR type. Use one of ${typeList()}.`);
  if (scope !== undefined && !SCOPE_RE.test(scope)) errors.push(`Write the scope \`${scope}\` in lowercase letters, digits, \`-\`, \`.\` or \`/\`, such as \`spotify\` or \`settings\`.`);
  if (text.length > TITLE_MAX) errors.push(`Shorten the title to ${TITLE_MAX} characters or fewer (it has ${text.length}). Put the detail in the summary.`);
  const s = subject.trim();
  if (s.length < SUBJECT_MIN || VAGUE.has(s.toLowerCase().replace(/[.!]+$/, ''))) errors.push(`Say what the change does after the colon, in at least ${SUBJECT_MIN} characters. \`${s || '(empty)'}\` doesn't tell a reviewer what changes.`);
  if (/\.$/.test(s)) errors.push('Drop the period at the end of the title.');
  if (/^(wip|draft|do not merge)\b/i.test(s) || /\bwip\b/i.test(s)) errors.push('Take "WIP" out of the title. Open the PR as a draft instead.');
  return { errors, type: TYPES[type] ? type : undefined, breaking: Boolean(bang) };
}

// Splits the body into `## Heading` sections with HTML comments removed.
export function sections(body) {
  const clean = (body ?? '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const out = new Map();
  let current = null;
  for (const line of clean.split('\n')) {
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      current = h[1].trim().toLowerCase();
      out.set(current, '');
    } else if (current) {
      out.set(current, out.get(current) + line + '\n');
    }
  }
  return out;
}

const meaningful = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

export function checkedTypes(typeSection) {
  const found = [];
  for (const line of (typeSection ?? '').split('\n')) {
    const m = /^\s*[-*]\s+\[[xX]\]\s+(.*)$/.exec(line);
    if (!m) continue;
    // Template lines read "- [x] `fix` — Fix: …"; the first backticked word is the type.
    const code = /`([^`]+)`/.exec(m[1]);
    found.push((code ? code[1] : m[1].split(/\s/)[0]).trim().toLowerCase());
  }
  return found;
}

export function checkBody(body) {
  const errors = [];
  const parts = sections(body);
  const summary = meaningful(parts.get('summary'));
  if (!parts.has('summary')) errors.push('Add a `## Summary` section. The PR template has it.');
  else if (summary.length < SUMMARY_MIN) errors.push(`Write the summary in at least ${SUMMARY_MIN} characters: what changes, why, and anything a reviewer should look at first.`);

  const tested = meaningful(parts.get('how it was tested'));
  if (!parts.has('how it was tested')) errors.push('Add a `## How it was tested` section. The PR template has it.');
  else if (tested.length < TESTED_MIN) errors.push('Say how you tested the change under `## How it was tested`: the commands you ran, and what you tried in the app or on the Edge.');

  let type;
  if (!parts.has('type')) {
    errors.push('Add the `## Type` section from the PR template and tick one box.');
  } else {
    const ticked = checkedTypes(parts.get('type'));
    const known = ticked.filter((t) => TYPES[t]);
    if (ticked.length === 0) errors.push('Tick one box under `## Type`.');
    else if (ticked.length > 1) errors.push(`Tick only one box under \`## Type\` (${ticked.length} are ticked). Split the PR if it does more than one kind of change.`);
    else if (known.length === 0) errors.push(`The ticked box under \`## Type\` isn't one of the template's types. Tick one of ${typeList()}.`);
    else type = known[0];
  }
  return { errors, type };
}

export function checkPullRequest({ title, body }) {
  const t = checkTitle(title);
  const b = checkBody(body);
  const errors = [...t.errors, ...b.errors];
  if (t.type && b.type && t.type !== b.type) {
    errors.push(`The title starts with \`${t.type}\`, but the box ticked under \`## Type\` is ${TYPES[b.type].name} (\`${b.type}\`). Make them match.`);
  }
  const type = b.type ?? t.type;
  const labels = [];
  if (type && errors.length === 0) labels.push(TYPES[type].label);
  if (t.breaking && errors.length === 0) labels.push(BREAKING_LABEL);
  return { ok: errors.length === 0, errors, type, breaking: Boolean(t.breaking), labels };
}

export function commentBody(errors, repoUrl) {
  return [
    COMMENT_MARKER,
    '### This pull request needs a few fixes before review',
    '',
    ...errors.map((e) => `- ${e}`),
    '',
    `Edit the title or description and this check runs again. [CONTRIBUTING.md](${repoUrl}/blob/main/CONTRIBUTING.md#pull-requests) explains the format.`,
  ].join('\n');
}

// ---- GitHub side: labels, status and one sticky comment ----

async function api(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 404) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 || res.status === 404 ? null : res.json();
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  const repo = process.env.GITHUB_REPOSITORY;
  const issue = `/repos/${repo}/issues/${pr.number}`;
  const result = checkPullRequest({ title: pr.title, body: pr.body });

  // Labels: keep exactly one type label, and the breaking label only when the title says so.
  const ours = new Set([...Object.values(TYPES).map((t) => t.label), BREAKING_LABEL]);
  const current = (pr.labels ?? []).map((l) => l.name);
  if (result.ok) {
    for (const name of current) {
      if (ours.has(name) && !result.labels.includes(name)) {
        await api('DELETE', `${issue}/labels/${encodeURIComponent(name)}`);
      }
    }
    const missing = result.labels.filter((l) => !current.includes(l));
    if (missing.length) await api('POST', `${issue}/labels`, { labels: missing });
  }

  // One comment that lists what to fix; removed once the PR passes.
  const comments = await api('GET', `${issue}/comments?per_page=100`);
  const mine = (comments ?? []).find((c) => c.user?.type === 'Bot' && c.body?.startsWith(COMMENT_MARKER));
  if (!result.ok) {
    const body = commentBody(result.errors, `${process.env.GITHUB_SERVER_URL}/${repo}`);
    if (mine) { if (mine.body !== body) await api('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, { body }); }
    else await api('POST', `${issue}/comments`, { body });
  } else if (mine) {
    await api('DELETE', `/repos/${repo}/issues/comments/${mine.id}`);
  }

  await api('POST', `/repos/${repo}/statuses/${pr.head.sha}`, {
    state: result.ok ? 'success' : 'failure',
    context: STATUS_CONTEXT,
    description: result.ok
      ? `${TYPES[result.type].name}${result.breaking ? ', breaking' : ''}: title, summary and type look good`
      : `${result.errors.length} thing${result.errors.length === 1 ? '' : 's'} to fix: see the PR comment`,
    target_url: `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`,
  });

  if (result.ok) {
    console.log(`OK: ${result.labels.join(', ')}`);
  } else {
    for (const e of result.errors) console.log(`::error::${e}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exitCode = 1; });
}
