import { normalizeLabel, today } from '@/lib/ingest';
import type { Artifact, EdgeRecord, NodeRecord, OrcidCandidate } from '@/lib/schema';

/**
 * Person identity: ORCID iDs, the owner's review queue and reversible merges.
 * Pure functions. A name alone never establishes identity: only the owner or an identifier already on the record does.
 */
export function parseOrcid(input: string): string | null {
  const m = input.toUpperCase().match(/(\d{4})-?(\d{4})-?(\d{4})-?(\d{3}[\dX])(?![\dX])/);
  if (!m) return null;
  const digits = `${m[1]}${m[2]}${m[3]}${m[4]}`;
  // ISO 7064 mod 11-2 check character, as ORCID specifies.
  let total = 0; for (const ch of digits.slice(0, 15)) total = (total + Number(ch)) * 2;
  const remainder = (12 - (total % 11)) % 11;
  return (remainder === 10 ? 'X' : String(remainder)) === digits[15] ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : null;
}
export const orcidUrl = (orcid: string) => `https://orcid.org/${orcid}`;

const state = (a: Artifact) => ({ queue: a.identity?.queue ?? [], dismissed: a.identity?.dismissed ?? [], distinct: a.identity?.distinct ?? [], merges: a.identity?.merges ?? [] });
type IdentityState = ReturnType<typeof state>;
const update = (a: Artifact, patch: Partial<IdentityState>, extra: Partial<Pick<Artifact, 'nodes' | 'edges'>>, date: string): Artifact => ({ ...a, ...extra, identity: { ...state(a), ...patch }, meta: { ...a.meta, updated_at: date } });
function person(a: Artifact, id: string): NodeRecord {
  const node = a.nodes.find(n => n.id === id);
  if (!node || node.kind !== 'person') throw new Error('Only people carry identity records.');
  return node;
}
export const pairKey = (a: string, b: string) => [a, b].sort().join('|');

// ---------- ORCID ----------
/** Records an ORCID iD with how it was established: confirmed by the owner, or listed on the person's existing OpenAlex record. */
export function setOrcid(a: Artifact, nodeId: string, input: string, evidence: { method: 'owner' | 'catalog'; url?: string; note?: string }, date = today()): Artifact {
  const orcid = parseOrcid(input);
  if (!orcid) throw new Error('That is not a valid ORCID iD. It looks like 0000-0002-1825-0097.');
  person(a, nodeId);
  const other = a.nodes.find(n => n.id !== nodeId && n.orcid === orcid);
  if (other) throw new Error(`${other.label} already carries this ORCID iD. If they are the same person, merge the two records instead.`);
  const nodes = a.nodes.map(n => n.id === nodeId ? { ...n, orcid, orcid_evidence: { method: evidence.method, url: evidence.url ?? orcidUrl(orcid), recorded_at: date, ...(evidence.note ? { note: evidence.note } : {}) } } : n);
  return update(a, { queue: state(a).queue.filter(q => q.node !== nodeId) }, { nodes }, date);
}
export function clearOrcid(a: Artifact, nodeId: string, date = today()): Artifact {
  person(a, nodeId);
  return update(a, {}, { nodes: a.nodes.map(n => { if (n.id !== nodeId) return n; const copy = { ...n }; delete copy.orcid; delete copy.orcid_evidence; return copy; }) }, date);
}
/** Name-search results are never applied: they wait in the queue for the owner. Refused candidates are not offered again. */
export function queueCandidates(a: Artifact, nodeId: string, candidates: OrcidCandidate[], date = today()): Artifact {
  const node = person(a, nodeId); const s = state(a);
  const taken = new Set(a.nodes.filter(n => n.id !== nodeId && n.orcid).map(n => n.orcid));
  const fresh = node.orcid ? [] : candidates.filter(c => !taken.has(c.orcid) && !s.dismissed.some(d => d.node === nodeId && d.orcid === c.orcid));
  return update(a, { queue: [...s.queue.filter(q => q.node !== nodeId), ...(fresh.length ? [{ node: nodeId, found_at: date, candidates: fresh }] : [])] }, {}, date);
}
/** "Not them": remembers the refusal. Without `orcids`, refuses every candidate offered for that person. */
export function dismissCandidates(a: Artifact, nodeId: string, orcids?: string[], date = today()): Artifact {
  const s = state(a); const entry = s.queue.find(q => q.node === nodeId); if (!entry) return a;
  const gone = new Set(orcids ?? entry.candidates.map(c => c.orcid));
  const left = entry.candidates.filter(c => !gone.has(c.orcid));
  return update(a, { queue: s.queue.flatMap(q => q.node !== nodeId ? [q] : left.length ? [{ ...q, candidates: left }] : []), dismissed: [...s.dismissed, ...[...gone].map(orcid => ({ node: nodeId, orcid }))] }, {}, date);
}

