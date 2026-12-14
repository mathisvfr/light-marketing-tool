// Normalise an image URL/path so the same photo compares equal across sizes.
// Unsplash serves one photo under many query strings (w=400, w=1080, ixid…),
// so we compare on origin + pathname. Local paths (/uploads/...) drop any query.
export function imageKey(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return `${parsed.origin}${parsed.pathname}`.toLowerCase();
    } catch {
      return trimmed.split(/[?#]/)[0].toLowerCase();
    }
  }
  return trimmed.split(/[?#]/)[0].toLowerCase();
}

export function makeImageKeySet(paths) {
  return new Set((paths || []).map(imageKey).filter(Boolean));
}
