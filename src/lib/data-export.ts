import { artifactSchema, type Artifact } from '@/lib/schema';
import { today } from '@/lib/ingest';

/** Portable copies of the user's data. Nothing is summarised away: sources, dates, quotes, review decisions and identity records stay intact. */
export type ExportBundle = { format: 'synodos-export'; version: 1; exported_at: string; networks: Artifact[] };
export const exportBundle = (networks: Artifact[], date = today()): ExportBundle => ({ format: 'synodos-export', version: 1, exported_at: date, networks });
/** Networks inside an export file, or null when the file is something else. */
export function networksFromBundle(json: unknown): Artifact[] | null {
  if (typeof json !== 'object' || json === null || (json as { format?: unknown }).format !== 'synodos-export') return null;
  const list = (json as { networks?: unknown }).networks; if (!Array.isArray(list)) throw new Error('This export file has no networks.');
  return list.map(n => artifactSchema.parse(n));
}

const cell = (v: string | number | null | undefined) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
export const evidenceColumns = ['from', 'to', 'basis', 'claim', 'strength', 'confidence', 'review_status', 'review_method', 'reviewed_at', 'discovery', 'source_url', 'retrieved_at', 'source_tool', 'source_title', 'excerpt', 'source_file'] as const;
/** One row per recorded source retrieval; a link with no source still gets a row, with the source columns empty. */
export function evidenceCsv(artifact: Artifact): string {
  const label = (id: string) => artifact.nodes.find(n => n.id === id)?.label ?? id;
  const rows = artifact.edges.flatMap(e => {
    const ev = e.evidence; const head = [label(e.source), label(e.target), ev.basis, ev.claim, e.strength, ev.confidence, ev.review_status, ev.review_method, ev.reviewed_at, ev.discovery];
    const listed = new Set((ev.provenance ?? []).map(p => p.url));
    const sources = [...(ev.provenance ?? []).map(p => [p.url, p.retrieved_at, p.source_tool, p.title, p.excerpt, p.artifact]), ...ev.urls.filter(u => !listed.has(u)).map(u => [u, '', '', '', '', ''])];
    return (sources.length ? sources : [['', '', '', '', '', '']]).map(s => [...head, ...s].map(cell).join(','));
  });
  return [evidenceColumns.join(','), ...rows].join('\n') + '\n';
}
