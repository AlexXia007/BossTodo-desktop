import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync(new URL('../docs/upstream.json', import.meta.url), 'utf8'));
if (!/^[a-zA-Z0-9_.-]+[/][a-zA-Z0-9_.-]+$/.test(config.repository)
    || !/^[a-f0-9]{40}$/.test(config.reviewedCommit)) throw new Error('Invalid upstream configuration');
try {
  const response = await fetch(`https://api.github.com/repos/${config.repository}/commits/${encodeURIComponent(config.branch)}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BossTodo-upstream-check' },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  const latest = await response.json();
  if (!/^[a-f0-9]{40}$/.test(latest.sha || '')) throw new Error('Invalid upstream response');
  console.log(JSON.stringify({ repository: config.repository, reviewedCommit: config.reviewedCommit,
    latestCommit: latest.sha, changed: latest.sha !== config.reviewedCommit,
    compareUrl: `https://github.com/${config.repository}/compare/${config.reviewedCommit}...${latest.sha}` }, null, 2));
} catch (error) {
  console.error(`Upstream check failed: ${error.message}`);
  process.exitCode = 1;
}
