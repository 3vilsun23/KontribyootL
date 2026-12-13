document.documentElement.classList.add('js');
const root = document.getElementById('root');
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
};

const ERRORS = {
  taken: 'Someone claimed this opportunity a moment before you. It may open again if their window lapses.',
  closed: 'This opportunity is no longer open.',
  young: 'Your GitHub account is too new to claim an opportunity. Try again in a few days.',
  state: 'The sign-in could not be verified. Please start again from the homepage.',
  oauth: 'GitHub did not complete the sign-in. Please try again.',
};

function countdown(el, until) {
  const tick = () => {
    const s = Math.max(0, Math.floor((until - Date.now()) / 1000));
    el.textContent = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
    if (s === 0) clearInterval(t);
  };
  const t = setInterval(tick, 1000);
  tick();
}

function signedOut() {
  root.replaceChildren(
    h('h2', {}, 'Your reservation'),
    h('p', { class: 'prose' }, 'Sign in with GitHub to see the opportunity you hold. To claim a new one, start from the homepage.'),
    h('a', { class: 'btn', href: '/api/auth/login' }, 'Sign in with GitHub')
  );
}

function steps(repo, claim) {
  const id = claim.id;
  const sample = JSON.stringify({ contribution_id: id, title: 'Name of your contribution', description: 'One or two sentences about what it is.' }, null, 2);
  return h('ol', { class: 'steps' },
    h('li', {}, 'Fork ', h('a', { href: `https://github.com/${repo}`, rel: 'noopener' }, repo), ' on GitHub.'),
    h('li', {}, 'In your fork, create the folder ', h('code', {}, `public/c/${id}/`), ' with an ', h('code', {}, 'index.html'), ' as the entry point. Use relative paths for everything else it needs.'),
    h('li', {}, 'Add ', h('code', {}, `public/c/${id}/contribution.json`), ':', h('pre', {}, sample)),
    h('li', {}, 'Open a pull request from your fork to the main branch. Change only your own folder: a request that touches anything else is closed automatically.'),
    h('li', {}, 'Automatic checks confirm the pull request comes from you, with this ID, inside your window. The maker then reviews it by hand.')
  );
}

function view(data) {
  const active = data.claims.find((c) => c.status === 'reserved' || c.status === 'submitted');
  const out = [
    h('div', { class: 'who-bar' },
      h('img', { src: data.user.avatar, alt: '', width: 35, height: 35 }),
      h('span', {}, `Signed in as @${data.user.login}`),
      h('button', { class: 'btn plain', onclick: async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/'; } }, 'Sign out'))
  ];
  if (!active) {
    out.push(h('h2', {}, 'No active reservation'), h('p', { class: 'prose' }, 'You are not holding an opportunity right now.'), h('a', { class: 'btn', href: '/' }, 'See what is open'));
  } else {
    const idBtn = h('button', { class: 'btn plain', onclick: () => { navigator.clipboard?.writeText(active.id); idBtn.textContent = 'Copied'; } }, 'Copy');
    out.push(h('h2', {}, active.opportunity_title), h('p', { class: 'prose' }, active.opportunity_brief));
    if (active.status === 'reserved') {
      const t = h('div', { class: 'timer' });
      out.push(h('p', { class: 'quiet' }, 'Time left to open your pull request'), t);
      countdown(t, active.expires_at);
    } else {
      out.push(h('div', { class: 'notice' }, 'Your pull request is verified and waiting for the maker\u2019s review. ',
        active.pr_url ? h('a', { href: active.pr_url, rel: 'noopener' }, 'View it on GitHub') : null));
    }
    out.push(
      h('p', { class: 'quiet' }, 'Your contribution ID'),
      h('div', { class: 'idbox' }, h('code', {}, active.id), idBtn),
      h('p', { class: 'quiet' }, active.hall_consent ? 'You agreed to be named in the Hall of Fame if accepted.' : 'You chose not to be named in the Hall of Fame.'),
      steps(data.repo, active),
      h('div', { class: 'notice' }, 'Good to know: your contribution runs in a sealed room. Scripts, forms, audio and canvas work, but it cannot read the site\u2019s cookies or reach its API, and browser storage such as localStorage is unavailable.')
    );
  }
  const past = data.claims.filter((c) => c !== active);
  if (past.length) {
    out.push(h('h2', {}, 'Earlier'), h('ul', { class: 'layers' }, past.map((c) => h('li', {}, c.opportunity_title, h('p', {}, `${c.id} · ${c.status}`)))));
  }
  root.replaceChildren(...out);
}

(async function () {
  const err = new URLSearchParams(location.search).get('error');
  const banner = err ? h('div', { class: 'notice' }, ERRORS[err] || 'Something went wrong.') : null;
  try {
    const r = await fetch('/api/me');
    if (r.status === 401) signedOut(); else view(await r.json());
  } catch {
    root.replaceChildren(h('p', { class: 'quiet' }, 'The site could not be reached. Try again in a moment.'));
  }
  if (banner) root.prepend(banner);
})();
