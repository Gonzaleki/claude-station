// The GitHub pull request of the branch a session is on, asked to "gh". Without it, or
// without its login, there is just no link.
// Claude Code also writes the ones it opens in the transcript, but a session that moves
// on to another issue would keep showing the previous one.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE_MS = 60_000;
const cache = new Map();

// The newest one comes first. An open one wins, in case the branch name was used before.
export function choosePull(list) {
  const own = list.filter((pull) => !pull.isCrossRepository); // Forks can have a branch with the same name.
  const pull = own.find(({ state }) => state === 'OPEN') ?? own[0];
  return pull ? { number: pull.number, url: pull.url, state: pull.isDraft && pull.state === 'OPEN' ? 'DRAFT' : pull.state } : null;
}

async function ask(root, branch) {
  const { stdout } = await run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '10', '--json', 'number,url,state,isDraft,isCrossRepository'], { cwd: root, timeout: 15_000 });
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
    ask(root, branch).then((pull) => { known.pull = pull; }, () => {}); // Offline, the last one is still right.
  }
  return known.pull;
}
