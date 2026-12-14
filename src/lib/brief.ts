import { normalizeLabel } from '@/lib/ingest';
import type { Artifact, EdgeRecord } from '@/lib/schema';

/**
 * Topic-to-collaborator brief. It searches only what the network already records (source titles, claims, profile
 * notes) and reports the source for each match. A match is a word match in recorded evidence, never a judgement of expertise.
 */
export const BRIEF = { maxHops: 5, routes: 3, evidencePerPerson: 4 } as const;
const collaborationBases = new Set(['coauthorship', 'joint_project', 'research_group', 'phd_advisor', 'committee']);
const stopwords = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'about', 'research', 'study', 'studies', 'work', 'using']);
const stem = (term: string) => { const s = term.replace(/(ies|es|s)$/, ''); return s.length >= 4 ? s : term; };
export const topicTerms = (topic: string) => [...new Set(normalizeLabel(topic).split(' ').filter(t => t.length >= 3 && !stopwords.has(t)))];
function matchedTerms(text: string, terms: string[]) {
  const words = normalizeLabel(text).split(' ');
  return terms.filter(t => words.some(w => w === t || (t.length >= 4 && w.startsWith(stem(t)))));
}

export type BriefEvidence = { kind: 'source' | 'claim' | 'profile'; text: string; terms: string[]; url: string | null; retrieved_at: string | null; basis: string | null; with: string | null; pending: boolean };
export type BriefMatch = { id: string; label: string; matched: string[]; coverage: number; evidence: BriefEvidence[] };

export function matchTopic(artifact: Artifact, topic: string): { terms: string[]; people: BriefMatch[] } {
  const terms = topicTerms(topic); if (!terms.length) return { terms, people: [] };
  const byId = new Map(artifact.nodes.map(n => [n.id, n]));
  const found = new Map<string, BriefEvidence[]>();
  const add = (id: string, ev: BriefEvidence) => { const n = byId.get(id); if (!n || n.kind !== 'person' || id === artifact.meta.ego || !ev.terms.length) return; const list = found.get(id) ?? []; if (!list.some(e => e.text === ev.text && e.url === ev.url)) list.push(ev); found.set(id, list); };
  for (const n of artifact.nodes) add(n.id, { kind: 'profile', text: [n.blurb, n.tags.join(', ')].filter(Boolean).join(' · '), terms: matchedTerms(`${n.blurb} ${n.tags.join(' ')}`, terms), url: n.evidence_packet.urls[0] ?? null, retrieved_at: null, basis: null, with: null, pending: false });
  for (const e of artifact.edges) {
    if (!collaborationBases.has(e.evidence.basis) || e.evidence.review_status === 'rejected') continue;
    const pending = e.evidence.review_status === 'pending';
    const items: Omit<BriefEvidence, 'with'>[] = (e.evidence.provenance ?? []).map(p => {
      // The stored quote ends with the author list; names are not topic evidence.
      const text = p.title ?? p.excerpt?.split(' — authors:')[0] ?? '';
      return { kind: 'source' as const, text, terms: matchedTerms(text, terms), url: p.url, retrieved_at: p.retrieved_at.slice(0, 10), basis: e.evidence.basis, pending };
    }).filter(i => i.terms.length);
    const claim = matchedTerms(e.evidence.claim, terms);
    if (!items.length && claim.length) items.push({ kind: 'claim', text: e.evidence.claim, terms: claim, url: e.evidence.urls[0] ?? null, retrieved_at: null, basis: e.evidence.basis, pending });
    for (const item of items) { add(e.source, { ...item, with: byId.get(e.target)?.label ?? e.target }); add(e.target, { ...item, with: byId.get(e.source)?.label ?? e.source }); }
  }
  const people = [...found].map(([id, evidence]) => {
    const matched = terms.filter(t => evidence.some(e => e.terms.includes(t)));
    evidence.sort((a, b) => b.terms.length - a.terms.length || Number(a.pending) - Number(b.pending) || Number(!a.url) - Number(!b.url));
    return { id, label: byId.get(id)?.label ?? id, matched, coverage: matched.length / terms.length, evidence };
  }).filter(p => p.matched.length >= Math.ceil(terms.length / 2));
  const reviewed = (p: BriefMatch) => p.evidence.filter(e => !e.pending && e.url).length;
  return { terms, people: people.sort((a, b) => b.coverage - a.coverage || reviewed(b) - reviewed(a) || b.evidence.length - a.evidence.length || a.label.localeCompare(b.label)) };
}

type Link = Pick<EdgeRecord, 'source' | 'target' | 'evidence'>;
export type Route<T extends Link = Link> = { nodes: string[]; edges: T[]; cost: number };
/**
 * Lowest-cost recorded route to each record through each of the owner's stated first contacts.
 * The owner's links count only when they are ego gateways; rejected links are never used.
 */
