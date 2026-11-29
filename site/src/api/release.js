// The latest Dashledge release, from GitHub. /download and the page's version label use it,
// so a new release shows up here on its own (cached for five minutes at the edge).
export async function latest() {
  const res = await fetch('https://api.github.com/repos/dgruhin-hrizn/dashledge/releases/latest', {
    headers: {accept: 'application/vnd.github+json', 'user-agent': 'dashledge.com'},
  });
  if (!res.ok) throw new Error('GitHub answered ' + res.status);
  const release = await res.json();
  const zip = release.assets.find(a => /macOS-arm64\.zip$/.test(a.name));
  return {version: release.tag_name, published: release.published_at, page: release.html_url,
    url: zip?.browser_download_url || release.html_url, size: zip?.size || null};
}

export default async function handler(req, res) {
  try {
    const info = await latest();
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
    res.status(200).json(info);
  } catch (error) {
    res.setHeader('Cache-Control', 'public, s-maxage=30');
    res.status(502).json({error: String(error.message || error)});
  }
}
