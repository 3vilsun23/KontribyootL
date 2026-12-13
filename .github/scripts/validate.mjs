// Validates a pull request against the Worker's reservations.
// Runs from the BASE branch via pull_request_target. It never checks out or executes PR code.
const { GITHUB_TOKEN, REPO, PR_NUMBER, WORKER_URL, ACTION_SECRET, OWNER_LOGIN } = process.env;
const MARK = '<!-- kontributomy-validator -->';
const MAX_FILES = 60;
const EXT = new Set(['html','htm','css','js','mjs','json','svg','png','jpg','jpeg','gif','webp','ico','txt','md','woff2','mp3','ogg','wav','glb']);

const gh = async (path, { allow404, ...opts } = {}) => {
  const r = await fetch(path.startsWith('http') ? path : `https://api.github.com${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
      'User-Agent': 'kontributomy-validator', 'X-Github-Api-Version': '2022-11-28',
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  if (!r.ok && !(allow404 && r.status === 404)) throw new Error(`GitHub ${r.status} on ${path}`);
  return r;
};
const safe = (s) => String(s).replace(/[^\w.\/-]/g, '?');

async function upsertComment(body) {
  const comments = await (await gh(`/repos/${REPO}/issues/${PR_NUMBER}/comments?per_page=100`)).json();
  const mine = comments.find((c) => c.body?.includes(MARK) && c.user?.type === 'Bot');
  const payload = JSON.stringify({ body: `${MARK}\n${body}` });
  if (mine) await gh(`/repos/${REPO}/issues/comments/${mine.id}`, { method: 'PATCH', body: payload });
  else await gh(`/repos/${REPO}/issues/${PR_NUMBER}/comments`, { method: 'POST', body: payload });
}
const addLabel = (l) => gh(`/repos/${REPO}/issues/${PR_NUMBER}/labels`, { method: 'POST', body: JSON.stringify({ labels: [l] }) });
const dropLabel = (l) => gh(`/repos/${REPO}/issues/${PR_NUMBER}/labels/${encodeURIComponent(l)}`, { method: 'DELETE', allow404: true });

async function main() {
  const pr = await (await gh(`/repos/${REPO}/pulls/${PR_NUMBER}`)).json();
  if (pr.user.login.toLowerCase() === OWNER_LOGIN.toLowerCase()) {
    console.log('Pull request from the owner: protected-path rules do not apply.');
    return;
  }

  const problems = [];
  let fatal = false;
  const flag = (msg, isFatal = false) => { problems.push(msg); fatal ||= isFatal; };

  if (pr.changed_files > MAX_FILES) flag(`Too many files changed (${pr.changed_files}; the limit is ${MAX_FILES}).`, true);
  const files = pr.changed_files <= 100
    ? await (await gh(`/repos/${REPO}/pulls/${PR_NUMBER}/files?per_page=100`)).json() : [];

  const ids = new Set();
  for (const f of files) {
    for (const name of [f.filename, f.previous_filename].filter(Boolean)) {
      const m = /^public\/c\/(hc-[a-z0-9]{10})\/([A-Za-z0-9._\/-]+)$/.exec(name);
      if (!m || name.includes('..') || name.split('/').some((s) => s.startsWith('.'))) {
        flag(`\`${safe(name)}\` is outside your contribution folder. Protected files can only be changed by the owner.`, true);
        continue;
      }
      ids.add(m[1]);
      const ext = name.split('.').pop().toLowerCase();
      if (!EXT.has(ext)) flag(`\`${safe(name)}\` has a file type that is not allowed.`);
    }
  }
  if (ids.size > 1) flag('A pull request may only touch one contribution folder.', true);
  if (ids.size === 0 && !fatal) flag('No files found inside `public/c/<your-contribution-id>/`.', true);

  const id = [...ids][0];
  let title = '', description = '';
  if (id && pr.head.repo) {
    const q = `ref=${pr.head.sha}`;
    const base = `/repos/${pr.head.repo.full_name}/contents/public/c/${id}`;
    const idx = await gh(`${base}/index.html?${q}`, { allow404: true });
    if (!idx.ok) flag('Your folder needs an `index.html` as its entry point.');
    const cj = await gh(`${base}/contribution.json?${q}`, { allow404: true });
    if (!cj.ok) flag('Your folder needs a `contribution.json` file.');
    else {
      try {
        const meta = JSON.parse(Buffer.from((await cj.json()).content, 'base64').toString('utf8'));
        title = typeof meta.title === 'string' ? meta.title.trim() : '';
        description = typeof meta.description === 'string' ? meta.description.trim() : '';
        if (meta.contribution_id !== id) flag('`contribution_id` in contribution.json must match your folder name.');
        if (!title || title.length > 80) flag('`title` in contribution.json must be 1 to 80 characters.');
        if (!description || description.length > 280) flag('`description` in contribution.json must be 1 to 280 characters.');
        if (problems.length) { title = ''; description = ''; }
      } catch { flag('`contribution.json` is not valid JSON.'); }
    }
  } else if (id) flag('The source repository of this pull request is no longer available.', true);

  // Ask the Worker whether this GitHub identity really holds this reservation.
  if (id && !fatal) {
    const res = await fetch(`${WORKER_URL.replace(/\/$/, '')}/api/internal/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ACTION_SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        contribution_id: id, github_id: pr.user.id, login: pr.user.login,
        pr_number: pr.number, pr_url: pr.html_url, title, description,
      }),
    });
    if (!res.ok) throw new Error(`Worker returned ${res.status}`);
    const v = await res.json();
    if (!v.ok) flag(v.reason, v.fatal);
  }

  if (problems.length === 0) {
    await Promise.all([dropLabel('invalid-contribution'), dropLabel('needs-changes')]);
    await addLabel('verified-contribution');
    await upsertComment(`**Verified.** This pull request matches reservation \`${id}\` held by @${pr.user.login}. It now waits for the owner's manual review.`);
    console.log('valid');
    return;
  }

  await dropLabel('verified-contribution');
  const list = problems.map((p) => `- ${p}`).join('\n');
  if (fatal) {
    await addLabel('invalid-contribution');
    await upsertComment(`**This pull request was closed automatically.**\n\n${list}\n\nOpportunities are claimed on the website. Claim one, then open a new pull request that only adds your own folder.`);
    await gh(`/repos/${REPO}/pulls/${PR_NUMBER}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
  } else {
    await addLabel('needs-changes');
    await upsertComment(`**Needs changes before review.**\n\n${list}\n\nPush a fix to this branch and validation will run again.`);
  }
  console.error(problems.join('\n'));
  process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
