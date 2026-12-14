import { describe, expect, it } from 'vitest';
import { clearOrcid, dismissCandidates, duplicateSuggestions, markDistinct, mergePeople, parseOrcid, queueCandidates, setOrcid, undoMerge } from '@/lib/identity';
import { collectGarbage, ingestFindings, validateArtifact } from '@/lib/ingest';
import { findHandshakes } from '@/lib/sharing';
import type { Artifact, EdgeRecord } from '@/lib/schema';

const person = (id: string, label: string, extra: Record<string, unknown> = {}) => ({ id, label, kind: 'person' as const, blurb: '', tags: [], evidence_packet: { urls: [], notes: '' }, ...extra });
const link = (source: string, target: string, claim = 'x', extra: Partial<EdgeRecord['evidence']> = {}): EdgeRecord => ({ source, target, strength: 5, evidence: { claim, basis: 'coauthorship', urls: ['https://example.org/w'], provenance: [{ url: 'https://example.org/w', retrieved_at: '2026-10-09' }], ...extra } });
const net = (): Artifact => ({ format: 'network-artifact', version: 1, meta: { id: 'n', title: 'n', ego: 'me', created_at: '2026-10-09', updated_at: '2026-10-09', origin: 'created' },
  nodes: [person('me', 'Me'), person('a', 'Monica Capra'), person('b', 'C. Monica Capra'), person('c', 'Jane Doe'), person('d', 'John Doe')],
  edges: [link('me', 'a', 'gateway', { ego_gateway: true }), link('a', 'c', 'paper one'), link('c', 'b', 'paper two'), link('a', 'b', 'same person listed twice'), link('b', 'd', 'paper three')] });
const candidate = (orcid: string, name: string) => ({ orcid, name, institutions: [], url: `https://orcid.org/${orcid}`, source: 'orcid' as const });
const core = (a: Artifact) => ({ nodes: [...a.nodes].sort((x, y) => x.id.localeCompare(y.id)), edges: [...a.edges].sort((x, y) => x.evidence.claim.localeCompare(y.evidence.claim)) });

describe('ORCID identity', () => {
  it('accepts only well-formed iDs with a correct check character', () => {
    expect(parseOrcid('https://orcid.org/0000-0002-1825-0097')).toBe('0000-0002-1825-0097');
    expect(parseOrcid('0000000262315636')).toBe('0000-0002-6231-5636');
    expect(parseOrcid('0000-0002-1825-0098')).toBeNull(); expect(parseOrcid('not an id')).toBeNull();
    expect(() => setOrcid(net(), 'a', '0000-0002-1825-0098', { method: 'owner' })).toThrow(/valid ORCID/);
  });
  it('queues name matches for review instead of applying them, and remembers refusals', () => {
    const queued = queueCandidates(net(), 'a', [candidate('0000-0002-6231-5636', 'Monica Capra'), candidate('0000-0002-1825-0097', 'Monica Capra')]);
    expect(queued.nodes.find(n => n.id === 'a')!.orcid).toBeUndefined();
    expect(queued.identity!.queue![0]!.candidates).toHaveLength(2);
    const refused = dismissCandidates(queued, 'a', ['0000-0002-1825-0097']);
    const again = queueCandidates(refused, 'a', [candidate('0000-0002-1825-0097', 'Monica Capra')]);
    expect(again.identity!.queue).toHaveLength(0);
    const confirmed = setOrcid(refused, 'a', '0000-0002-6231-5636', { method: 'owner' });
    expect(confirmed.nodes.find(n => n.id === 'a')).toMatchObject({ orcid: '0000-0002-6231-5636', orcid_evidence: { method: 'owner', url: 'https://orcid.org/0000-0002-6231-5636' } });
    expect(confirmed.identity!.queue).toHaveLength(0);
    expect(clearOrcid(confirmed, 'a').nodes.find(n => n.id === 'a')!.orcid).toBeUndefined();
  });
  it('refuses to give one ORCID iD to two records', () => {
    const one = setOrcid(net(), 'a', '0000-0002-6231-5636', { method: 'owner' });
    expect(() => setOrcid(one, 'c', '0000-0002-6231-5636', { method: 'owner' })).toThrow(/already carries/);
  });
  it('recognises the same person across networks by an identical ORCID iD, never by name', () => {
    const mine = setOrcid(net(), 'a', '0000-0002-6231-5636', { method: 'owner' });
    const theirs: Artifact = { ...net(), meta: { ...net().meta, id: 't', ego: 'you' }, nodes: [person('you', 'You'), person('q', 'M. Capra', { orcid: '0000-0002-6231-5636' }), person('r', 'Jane Doe')], edges: [link('you', 'q', 'g', { ego_gateway: true })] };
    expect(findHandshakes(theirs, mine).map(h => h.sharedId)).toEqual(['q']);
  });
});

describe('Person merges', () => {
  it('suggests similar names but not different given names or pairs marked different', () => {
    const pairs = duplicateSuggestions(net());
    expect(pairs.map(p => p.key)).toEqual(['a|b']);
    expect(duplicateSuggestions(markDistinct(net(), 'a', 'b'))).toHaveLength(0);
  });
  it('moves every link to the kept record and remembers the retired name for later imports', () => {
    const merged = validateArtifact(mergePeople(net(), 'a', 'b'));
    expect(merged.nodes.some(n => n.id === 'b')).toBe(false);
    expect(merged.nodes.find(n => n.id === 'a')!.aliases).toEqual(['C. Monica Capra']);
    expect(merged.edges.filter(e => [e.source, e.target].includes('a')).map(e => e.evidence.claim).sort()).toEqual(['gateway', 'paper one', 'paper three', 'paper two']);
    expect(merged.edges.find(e => e.evidence.claim === 'paper three')!.evidence.provenance).toHaveLength(1);
    const imported = ingestFindings(merged, { source_tool: 't', findings: [{ row: 1, finding: { from: { label: 'C. Monica Capra' }, to: { label: 'New Person' }, basis: 'coauthorship', sources: [{ url: 'https://example.org/n', retrieved_at: '2026-12-14' }] } }] }, 'f.json');
    expect(imported.report.newNodes).toEqual(['new-person']);
    expect(imported.artifact.edges.at(-1)!.source).toBe('a');
  });
  it('undo restores both records and every link exactly, even after cleanup', () => {
    const before = net(); const merged = collectGarbage(mergePeople(before, 'a', 'b')).artifact;
    const restored = validateArtifact(undoMerge(merged, merged.identity!.merges![0]!.id));
    expect(core(restored)).toEqual(core(before));
    expect(restored.identity!.merges).toHaveLength(0);
  });
  it('undoes merges newest first only', () => {
    const two = mergePeople(mergePeople(net(), 'a', 'b'), 'c', 'd');
    expect(() => undoMerge(two, two.identity!.merges![0]!.id)).toThrow(/most recent/);
    const back = undoMerge(undoMerge(two, two.identity!.merges![1]!.id), two.identity!.merges![0]!.id);
    expect(core(back)).toEqual(core(net()));
  });
  it('refuses to merge the owner or records with different identifiers', () => {
    expect(() => mergePeople(net(), 'a', 'me')).toThrow(/owner/);
    const ids = setOrcid(setOrcid(net(), 'a', '0000-0002-6231-5636', { method: 'owner' }), 'b', '0000-0002-1825-0097', { method: 'owner' });
    expect(() => mergePeople(ids, 'a', 'b')).toThrow(/different ORCID/);
    expect(duplicateSuggestions(ids)).toHaveLength(0);
  });
});
