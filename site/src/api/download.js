// dashledge.com/download → the newest macOS ZIP on GitHub, or the releases page if GitHub
// can't be reached.
import {latest} from './release.js';

export default async function handler(req, res) {
  let target = 'https://github.com/dgruhin-hrizn/dashledge/releases/latest';
  try { target = (await latest()).url; } catch {}
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
  res.redirect(302, target);
}
