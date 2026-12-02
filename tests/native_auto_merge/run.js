// native-auto-merge behaviour tests (#11): extracts the github-script body from .github/workflows/native-auto-merge.yml
// (tests/milestone/extract.py) and runs it against a mock client. Run: node tests/native_auto_merge/run.js (needs python + pyyaml).
// WF=<path> runs the same cases against another copy of the workflow (used to prove the cases fail on a broken copy).
const { execFileSync } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const wfPath = process.env.WF || path.join(root, '.github/workflows/native-auto-merge.yml');
const script = JSON.parse(execFileSync(process.env.PYTHON || 'python', [path.join(root, 'tests/milestone/extract.py'), wfPath, '0']).toString());
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

function basePr(over = {}) {
  return Object.assign({
    number: 7, node_id: 'PR_7', state: 'open', draft: false, changed_files: 1, auto_merge: null,
    base: { ref: 'dev', repo: { full_name: 'o/r' } }, head: { sha: SHA, repo: { full_name: 'o/r' } }, labels: [],
  }, over);
}

async function run(state) {
  const calls = [];
  const reads = state.reads || [state.pr];
  let n = 0;
  const github = {
    paginate: async (fn, args) => { calls.push(['listFiles', args]); if (state.filesError) { const e = new Error('files denied'); e.status = state.filesError; throw e; } return state.files || [{ filename: 'src/app.js' }]; },
    rest: {
      pulls: {
        listFiles: () => {},
        get: async (a) => { calls.push(['get', a]); if (state.readError) { const e = new Error('nf'); e.status = state.readError; throw e; } const r = reads[Math.min(n, reads.length - 1)]; n++; return { data: JSON.parse(JSON.stringify(r)) }; },
        merge: async (a) => { calls.push(['merge', a]); if (state.mergeError) { const e = new Error('merge refused'); e.status = 405; throw e; } return { data: { merged: true } }; },
      },
    },
    graphql: async (q, v) => {
      const kind = /enablePullRequestAutoMerge/.test(q) ? 'enable' : /disablePullRequestAutoMerge/.test(q) ? 'disable' : 'other';
      calls.push([kind, v]);
      if (kind === 'enable' && state.enableError) throw new Error(state.enableError);
      return {};
    },
  };
  const out = { failed: null, notices: [] };
  const core = { setOutput: (k, v) => { out[k] = v; }, setFailed: (m) => { out.failed = m; }, notice: (m) => out.notices.push(m), info: () => {}, warning: () => {} };
  const payload = state.payload !== undefined ? state.payload : { pull_request: { number: 7 } };
  const context = { repo: { owner: 'o', repo: 'r' }, payload };
  process.env.MERGE_METHOD = state.method === undefined ? 'MERGE' : state.method;
  process.env.HOLD_LABELS = state.hold || '';
  process.env.HIGH_PATHS = state.high || '';
  process.env.MERGE_WHEN_CLEAN = state.clean === undefined ? 'true' : state.clean;
  await new AsyncFunction('github', 'context', 'core', 'process', script)(github, context, core, process);
  return { out, calls, kinds: calls.map((c) => c[0]) };
}

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
const HIGH = JSON.stringify({ contains: ['auth', '/.github/'], globs: ['**/*.sql'] });

