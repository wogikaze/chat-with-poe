const MAX_BYTES = 4 * 1024 * 1024;
const OPERATIONS = ['repository', 'tree', 'file', 'issue', 'issue_comments', 'pull_request', 'pull_files', 'commits', 'commit', 'releases', 'search_issues', 'compare'];
export { OPERATIONS as GITHUB_OPERATIONS };

// Fixed anonymous public GitHub GET endpoints. No model-supplied headers or credentials.
export async function readGithub({ repository, operation, ref = 'HEAD', path = '', number, page = 1, query = '', base,
    start_line = 1, end_line = start_line + 299 }, { fetchImpl = fetch, signal } = {}) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '')) throw new Error('repository must be owner/repo');
    if (!OPERATIONS.includes(operation)) throw new Error('Unsupported operation');
    if (typeof ref !== 'string' || !ref || ref.length > 200) throw new Error('Invalid ref');
    if (typeof path !== 'string' || path.length > 1000 || path.split('/').some(p => p === '..' || p === '.')) throw new Error('Invalid path');
    if (!Number.isInteger(page) || page < 1 || page > 100) throw new Error('page must be 1–100');
    if (!Number.isInteger(start_line) || start_line < 1 || !Number.isInteger(end_line) || end_line < start_line || end_line - start_line >= 500) throw new Error('Read 1–500 source lines per request');
    if (typeof query !== 'string' || query.length > 500) throw new Error('Invalid query');
    if (['issue', 'issue_comments', 'pull_request', 'pull_files'].includes(operation) && (!Number.isInteger(number) || number < 1)) throw new Error('Positive issue/PR number required');
    const root = `https://api.github.com/repos/${repository}`;
    const routes = {
        repository: root,
        tree: `${root}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
        file: `${root}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`,
        issue: `${root}/issues/${number}`,
        issue_comments: `${root}/issues/${number}/comments?per_page=30&page=${page}`,
        pull_request: `${root}/pulls/${number}`,
        pull_files: `${root}/pulls/${number}/files?per_page=30&page=${page}`,
        commits: `${root}/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=20&page=${page}`,
        commit: `${root}/commits/${encodeURIComponent(ref)}`,
        releases: `${root}/releases?per_page=10&page=${page}`,
        search_issues: `https://api.github.com/search/issues?q=${encodeURIComponent(`repo:${repository} ${query}`)}&per_page=20&page=${page}`,
    };
    if (operation === 'compare') {
        if (typeof base !== 'string' || !base || base.length > 200) throw new Error('base ref required for compare');
        routes.compare = `${root}/compare/${encodeURIComponent(base)}...${encodeURIComponent(ref)}`;
    }
    const response = await fetchImpl(routes[operation], {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Poe-Discord-Code-Reader' },
        redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`GitHub HTTP ${response.status}; repository may be private, missing, or rate limited`); }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error('GitHub response exceeds 4 MiB; use a subtree SHA or a smaller endpoint');
        chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const clip = s => typeof s === 'string' ? s.slice(0, 12000) : s;
    const issue = r => ({ number: r.number, title: r.title, state: r.state, url: r.html_url, body: clip(r.body), body_truncated: (r.body?.length || 0) > 12000, user: r.user?.login, updated_at: r.updated_at, comments: r.comments, pull_request: r.pull_request });
    const file = r => ({ path: r.filename, status: r.status, additions: r.additions, deletions: r.deletions, patch: clip(r.patch), patch_truncated: (r.patch?.length || 0) > 12000, note: !r.patch ? 'Patch unavailable; inspect source directly' : undefined });
    const commit = r => ({ sha: r.sha, url: r.html_url, message: clip(r.commit?.message), date: r.commit?.committer?.date });
    if (operation === 'repository') return { repository, default_branch: value.default_branch, description: value.description, url: value.html_url };
    if (operation === 'tree') {
        const paths = value.tree?.filter(row => (!path || row.path === path || row.path.startsWith(`${path}/`)) && (!query || row.path.toLowerCase().includes(query.toLowerCase()))) || [];
        const start = (page - 1) * 300;
        return { repository, sha: value.sha, truncated: value.truncated, matching_paths: paths.length, next_page: start + 300 < paths.length ? page + 1 : null, paths: paths.slice(start, start + 300).map(row => ({ path: row.path, type: row.type, sha: row.sha })) };
    }
    if (operation === 'file') {
        if (Array.isArray(value)) return { repository, ref, directory: path, entries: value.slice((page - 1) * 100, page * 100).map(row => ({ path: row.path, type: row.type })), next_page: page * 100 < value.length ? page + 1 : null };
        if (value.type !== 'file' || value.encoding !== 'base64' || typeof value.content !== 'string') throw new Error('Not a readable text file; request a smaller file');
        const source = Buffer.from(value.content, 'base64').toString('utf8');
        if (source.includes('\0')) throw new Error('Binary files are unsupported');
        const lines = source.split('\n');
        const selected = query ? lines.flatMap((text, i) => i + 1 >= start_line && i + 1 <= end_line && text.toLowerCase().includes(query.toLowerCase()) ? [{ line: i + 1, text }] : []) : lines.slice(start_line - 1, end_line).map((text, i) => ({ line: start_line + i, text }));
        // Avoid truncating JSON or a source line silently; expose a clear retry path.
        if (selected.reduce((n, r) => n + r.text.length, 0) > 30000) throw new Error('Source window too large; request fewer lines');
        console.log(JSON.stringify({ event: 'github_source_read', repository, ref, path, sha: value.sha, start_line, end_line }));
        return { repository, ref, path, sha: value.sha, url: value.html_url, total_lines: lines.length, start_line, end_line: Math.min(end_line, lines.length), next_line: end_line < lines.length ? end_line + 1 : null, source: selected.map(r => r.text).join('\n'), ...(query ? { matches: selected.map(r => r.line) } : {}) };
    }
    if (operation === 'issue' || operation === 'pull_request') return { ...issue(value), ...(operation === 'pull_request' ? { base: value.base?.sha, head: value.head?.sha, merged: value.merged, changed_files: value.changed_files } : {}) };
    if (operation === 'search_issues') return { total_count: value.total_count, incomplete: value.incomplete_results, page, items: value.items?.map(issue) };
    if (operation === 'issue_comments') return { page, next_page: value.length === 30 ? page + 1 : null, comments: value.map(r => ({ url: r.html_url, user: r.user?.login, body: clip(r.body), body_truncated: (r.body?.length || 0) > 12000, updated_at: r.updated_at })) };
    if (operation === 'pull_files') return { page, next_page: value.length === 30 ? page + 1 : null, files: value.map(file) };
    if (operation === 'commits') return { page, next_page: value.length === 20 ? page + 1 : null, commits: value.map(commit) };
    if (operation === 'commit') return { ...commit(value), files: value.files?.slice(0, 30).map(file), files_truncated: value.files?.length > 30 };
    if (operation === 'compare') return { status: value.status, ahead_by: value.ahead_by, behind_by: value.behind_by, commits: value.commits?.slice(0, 30).map(commit), files: value.files?.slice(0, 30).map(file), truncated: value.commits?.length > 30 || value.files?.length > 30 };
    return { page, next_page: value.length === 10 ? page + 1 : null, releases: value.map(r => ({ tag: r.tag_name, name: r.name, url: r.html_url, body: clip(r.body), body_truncated: (r.body?.length || 0) > 12000, published_at: r.published_at })) };
}
