import { z } from 'zod';
import { artifactSchema, graphSchema, isoDate, nodeKinds, type Artifact, type EdgeRecord, type NodeRecord, type Provenance } from '@/lib/schema';

/**
 * Provenance-aware ingestion for discovered relationships.
 * Pure functions only: every function takes an artifact and returns a new one plus a report.
 */
export const discoveryBases = ['coauthorship', 'committee', 'phd_advisor', 'joint_project', 'research_group'] as const;
const nodeRef = z.object({ id: z.string().optional(), label: z.string().min(1), kind: z.enum(nodeKinds).optional(), catalog_id: z.string().regex(/^openalex:A\d+$/).optional() });
const sourceSchema = z.object({ url: z.string().url().refine(url=>['https:','http:'].includes(new URL(url).protocol),'Use a public HTTP source'), retrieved_at: isoDate.optional(), title: z.string().optional(), excerpt:z.string().optional(), checked_at:isoDate.optional(), status:z.number().nullable().optional(), accessible:z.boolean().optional() });
export const findingSchema = z.object({ from: nodeRef, to: nodeRef, basis: z.enum(discoveryBases), claim: z.string().optional(), strength: z.number().int().min(1).max(10).optional(), sources: z.array(sourceSchema).min(1, 'Each finding needs at least one source') });
export const findingsFileSchema = z.object({ format: z.literal('network-findings'), version: z.literal(1), source_tool: z.string().min(1), retrieved_at: isoDate.optional(), findings: z.array(z.unknown()) });
export type Finding = z.infer<typeof findingSchema>;
export type ParsedFindings = { source_tool: string; findings: { row: number; finding?: Finding; error?: string }[] };

export const today = () => new Date().toISOString().slice(0, 10);
export const normalizeLabel = (label: string) => label.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const slugify = (label: string) => normalizeLabel(label).replaceAll(' ', '-') || 'node';
export function normalizeUrl(url: string) {
  try { const u = new URL(url); u.hash = ''; u.hostname = u.hostname.toLowerCase().replace(/^www\./, ''); u.protocol = 'https:'; return u.toString().replace(/\/$/, ''); } catch { return url.trim(); }
}
const pairKey = (a: string, b: string, basis: string) => `${[a, b].sort().join('|')}|${basis}`;
const labelKey = (nodes: Map<string, NodeRecord>, e: { source: string; target: string; evidence: { basis: string } }) => pairKey(normalizeLabel(nodes.get(e.source)?.label ?? e.source), normalizeLabel(nodes.get(e.target)?.label ?? e.target), e.evidence.basis);
const provKey = (p: Provenance) => `${normalizeUrl(p.url)}@${p.retrieved_at.slice(0, 10)}`;
const defaultStrength: Record<string, number> = { coauthorship: 5, committee: 5, phd_advisor: 6, joint_project: 5, research_group: 4 };

// ---------- Parsing ----------
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; continue; }
    if (ch === '"') quoted = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.some(c => c.trim())) rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) rows.push(row);
  return rows;
}
export const csvColumns = ['from', 'to', 'to_kind', 'basis', 'claim', 'source_url', 'retrieved_at', 'source_tool', 'strength'] as const;

/** Accepts the JSON findings format or a CSV with csvColumns. Rows without a source URL and retrieval date are rejected. */
export function parseFindings(text: string, fileName: string): ParsedFindings {
  if (fileName.toLowerCase().endsWith('.csv') || !text.trim().startsWith('{')) {
    const [header, ...body] = parseCsv(text);
    if (!header) throw new Error('The CSV file is empty.');
    const cols = header.map(h => h.trim().toLowerCase());
    for (const required of ['from', 'to', 'basis', 'source_url', 'retrieved_at']) if (!cols.includes(required)) throw new Error(`The CSV is missing the “${required}” column.`);
    const get = (r: string[], c: string) => (r[cols.indexOf(c)] ?? '').trim();
    let tool = '';
    const findings = body.map((r, i) => {
      tool ||= get(r, 'source_tool');
      const strength = Number(get(r, 'strength'));
      const raw = { from: { label: get(r, 'from') }, to: { label: get(r, 'to'), kind: get(r, 'to_kind') || undefined }, basis: get(r, 'basis'), claim: get(r, 'claim') || undefined, strength: strength || undefined, sources: [{ url: get(r, 'source_url'), retrieved_at: get(r, 'retrieved_at') }] };
      return validateFinding(raw, i + 2, undefined);
    });
    return { source_tool: tool || 'unspecified tool', findings };
  }
  const file = findingsFileSchema.safeParse(JSON.parse(text));
  if (!file.success) throw new Error(`This is not a findings file: ${file.error.issues[0]?.path.join('.')} ${file.error.issues[0]?.message}`);
  return { source_tool: file.data.source_tool, findings: file.data.findings.map((raw, i) => validateFinding(raw, i + 1, file.data.retrieved_at)) };
}
function validateFinding(raw: unknown, row: number, fileDate?: string) {
  const parsed = findingSchema.safeParse(raw);
  if (!parsed.success) { const issue = parsed.error.issues[0]; return { row, error: `${issue?.path.join('.') || 'row'}: ${issue?.message}` }; }
  const missingDate = parsed.data.sources.some(s => !s.retrieved_at && !fileDate);
  if (missingDate) return { row, error: 'Each source needs a retrieval date (retrieved_at).' };
  return { row, finding: { ...parsed.data, sources: parsed.data.sources.map(s => ({ ...s, retrieved_at: s.retrieved_at ?? fileDate ?? '' })) } };
}

