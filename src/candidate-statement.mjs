export function extractSingleStatement(draft) {
  if (typeof draft !== 'string') return null;
  const fenced = [...draft.matchAll(/```(?:java)?\s*([\s\S]*?)```/gi)];
  if (fenced.length > 1) return null;
  const inline = fenced.length ? [] : [...draft.matchAll(/`([^`\r\n]+)`/g)];
  const code = fenced[0]?.[1] ?? (inline.length === 1 ? inline[0][1] : draft);
  const lines = code.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('//'));
  return lines.length === 1 ? lines[0] : null;
}