export function gatewayRoutes<T extends Link>(ego: string, edges: T[], cost: (edge: T) => number, maxHops: number = BRIEF.maxHops): Map<string, Route<T>[]> {
  const usable = edges.filter(e => e.evidence.review_status !== 'rejected');
  const adjacency = new Map<string, T[]>();
  for (const e of usable) if (e.source !== ego && e.target !== ego) for (const end of [e.source, e.target]) adjacency.set(end, [...(adjacency.get(end) ?? []), e]);
  const firstHops = new Map<string, T>();
  for (const e of usable) if (e.evidence.ego_gateway === true && (e.source === ego || e.target === ego)) { const g = e.source === ego ? e.target : e.source; const prior = firstHops.get(g); if (!prior || cost(e) < cost(prior)) firstHops.set(g, e); }
  const out = new Map<string, Route<T>[]>();
  for (const [gateway, first] of firstHops) {
    const best = new Map<string, Route<T>>([[gateway, { nodes: [ego, gateway], edges: [first], cost: cost(first) }]]);
    let frontier = new Map(best);
    for (let hop = 2; hop <= maxHops && frontier.size; hop++) {
      const next = new Map<string, Route<T>>();
      for (const [at, route] of frontier) for (const e of adjacency.get(at) ?? []) {
        const to = e.source === at ? e.target : e.source; if (route.nodes.includes(to)) continue;
        const total = route.cost + cost(e);
        if (total < (best.get(to)?.cost ?? Infinity) && total < (next.get(to)?.cost ?? Infinity)) next.set(to, { nodes: [...route.nodes, to], edges: [...route.edges, e], cost: total });
      }
      for (const [id, route] of next) best.set(id, route);
      frontier = next;
    }
    for (const [id, route] of best) out.set(id, [...(out.get(id) ?? []), route]);
  }
  for (const [id, routes] of out) out.set(id, routes.sort((a, b) => a.cost - b.cost).slice(0, BRIEF.routes));
  return out;
}

export type Brief<T extends Link = Link> = { topic: string; terms: string[]; people: (BriefMatch & { routes: Route<T>[] })[] };
export function buildBrief<T extends Link>(artifact: Artifact, edges: T[], topic: string, cost: (edge: T) => number): Brief<T> {
  const { terms, people } = matchTopic(artifact, topic); const routes = gatewayRoutes(artifact.meta.ego, edges, cost);
  const ranked = people.map(p => ({ ...p, routes: routes.get(p.id) ?? [] }));
  // Within equal topic coverage, people with a recorded route to you come first; the evidence order is otherwise kept.
  return { topic: topic.trim(), terms, people: ranked.sort((a, b) => b.coverage - a.coverage || Number(!a.routes.length) - Number(!b.routes.length)) };
}

export const stepNote = (e: Link) => [e.evidence.basis.replaceAll('_', ' '), e.evidence.review_status === 'pending' ? 'awaiting review' : null, e.evidence.urls.length ? null : 'no source recorded'].filter(Boolean).join(', ');
/** A portable copy of the brief. Every evidence line keeps its source address and retrieval date. */
export function briefMarkdown(artifact: Artifact, brief: Brief, date: string): string {
  const name = (id: string) => id === artifact.meta.ego ? 'You' : artifact.nodes.find(n => n.id === id)?.label ?? id;
  const lines = [`# Collaborator brief: ${brief.topic}`, '', `Network: ${artifact.meta.title} · generated ${date} · ${brief.people.length} people matched`, '',
    '> Built only from evidence recorded in this network. A match means the topic words appear in a recorded source title, claim or profile note; it is not a judgement of expertise. Routes are chains of recorded links, not introductions.', ''];
  brief.people.forEach((p, i) => {
    lines.push(`## ${i + 1}. ${p.label}`, '', `Topic words found: ${p.matched.join(', ')}`, '', 'Evidence:');
    for (const e of p.evidence) lines.push(`- ${e.text}${e.basis ? ` — ${e.basis.replaceAll('_', ' ')}${e.with ? ` with ${e.with}` : ''}` : ' — profile note'}${e.pending ? ' (awaiting review)' : ''} · source: ${e.url ?? 'none recorded'}${e.retrieved_at ? ` (retrieved ${e.retrieved_at})` : ''}`);
    lines.push('', 'Recorded routes from you:');
    if (!p.routes.length) lines.push('- No recorded route within five links.');
    p.routes.forEach((r, n) => { lines.push(`${n + 1}. ${r.nodes.map(name).join(' → ')}`); r.edges.forEach((e, k) => lines.push(`   - ${name(r.nodes[k]!)} ↔ ${name(r.nodes[k + 1]!)}: ${stepNote(e)}${e.evidence.urls[0] ? ` · ${e.evidence.urls[0]}` : ''}`)); });
    lines.push('');
  });
  return lines.join('\n');
}