// ---------- Ingestion ----------
export type IngestReport = { added: number; merged: number; alreadyRecorded: number; skippedRejected: number; duplicateInFile: number; newNodes: string[]; invalid: { row: number; reason: string }[] };
export function gatewayIds(artifact: Artifact) {
  return [...new Set(artifact.edges.filter(e => e.evidence.ego_gateway && [e.source, e.target].includes(artifact.meta.ego)).map(e => e.source === artifact.meta.ego ? e.target : e.source))];
}
export function ingestFindings(artifact: Artifact, parsed: ParsedFindings, fileName: string, date = today()): { artifact: Artifact; report: IngestReport } {
  const nodes = artifact.nodes.map(n => ({ ...n }));
  const edges: EdgeRecord[] = artifact.edges.map(e => ({ ...e, evidence: { ...e.evidence } }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  // Names a merge retired still resolve to the kept record, so an import never recreates a merged person.
  const byLabel = new Map(nodes.flatMap(n => [...(n.aliases ?? []), n.label].map(l => [normalizeLabel(l), n] as const)));
  const byCatalog = new Map(nodes.filter(n => n.catalog_id).map(n => [n.catalog_id!, n]));
  const rejected = new Set((artifact.rejected ?? []).map(r => r.key));
  const gateways = new Set(gatewayIds(artifact));
  const report: IngestReport = { added: 0, merged: 0, alreadyRecorded: 0, skippedRejected: 0, duplicateInFile: 0, newNodes: [], invalid: [] };
  const resolve = (ref: Finding['from']) => {
    const found = (ref.id && byId.get(ref.id)) || byLabel.get(normalizeLabel(ref.label)) || (ref.catalog_id ? byCatalog.get(ref.catalog_id) : undefined);
    // A catalog ID is only filled from an exact OpenAlex author match, never overwritten.
    if (found) { if (ref.catalog_id && !found.catalog_id) found.catalog_id = ref.catalog_id; return found; }
    let id = ref.id && !byId.has(ref.id) ? ref.id : slugify(ref.label); let n = 2; while (byId.has(id)) id = `${slugify(ref.label)}-${n++}`;
    const node: NodeRecord = { id, label: ref.label.trim(), kind: ref.kind ?? 'person', blurb: `Added by a findings import (${fileName}). Not reviewed.`, tags: ['imported'], candidate: true, ...(ref.catalog_id ? { catalog_id: ref.catalog_id } : {}), evidence_packet: { urls: [], notes: `Created on ${date} from ${parsed.source_tool} findings. Identity not reviewed.` } };
    nodes.push(node); byId.set(id, node); byLabel.set(normalizeLabel(node.label), node); report.newNodes.push(id);
    return node;
  };
  const seenInFile = new Set<string>();
  for (const { row, finding, error } of parsed.findings) {
    if (!finding) { report.invalid.push({ row, reason: error ?? 'Invalid row' }); continue; }
    const a = resolve(finding.from), b = resolve(finding.to);
    if (a.id === b.id) { report.invalid.push({ row, reason: 'A finding cannot link a record to itself.' }); continue; }
    const provenance: Provenance[] = finding.sources.map(s => ({ url: s.url, retrieved_at: s.retrieved_at??date, source_tool: parsed.source_tool, title: s.title, artifact: fileName, ...(s.excerpt?{excerpt:s.excerpt}:{}) }));
    const checks=finding.sources.filter(s=>s.accessible!==undefined).map(s=>({url:s.url,status:s.status??null,accessible:s.accessible??false,checked_at:s.checked_at??date}));
    const key = pairKey(a.id, b.id, finding.basis);
    const tomb = pairKey(normalizeLabel(a.label), normalizeLabel(b.label), finding.basis);
    if (rejected.has(tomb)) { report.skippedRejected++; continue; }
    const claim=finding.claim??`${finding.basis.replaceAll('_', ' ')} reported by ${parsed.source_tool}`;
    const claimKey=`${key}|${normalizeLabel(claim)}`;
    const existing = edges.find(e => pairKey(e.source, e.target, e.evidence.basis) === key && (e.evidence.discovery!=='algorithmic'||normalizeLabel(e.evidence.claim)===normalizeLabel(claim)));
    if (existing && existing.evidence.discovery !== 'algorithmic') { report.alreadyRecorded++; continue; }
    if (existing) {
      if (seenInFile.has(claimKey)) report.duplicateInFile++; else report.merged++;
      existing.evidence.provenance = dedupeProvenance([...(existing.evidence.provenance ?? []), ...provenance]);
      existing.evidence.urls = dedupeUrls([...existing.evidence.urls, ...provenance.map(p => p.url)]);
      if(checks.length)existing.evidence.source_checks=dedupeChecks([...(existing.evidence.source_checks??[]),...checks]);
      seenInFile.add(claimKey); continue;
    }
    seenInFile.add(claimKey);
    const root = gateways.has(a.id) ? a.id : gateways.has(b.id) ? b.id : undefined;
    edges.push({ source: a.id, target: b.id, strength: finding.strength ?? defaultStrength[finding.basis] ?? 4, evidence: { claim, basis: finding.basis, urls: dedupeUrls(provenance.map(p => p.url)), confidence: 'low', discovery: 'algorithmic', review_status: 'pending', provenance: dedupeProvenance(provenance), ...(checks.length?{source_checks:checks,verification_notes:'Source retrieved; quoted names checked. Relationship and identity still require owner review.'}:{}), ...(root ? { expansion_root: root } : {}) } });
    report.added++;
  }
  return { artifact: { ...artifact, meta: { ...artifact.meta, updated_at: date }, nodes, edges }, report };
}
export const dedupeUrls = (urls: string[]) => { const seen = new Set<string>(); return urls.filter(u => { const k = normalizeUrl(u); if (seen.has(k)) return false; seen.add(k); return true; }); };
const dedupeChecks=(list:NonNullable<EdgeRecord['evidence']['source_checks']>)=>{const seen=new Set<string>();return list.filter(check=>{const key=`${normalizeUrl(check.url)}@${check.checked_at??''}:${check.status}:${check.accessible}`;if(seen.has(key))return false;seen.add(key);return true;});};
export const dedupeProvenance = (list: Provenance[]) => { const seen = new Set<string>(); return list.filter(p => { const k = provKey(p); if (seen.has(k)) return false; seen.add(k); return true; }); };

// ---------- Review (network owner only) ----------
export function reviewEdge(artifact: Artifact, index: number, decision: 'reviewed' | 'rejected', date = today()): Artifact {
  const edge = artifact.edges[index];
  if (!edge || edge.evidence.review_status !== 'pending') throw new Error('Only unreviewed findings can be reviewed.');
  const nodes = new Map(artifact.nodes.map(n => [n.id, n]));
  if (decision === 'rejected') return { ...artifact, meta: { ...artifact.meta, updated_at: date }, edges: artifact.edges.filter((_, i) => i !== index), rejected: [...(artifact.rejected ?? []), { key: labelKey(nodes, edge), from_label: nodes.get(edge.source)?.label ?? edge.source, to_label: nodes.get(edge.target)?.label ?? edge.target, basis: edge.evidence.basis, rejected_at: date }] };
  const touchesEgo = [edge.source, edge.target].includes(artifact.meta.ego);
  const reviewed: EdgeRecord = { ...edge, evidence: { ...edge.evidence, review_status: 'reviewed', review_method: 'owner', reviewed_at: date, confidence: edge.evidence.urls.length ? 'medium' : 'low', ...(touchesEgo ? { ego_gateway: true } : {}) } };
  return { ...artifact, meta: { ...artifact.meta, updated_at: date }, edges: artifact.edges.map((e, i) => i === index ? reviewed : e) };
}

/** Only call with fresh server-grounded research; uploaded check flags never grant acceptance. */
export function acceptCheckedResearch(artifact: Artifact, checked: Finding[], date = today()): { artifact: Artifact; accepted: number } {
  let accepted = 0;
  const nodes = new Map(artifact.nodes.map(n => [n.id, n]));
  const edges = artifact.edges.map(edge => {
    if (edge.evidence.review_status !== 'pending' || [edge.source, edge.target].includes(artifact.meta.ego)) return edge;
    const match = checked.find(f => pairKey(normalizeLabel(f.from.label), normalizeLabel(f.to.label), f.basis) === labelKey(nodes, edge) && normalizeLabel(f.claim ?? '') === normalizeLabel(edge.evidence.claim));
    if (!match) return edge;
    accepted++;
    return { ...edge, evidence: { ...edge.evidence, review_status: 'reviewed' as const, review_method: 'source_checks' as const, reviewed_at: date, verification_notes: 'Automatically accepted: retrieved explicit relationship excerpt and identity checks passed. Not reviewed by owner; confidence is unchanged.' } };
  });
  return { artifact: { ...artifact, edges }, accepted };
}

// ---------- Garbage collection ----------
export type CleanupReport = { orphanNodes: string[]; mergedEdges: number; duplicateSources: number };
/** Removes unlinked records, merges exact duplicate relationships, and drops repeated source retrievals. Never touches the owner or destinations. */
export function collectGarbage(artifact: Artifact): { artifact: Artifact; report: CleanupReport } {
  const report: CleanupReport = { orphanNodes: [], mergedEdges: 0, duplicateSources: 0 };
  const merged: EdgeRecord[] = []; const index = new Map<string, EdgeRecord>();
  for (const edge of artifact.edges) {
    // Links moved by a person merge are never folded together, so the merge stays undoable.
    const key = `${pairKey(edge.source, edge.target, edge.evidence.basis)}|${normalizeLabel(edge.evidence.claim)}|${JSON.stringify(edge.evidence.merge_origin ?? '')}`;
    const copy: EdgeRecord = { ...edge, evidence: { ...edge.evidence } };
    const urls = dedupeUrls(copy.evidence.urls); const prov = copy.evidence.provenance ? dedupeProvenance(copy.evidence.provenance) : undefined;
    report.duplicateSources += copy.evidence.urls.length - urls.length + (copy.evidence.provenance?.length ?? 0) - (prov?.length ?? 0);
    copy.evidence.urls=urls;if(copy.evidence.source_checks)copy.evidence.source_checks=dedupeChecks(copy.evidence.source_checks);
    if (prov) copy.evidence.provenance = prov;
    const prior = index.get(key);
    if (!prior) { index.set(key, copy); merged.push(copy); continue; }
    report.mergedEdges++;
    prior.evidence.urls = dedupeUrls([...prior.evidence.urls, ...copy.evidence.urls]);
    if (prior.evidence.provenance || copy.evidence.provenance) prior.evidence.provenance = dedupeProvenance([...(prior.evidence.provenance ?? []), ...(copy.evidence.provenance ?? [])]);
    if(prior.evidence.source_checks||copy.evidence.source_checks)prior.evidence.source_checks=dedupeChecks([...(prior.evidence.source_checks??[]),...(copy.evidence.source_checks??[])]);
    if (copy.evidence.review_status === 'reviewed' || copy.evidence.review_status === undefined) prior.evidence.review_status = prior.evidence.review_status === 'pending' ? copy.evidence.review_status : prior.evidence.review_status;
  }
  const linked = new Set(merged.flatMap(e => [e.source, e.target]));
  const nodes = artifact.nodes.filter(n => { const keep = linked.has(n.id) || n.id === artifact.meta.ego || n.target; if (!keep) report.orphanNodes.push(n.id); return keep; });
  return { artifact: { ...artifact, nodes, edges: merged }, report };
}

// ---------- Artifact files ----------
export function artifactFromUpload(text: string, fileName: string, date = today()): Artifact {
  const json: unknown = JSON.parse(text);
  const full = artifactSchema.safeParse(json);
  if (full.success) return { ...full.data, meta: { ...full.data.meta, id: `net-${Date.now().toString(36)}`, origin: 'uploaded', updated_at: date } };
  const plain = graphSchema.safeParse(json);
  if (!plain.success) throw new Error(`This file is not a network: ${plain.error.issues[0]?.path.join('.')} ${plain.error.issues[0]?.message}`);
  const counts = new Map<string, number>();
  for (const e of plain.data.edges) if (e.evidence.ego_gateway) for (const id of [e.source, e.target]) counts.set(id, (counts.get(id) ?? 0) + 1);
  const ego = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? plain.data.nodes.find(n => n.kind === 'person')?.id ?? plain.data.nodes[0]?.id;
  if (!ego) throw new Error('This network has no people or places.');
  return validateArtifact({ format: 'network-artifact', version: 1, meta: { id: `net-${Date.now().toString(36)}`, title: fileName.replace(/\.json$/i, ''), ego, created_at: date, updated_at: date, origin: 'uploaded' }, ...plain.data });
}
export function createArtifact(title: string, ownerName: string, date = today()): Artifact {
  const ego = slugify(ownerName);
  return { format: 'network-artifact', version: 1, meta: { id: `net-${Date.now().toString(36)}`, title: title.trim() || `${ownerName}’s network`, ego, created_at: date, updated_at: date, origin: 'created' }, nodes: [{ id: ego, label: ownerName.trim(), kind: 'person', blurb: 'Network owner.', tags: ['owner'], evidence_packet: { urls: [], notes: 'Owner record.' } }], edges: [] };
}
export function validateArtifact(value: unknown): Artifact {
  const a = artifactSchema.parse(value);
  const ids = new Set(a.nodes.map(n => n.id));
  if (ids.size !== a.nodes.length) throw new Error('Two records share the same id.');
  if (!ids.has(a.meta.ego)) throw new Error('The network owner is not in the network.');
  for (const e of a.edges) if (!ids.has(e.source) || !ids.has(e.target)) throw new Error(`A link points to a missing record (${e.source} ↔ ${e.target}).`);
  return a;
}
export const findingsTemplate = { format: 'network-findings', version: 1, source_tool: 'grok', retrieved_at: '2026-10-08', findings: [{ from: { label: 'Direct contact name' }, to: { label: 'Coauthor name', kind: 'person' }, basis: 'coauthorship', claim: 'Coauthored “Paper title” (2024).', sources: [{ url: 'https://doi.org/10.0000/example', retrieved_at: '2026-10-08', title: 'Paper title' }] }] };

export type StartContact = { name: string; relation: 'advisor' | 'committee' | 'coauthor' | 'colleague'; url?: string };
const relationBasis = { advisor: ['phd_advisor', 9, 'advised'], committee: ['committee', 7, 'served on the committee of'], coauthor: ['coauthorship', 6, 'coauthored with'], colleague: ['shared_institution', 3, 'works alongside'] } as const;
/** A self-centred network: gateways come only from contacts the owner states; nothing is implied. */
export function createOwnNetwork(owner: string, opts: { catalogId?: string; contacts: StartContact[]; destinations: string[] }, date = today()): Artifact {
  const base = createArtifact('', owner, date); const ego = base.meta.ego; const ids = new Set([ego]);
  const uniq = (label: string) => { let id = slugify(label), n = 2; const b = id; while (ids.has(id)) id = `${b}-${n++}`; ids.add(id); return id; };
  const cat = opts.catalogId?.match(/A\d+/i)?.[0]?.toUpperCase();
  base.nodes[0] = { ...base.nodes[0]!, ...(cat ? { catalog_id: `openalex:${cat}` } : {}) };
  for (const c of opts.contacts.filter(c => c.name.trim()).slice(0, 6)) {
    const id = uniq(c.name); const [basis, strength, verb] = relationBasis[c.relation]; const url = c.url?.trim(); const valid = !!url && /^https?:\/\/\S+$/.test(url);
    base.nodes.push({ id, label: c.name.trim(), kind: 'person', blurb: 'First contact named by the network owner.', tags: ['first-contact'], evidence_packet: { urls: valid ? [url!] : [], notes: '' } });
    base.edges.push({ source: ego, target: id, strength, evidence: { claim: `${owner.trim()} states: ${c.relation === 'advisor' ? `${c.name.trim()} advised me` : `I ${verb} ${c.name.trim()}`}.`, basis, urls: valid ? [url!] : [], ego_gateway: true, attestation: 'user', confidence: valid ? 'medium' : 'low', discovery: 'manual', review_status: 'reviewed', review_method: 'owner', reviewed_at: date } });
  }
  for (const d of opts.destinations.map(s => s.trim()).filter(Boolean).slice(0, 6)) base.nodes.push({ id: uniq(d), label: d, kind: 'institution', blurb: 'Added by you as a destination. No recorded links yet.', tags: ['destination'], target: true, evidence_packet: { urls: [], notes: '' } });
  return base;
}
