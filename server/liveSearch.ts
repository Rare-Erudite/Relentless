export interface LiveSearchResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  source: 'github' | 'wikipedia' | 'news' | 'hackernews' | 'npm';
}

function safeDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

function stripTags(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSearchQuery(userText: string): string {
  const cleaned = userText
    .replace(/^(what is|what are|who is|tell me about|do you know|explain|search for|look up|find info on|can you explain|have you heard of|please tell me about)\s+/i, '')
    .replace(/[?.!]+$/g, '')
    .trim();
  return (cleaned || userText.trim()).slice(0, 120);
}

async function searchGitHub(query: string): Promise<LiveSearchResult[]> {
  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=4&sort=stars`,
      {
        headers: {
          'User-Agent': 'RareAssistant/1.0',
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: Array<{
        full_name?: string;
        html_url?: string;
        description?: string | null;
        homepage?: string | null;
        stargazers_count?: number;
      }>;
    };
    const items = (data.items || []).slice(0, 4);
    const results: LiveSearchResult[] = [];
    for (const item of items) {
      if (!item.html_url || !item.full_name) continue;
      const desc = item.description || 'GitHub repository';
      const extra = item.homepage ? ` | Website: ${item.homepage}` : '';
      const stars = typeof item.stargazers_count === 'number' ? ` (${item.stargazers_count} stars)` : '';
      results.push({
        title: `${item.full_name}${stars}`,
        url: item.html_url,
        domain: 'github.com',
        snippet: `${desc}${extra}`.slice(0, 260),
        source: 'github',
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function searchWikipedia(query: string): Promise<LiveSearchResult[]> {
  try {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3`,
      {
        headers: { 'User-Agent': 'RareAssistant/1.0' },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: { search?: Array<{ title?: string; snippet?: string }> };
    };
    return (data.query?.search || [])
      .filter((s) => s.title)
      .slice(0, 3)
      .map((s) => {
        const title = s.title!;
        const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
        return {
          title,
          url,
          domain: 'en.wikipedia.org',
          snippet: stripTags(s.snippet || '').slice(0, 240),
          source: 'wikipedia' as const,
        };
      });
  } catch {
    return [];
  }
}

async function searchGoogleNewsRss(query: string): Promise<LiveSearchResult[]> {
  try {
    const res = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RareAssistant/1.0)' },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>(?:[\s\S]*?<pubDate>([\s\S]*?)<\/pubDate>)?/g)];
    return matches.slice(0, 4).map((m) => {
      const title = stripTags(m[1] || '');
      const url = stripTags(m[2] || '');
      const pubDate = m[3] ? ` (${stripTags(m[3]).slice(0, 16)})` : '';
      return {
        title,
        url,
        domain: safeDomain(url),
        snippet: `News result${pubDate}: ${title}`.slice(0, 220),
        source: 'news' as const,
      };
    }).filter((r) => r.url.startsWith('http'));
  } catch {
    return [];
  }
}

async function searchHackerNews(query: string): Promise<LiveSearchResult[]> {
  try {
    const res = await fetch(
      `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=3`,
      {
        headers: { 'User-Agent': 'RareAssistant/1.0' },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      hits?: Array<{
        title?: string;
        url?: string;
        objectID?: string;
        story_text?: string | null;
        points?: number;
      }>;
    };
    return (data.hits || [])
      .filter((h) => h.title)
      .slice(0, 3)
      .map((h) => {
        const url = h.url || `https://news.ycombinator.com/item?id=${h.objectID || ''}`;
        const snippet = h.story_text
          ? stripTags(h.story_text).slice(0, 220)
          : `${h.title} (${h.points ?? 0} points on Hacker News)`;
        return {
          title: h.title!,
          url,
          domain: safeDomain(url),
          snippet,
          source: 'hackernews' as const,
        };
      });
  } catch {
    return [];
  }
}

async function searchNpm(query: string): Promise<LiveSearchResult[]> {
  try {
    const res = await fetch(
      `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=2`,
      {
        headers: { 'User-Agent': 'RareAssistant/1.0' },
        signal: AbortSignal.timeout(3000),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      objects?: Array<{
        package?: {
          name?: string;
          description?: string;
          links?: { npm?: string; homepage?: string };
        };
      }>;
    };
    return (data.objects || [])
      .map((o) => o.package)
      .filter((p): p is NonNullable<typeof p> => Boolean(p?.name))
      .map((p) => {
        const url = p.links?.homepage || p.links?.npm || `https://www.npmjs.com/package/${p.name}`;
        return {
          title: `npm: ${p.name}`,
          url,
          domain: safeDomain(url),
          snippet: (p.description || 'npm package').slice(0, 220),
          source: 'npm' as const,
        };
      });
  } catch {
    return [];
  }
}

export async function runLiveMultiSourceSearch(userText: string): Promise<{
  query: string;
  results: LiveSearchResult[];
  contextBlock: string;
}> {
  const query = extractSearchQuery(userText);
  if (query.length < 2) {
    return { query, results: [], contextBlock: '' };
  }

  const wantsNpm = /\b(npm|package|library|sdk|framework|js|node|react|typescript|cli|tool|app)\b/i.test(userText);
  const settled = await Promise.all([
    searchGitHub(query),
    searchWikipedia(query),
    searchGoogleNewsRss(query),
    searchHackerNews(query),
    wantsNpm ? searchNpm(query) : Promise.resolve([]),
  ]);

  // Deduplicate by URL and keep top relevant results across sources
  const seen = new Set<string>();
  const combined: LiveSearchResult[] = [];
  for (const bucket of settled) {
    for (const item of bucket) {
      if (!item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      combined.push(item);
    }
  }

  const top = combined.slice(0, 8);
  if (top.length === 0) {
    return { query, results: [], contextBlock: '' };
  }

  const contextLines = [
    `LIVE MULTI-SOURCE WEB SEARCH RESULTS for "${query}" (fetched in real time right now from GitHub, Wikipedia, Google News, Hacker News${wantsNpm ? ', npm' : ''}):`,
    ...top.map(
      (r, idx) => `${idx + 1}. [${r.source.toUpperCase()}] ${r.title} — ${r.snippet} (${r.url})`
    ),
    `Use these verified live results to answer accurately and concisely. Do NOT claim you lack web search access when live results are supplied above.`,
  ];

  return {
    query,
    results: top,
    contextBlock: contextLines.join('\n'),
  };
}