(async () => {
  let r;
  // happy path
  r = await run({ pr: basePr() });
  ok(r.out.result === 'enabled' && !r.out.failed, 'dev PR, no labels: enabled');
  const en = r.calls.find((c) => c[0] === 'enable');
  ok(en && en[1].m === 'MERGE' && en[1].h === SHA && en[1].id === 'PR_7', 'enable pins method, head sha and node id');
  ok(!r.kinds.includes('merge'), 'enable never merges directly');
  r = await run({ pr: basePr(), method: 'squash' });
  ok(r.calls.find((c) => c[0] === 'enable')[1].m === 'SQUASH', 'merge method normalised to upper case');

  // base
  for (const b of ['main', 'staging', 'release', 'dev-feat/x', 'Dev', 'dev ']) {
    r = await run({ pr: basePr({ base: { ref: b, repo: { full_name: 'o/r' } } }) });
    ok(r.out.result === 'off' && !r.kinds.includes('enable'), 'base ' + JSON.stringify(b) + ' never enabled');
  }
  r = await run({ pr: basePr({ base: { ref: 'main', repo: { full_name: 'o/r' } }, auto_merge: { merge_method: 'merge' } }) });
  ok(r.out.result === 'disabled' && r.kinds.includes('disable'), 'base main with auto-merge on: turned off');
  r = await run({ pr: basePr({ base: { repo: { full_name: 'o/r' } } }) });
  ok(r.out.failed && /no base branch/.test(r.out.failed) && !r.kinds.includes('enable'), 'missing base: failed, not enabled');
  r = await run({ pr: basePr({ base: { repo: { full_name: 'o/r' } }, auto_merge: { merge_method: 'merge' } }) });
  ok(r.out.failed && r.kinds.includes('disable'), 'missing base with auto-merge on: failed AND turned off');
  r = await run({ pr: basePr({ base: undefined }) });
  ok(r.out.failed && !r.kinds.includes('enable'), 'base object missing: failed');

  // forks / head repo
  r = await run({ pr: basePr({ head: { sha: SHA, repo: { full_name: 'evil/r' } } }) });
  ok(r.out.result === 'off' && /fork/.test(r.out.notices.join()), 'fork PR refused');
  r = await run({ pr: basePr({ head: { sha: SHA, repo: null } }) });
  ok(r.out.result === 'off' && /deleted fork/.test(r.out.notices.join()), 'deleted head repo refused');
  r = await run({ pr: basePr({ head: { sha: SHA, repo: { full_name: 'O/R' } } }) });
  ok(r.out.result === 'enabled', 'same repo in other case is not a fork');

  // draft
  r = await run({ pr: basePr({ draft: true }) });
  ok(r.out.result === 'off' && !r.kinds.includes('enable'), 'draft not enabled');
  r = await run({ pr: basePr({ draft: true, auto_merge: { merge_method: 'merge' } }) });
  ok(r.out.result === 'disabled', 'converted to draft: turned off');
  r = await run({ pr: basePr({ draft: undefined }) });
  ok(r.out.failed && !r.kinds.includes('enable'), 'draft flag missing: failed');

  // labels
  for (const l of ['hold', 'HOLD', 'do-not-merge', 'do-not-merge-yet', 'status/hold', 'status/blocked', 'status/needs-kim', 'review:human-required', 'blocker:dev-isolation', ' hold ']) {
    r = await run({ pr: basePr({ labels: [{ name: 'P2' }, { name: l }] }) });
    ok(r.out.result === 'off' && !r.kinds.includes('enable'), 'hold label ' + JSON.stringify(l) + ' blocks');
  }
  r = await run({ pr: basePr({ labels: [{ name: 'hold' }], auto_merge: { merge_method: 'merge' } }) });
  ok(r.out.result === 'disabled' && r.kinds.includes('disable'), 'hold label added after enable: turned off');
  r = await run({ pr: basePr({ labels: [{ name: 'wip' }] }), hold: 'WIP, other' });
  ok(r.out.result === 'off', 'caller hold label (case-insensitive) blocks');
  r = await run({ pr: basePr({ labels: [{ name: 'holder' }, { name: 'type/feature' }, { name: 'household' }] }) });
  ok(r.out.result === 'enabled', 'label text containing "hold" is not a hold label');
  r = await run({ pr: basePr({ labels: [] }) });
  ok(r.out.result === 'enabled', 'empty label list: enabled');
  r = await run({ pr: basePr({ labels: undefined }) });
  ok(r.out.failed && /label list missing/.test(r.out.failed) && !r.kinds.includes('enable'), 'label list missing: failed');
  r = await run({ pr: basePr({ labels: [{}] }) });
  ok(r.out.failed && !r.kinds.includes('enable'), 'label without a name: failed');

  // state / payload / config
  r = await run({ pr: basePr({ state: 'closed' }) });
  ok(r.out.result === 'none' && r.kinds.every((k) => k === 'get'), 'closed PR: nothing done');
  r = await run({ pr: basePr(), payload: {} });
  ok(r.out.failed && r.kinds.length === 0, 'no PR in payload: failed, no API call');
  r = await run({ pr: basePr(), payload: { pull_request: { number: '7' } } });
  ok(r.out.failed && r.kinds.length === 0, 'non-integer PR number: failed');
  r = await run({ pr: basePr(), readError: 404 });
  ok(r.out.failed && !r.kinds.includes('enable'), 'unreadable PR: failed');
  r = await run({ pr: basePr(), method: 'fast-forward' });
  ok(r.out.failed && r.kinds.length === 0, 'bad merge method: failed');
  r = await run({ pr: basePr(), method: '' });
  ok(r.out.failed && r.kinds.length === 0, 'empty merge method: failed');
  r = await run({ pr: basePr({ head: { sha: 'abc', repo: { full_name: 'o/r' } } }) });
  ok(r.out.failed && !r.kinds.includes('enable'), 'bad head sha: failed');
  r = await run({ pr: basePr({ auto_merge: { merge_method: 'merge' } }) });
  ok(r.out.result === 'already-on' && !r.kinds.includes('enable'), 'already on with the same method: no call');
  r = await run({ pr: basePr({ auto_merge: { merge_method: 'squash' } }) });
  ok(r.out.result === 'enabled', 'on with another method: re-enabled with the configured one');

  // HIGH paths
  r = await run({ pr: basePr(), high: HIGH, files: [{ filename: 'src/auth/login.js' }] });
  ok(r.out.result === 'off' && /HIGH path/.test(r.out.notices.join()), 'HIGH contains term blocks');
  r = await run({ pr: basePr({ changed_files: 2 }), high: HIGH, files: [{ filename: 'a.md' }, { filename: 'db/x.SQL' }] });
  ok(r.out.result === 'off', 'HIGH glob blocks (case-insensitive)');
  r = await run({ pr: basePr(), high: HIGH, files: [{ filename: '.github/workflows/ci.yml' }] });
  ok(r.out.result === 'off', 'root-level .github path matched through the leading slash');
  r = await run({ pr: basePr(), high: HIGH, files: [{ filename: 'src/new.js', previous_filename: 'src/auth.js' }] });
  ok(r.out.result === 'off', 'rename away from a HIGH path blocks');
  r = await run({ pr: basePr(), high: HIGH, files: [{ filename: 'src/app.js' }] });
  ok(r.out.result === 'enabled', 'no HIGH path: enabled');
  r = await run({ pr: basePr({ changed_files: 3 }), high: HIGH, files: [{ filename: 'src/app.js' }] });
  ok(r.out.result === 'off' && /incomplete/.test(r.out.notices.join()), 'short file list counts as HIGH');
  r = await run({ pr: basePr({ changed_files: undefined }), high: HIGH });
  ok(r.out.result === 'off', 'unknown changed file count counts as HIGH');
  r = await run({ pr: basePr({ changed_files: 3000 }), high: HIGH });
  ok(r.out.result === 'off', '3000+ files counts as HIGH');
  r = await run({ pr: basePr(), high: HIGH, filesError: 403 });
  ok(r.out.result === 'off' && /unreadable/.test(r.out.notices.join()), 'file list error counts as HIGH');
  r = await run({ pr: basePr(), high: HIGH, files: [{}] });
  ok(r.out.result === 'off', 'nameless file counts as HIGH');
  r = await run({ pr: basePr(), high: '{not json' });
  ok(r.out.failed && r.kinds.length === 0, 'malformed high-paths: failed');
  r = await run({ pr: basePr(), high: '{}' });
  ok(r.out.failed && r.kinds.length === 0, 'empty high-paths object: failed (a rule that matches nothing is a typo)');
  r = await run({ pr: basePr(), high: '{"contains":"auth"}' });
  ok(r.out.failed, 'high-paths contains not a list: failed');
  r = await run({ pr: basePr() });
  ok(!r.kinds.includes('listFiles'), 'no high-paths: file list not read');

  // GitHub refuses: already mergeable / unstable / other
  r = await run({ pr: basePr(), enableError: 'Pull request Pull request is in clean status' });
  const m = r.calls.find((c) => c[0] === 'merge');
  ok(r.out.result === 'merged-clean' && m && m[1].sha === SHA && m[1].merge_method === 'merge', 'clean: re-read and merged with the head sha pinned');
  ok(r.kinds.filter((k) => k === 'get').length === 2, 'clean: PR read twice before the merge');
  r = await run({ pr: basePr(), enableError: 'Pull request is in clean status', clean: 'false' });
  ok(r.out.result === 'clean-not-merged' && !r.kinds.includes('merge') && !r.out.failed, 'clean + merge-when-clean off: explicit state, no merge');
  r = await run({ reads: [basePr(), basePr({ head: { sha: SHA2, repo: { full_name: 'o/r' } } })], enableError: 'Pull request is in clean status' });
  ok(r.out.result === 'changed' && !r.kinds.includes('merge'), 'clean but head moved before the merge: not merged');
  r = await run({ reads: [basePr(), basePr({ labels: [{ name: 'hold' }] })], enableError: 'Pull request is in clean status' });
  ok(r.out.result === 'changed' && !r.kinds.includes('merge'), 'clean but hold label added before the merge: not merged');
  r = await run({ reads: [basePr(), basePr({ base: { ref: 'main', repo: { full_name: 'o/r' } } })], enableError: 'Pull request is in clean status' });
  ok(r.out.result === 'changed' && !r.kinds.includes('merge'), 'clean but base moved to main before the merge: not merged');
  r = await run({ pr: basePr(), enableError: 'Pull request is in clean status', mergeError: true });
  ok(r.out.failed && r.out.result === 'error', 'clean merge refused: failed');
  r = await run({ pr: basePr(), enableError: 'Pull request is in unstable status' });
  ok(r.out.result === 'unstable-waiting' && !r.kinds.includes('merge') && !r.out.failed, 'unstable: nothing merged');
  r = await run({ pr: basePr(), enableError: 'Auto merge is not allowed for this repository' });
  ok(r.out.failed && r.out.result === 'error' && !r.kinds.includes('merge'), 'other enable error: failed');

  console.log(`native-auto-merge: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