// ---------- Possible duplicates ----------
const tokens = (label: string) => normalizeLabel(label).split(' ').filter(Boolean);
/** Same family name, and every part of the shorter name matches a part of the longer one (an initial matches a full name). */
export function namesCompatible(a: string, b: string) {
  const [short, long] = tokens(a).length <= tokens(b).length ? [tokens(a), tokens(b)] : [tokens(b), tokens(a)];
  if (short.length < 2 || short.at(-1) !== long.at(-1)) return false;
  const fits = (x: string, y: string) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
  return short.every(s => long.some(l => fits(s, l)));
}
const names = (n: NodeRecord) => [n.label, ...(n.aliases ?? [])];
/** Why two records cannot be the same person, or null. Different identifiers are proof of different catalog records. */
export function mergeConflict(a: Artifact, keep: NodeRecord, drop: NodeRecord): string | null {
  if (keep.id === drop.id) return 'Choose two different records.';
  if (keep.kind !== 'person' || drop.kind !== 'person') return 'Only people can be merged.';
  if ([keep.id, drop.id].includes(a.meta.ego)) return 'The network owner cannot be merged: your own links are only ever the ones you state.';
  if (keep.orcid && drop.orcid && keep.orcid !== drop.orcid) return 'These records carry different ORCID iDs, so they are recorded as different people.';
  if (keep.catalog_id && drop.catalog_id && keep.catalog_id !== drop.catalog_id) return 'These records point to different OpenAlex author records. Remove the wrong one before merging.';
  return null;
}
export type DuplicateSuggestion = { key: string; a: string; b: string; reason: 'orcid' | 'catalog' | 'name' };
/** Pairs worth a look. Nothing is merged without the owner; pairs marked different are not offered again. */
export function duplicateSuggestions(a: Artifact): DuplicateSuggestion[] {
  const people = a.nodes.filter(n => n.kind === 'person' && n.id !== a.meta.ego); const distinct = new Set(state(a).distinct);
  const out: DuplicateSuggestion[] = [];
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    const x = people[i]!, y = people[j]!; const key = pairKey(x.id, y.id);
    if (distinct.has(key)) continue;
    const reason = x.orcid && x.orcid === y.orcid ? 'orcid' : x.catalog_id && x.catalog_id === y.catalog_id ? 'catalog' : !mergeConflict(a, x, y) && names(x).some(p => names(y).some(q => namesCompatible(p, q))) ? 'name' : null;
    if (reason) out.push({ key, a: x.id, b: y.id, reason });
  }
  return out.sort((p, q) => Number(p.reason === 'name') - Number(q.reason === 'name'));
}
export function markDistinct(a: Artifact, x: string, y: string, date = today()): Artifact {
  return update(a, { distinct: [...new Set([...state(a).distinct, pairKey(x, y)])] }, {}, date);
}

// ---------- Reversible merges ----------
/**
 * Folds `dropId` into `keepId`. Every moved link is tagged with where it came from, the removed record and the kept
 * record's earlier state are stored whole, and links between the two are set aside, so undoMerge can restore all of it.
 */
export function mergePeople(a: Artifact, keepId: string, dropId: string, date = today()): Artifact {
  const keep = person(a, keepId), drop = person(a, dropId);
  const conflict = mergeConflict(a, keep, drop); if (conflict) throw new Error(conflict);
  const s = state(a); const id = `merge-${s.merges.length + 1}-${Date.now().toString(36)}`;
  const aliases = [...new Set([...(keep.aliases ?? []), drop.label, ...(drop.aliases ?? [])])].filter(l => normalizeLabel(l) !== normalizeLabel(keep.label));
  const merged: NodeRecord = { ...keep, ...(aliases.length ? { aliases } : {}),
    ...(!keep.catalog_id && drop.catalog_id ? { catalog_id: drop.catalog_id } : {}),
    ...(!keep.orcid && drop.orcid ? { orcid: drop.orcid, ...(drop.orcid_evidence ? { orcid_evidence: drop.orcid_evidence } : {}) } : {}),
    ...(!keep.nobel_prize && drop.nobel_prize ? { nobel_prize: drop.nobel_prize } : {}),
    ...(keep.candidate && !drop.candidate ? { candidate: false } : {}) };
  const removed_edges: EdgeRecord[] = []; const edges: EdgeRecord[] = [];
  for (const edge of a.edges) {
    const ends = [edge.source, edge.target];
    if (ends.includes(keepId) && ends.includes(dropId)) { removed_edges.push(edge); continue; }
    const end = edge.source === dropId ? 'source' as const : edge.target === dropId ? 'target' as const : null;
    edges.push(end ? { ...edge, [end]: keepId, evidence: { ...edge.evidence, merge_origin: [...(edge.evidence.merge_origin ?? []), { merge: id, end, was: dropId }] } } : edge);
  }
  return update(a, { queue: s.queue.filter(q => q.node !== dropId), merges: [...s.merges, { id, kept: keepId, removed: drop, kept_before: keep, removed_edges, merged_at: date }] },
    { nodes: a.nodes.filter(n => n.id !== dropId).map(n => n.id === keepId ? merged : n), edges }, date);
}
/** Undoes the most recent merge exactly: both records return as they were, and each moved link goes back to its original person. */
export function undoMerge(a: Artifact, mergeId: string, date = today()): Artifact {
  const s = state(a); const merge = s.merges.at(-1);
  if (!merge || merge.id !== mergeId) throw new Error('Undo the most recent merge first; merges are undone in reverse order.');
  if (!a.nodes.some(n => n.id === merge.kept) || a.nodes.some(n => n.id === merge.removed.id)) throw new Error('This merge can no longer be undone: one of its records has changed identity since.');
  const edges = a.edges.map(edge => {
    const tags = edge.evidence.merge_origin ?? []; const tag = tags.at(-1);
    if (!tag || tag.merge !== mergeId) return edge;
    const evidence = { ...edge.evidence }; if (tags.length > 1) evidence.merge_origin = tags.slice(0, -1); else delete evidence.merge_origin;
    return { ...edge, [tag.end]: tag.was, evidence };
  });
  return update(a, { merges: s.merges.slice(0, -1) }, { nodes: [...a.nodes.map(n => n.id === merge.kept ? merge.kept_before : n), merge.removed], edges: [...edges, ...merge.removed_edges] }, date);
}
