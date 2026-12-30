// The GitHub pull request of the branch a session is on, asked to "gh". Without it, or
// without its login, there is just no link.
// Claude Code also writes the ones it opens in the transcript, but a session that moves
// on to another issue would keep showing the previous one.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE_MS = 60_000;
const cache = new Map();

const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
const RUNNING = ['', 'PENDING', 'EXPECTED', 'STALE'];

// A check that ran more than once is listed once per run: the last one counts. Skipped runs
// don't, or one started by a label would hide the failure of the run that did the work.
export function readChecks(list) {
  const last = new Map();
  for (const check of list) {
    const result = check.conclusion ?? check.state ?? '';
    if (result === 'SKIPPED') continue;
    const name = check.name ?? check.context;
    const key = `${check.workflowName ?? ''}\n${name}`;
    const at = check.startedAt ?? '';
    if (!last.has(key) || at >= last.get(key).at) last.set(key, { name, result, at });
  }
  const checks = [...last.values()];
  const failed = checks.filter(({ result }) => !PASSED.includes(result) && !RUNNING.includes(result)).map(({ name }) => name);
  const running = checks.filter(({ result }) => RUNNING.includes(result)).length;
  const state = failed.length ? 'failed' : running ? 'running' : checks.length ? 'passed' : '';
  return { state, failed, running, total: checks.length };
}

// The newest one comes first. An open one wins, in case the branch name was used before.
export function choosePull(list) {
  const own = list.filter((pull) => !pull.isCrossRepository); // Forks can have a branch with the same name.
  const pull = own.find(({ state }) => state === 'OPEN') ?? own[0];
  if (!pull) return null;
  const link = { number: pull.number, url: pull.url, state: pull.isDraft && pull.state === 'OPEN' ? 'DRAFT' : pull.state };
  // Once merged or closed, nobody has to act on the rest.
  return pull.state !== 'OPEN' ? link : { ...link, checks: readChecks(pull.statusCheckRollup ?? []), conflicts: pull.mergeable === 'CONFLICTING', review: pull.reviewDecision ?? '' };
}

async function ask(root, branch) {
  const { stdout } = await run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '10', '--json', 'number,url,state,isDraft,isCrossRepository,mergeable,reviewDecision,statusCheckRollup'], { cwd: root, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
  return choosePull(JSON.parse(stdout));
}

// Answers with what is known and updates it meanwhile: the list of sessions can't wait for the network.
export function pullOf(root, branch) {
  if (!branch || ['main', 'master'].includes(branch)) return null;
  const key = `${root}\n${branch}`;
  const known = cache.get(key) ?? { at: 0, pull: null };
  if (Date.now() - known.at > CACHE_MS) {
    known.at = Date.now();
    cache.set(key, known);
    ask(root, branch).then((pull) => { known.pull = pull; }, () => {
      // Offline, the link is still right. The rest may not be.
      known.pull = known.pull && { number: known.pull.number, url: known.pull.url, state: known.pull.state };
    });
  }
  return known.pull;
}
