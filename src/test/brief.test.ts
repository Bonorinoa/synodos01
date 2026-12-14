import { describe, expect, it } from 'vitest';
import { briefMarkdown, buildBrief, gatewayRoutes, matchTopic } from '@/lib/brief';
import type { Artifact, EdgeRecord } from '@/lib/schema';

const person = (id: string, label: string, blurb = '') => ({ id, label, kind: 'person' as const, blurb, tags: [], evidence_packet: { urls: [], notes: '' } });
const link = (source: string, target: string, extra: Partial<EdgeRecord['evidence']> = {}): EdgeRecord => ({ source, target, strength: 5, evidence: { claim: 'Co-authored 1 indexed work.', basis: 'coauthorship', urls: ['https://example.org/w'], ...extra } });
const paper = (title: string, url: string) => ({ provenance: [{ url, retrieved_at: '2026-10-09', title, excerpt: `${title} — authors: Gina Gate, Xavier Topic` }] });
const net: Artifact = { format: 'network-artifact', version: 1, meta: { id: 'n', title: 'Test net', ego: 'me', created_at: '2026-10-09', updated_at: '2026-10-09', origin: 'created' },
  nodes: [person('me', 'Me'), person('g', 'Gina Gate'), person('x', 'Xavier Topic'), person('y', 'Yara Pending'), person('z', 'Zed Trust', 'Unrelated profile.'), person('s', 'Stray Topic')],
  edges: [
    link('me', 'g', { ego_gateway: true }),
    link('g', 'x', paper('Trust games in experimental economics', 'https://example.org/trust')),
    link('x', 'y', { ...paper('Experimental auctions', 'https://example.org/auctions'), review_status: 'pending' }),
    link('me', 's', paper('Experimental economics of markets', 'https://example.org/markets')),
    link('g', 'z', { basis: 'shared_institution', claim: 'Both in experimental economics at one university.' }),
  ] };

describe('Collaborator brief', () => {
  it('recommends only people whose recorded evidence mentions the topic, keeping each source', () => {
    const { people } = matchTopic(net, 'experimental economics');
    expect(people.filter(p => p.coverage === 1).map(p => p.id).sort()).toEqual(['g', 's', 'x']);
    // A partial mention ranks below full matches and says which word was found.
    expect(people.at(-1)).toMatchObject({ id: 'y', matched: ['experimental'] });
    const x = people.find(p => p.id === 'x')!;
    expect(x.evidence[0]).toMatchObject({ url: 'https://example.org/trust', retrieved_at: '2026-10-09', with: 'Gina Gate', pending: false });
  });
  it('never treats a name, a weak affiliation claim or the owner as a topic match', () => {
    expect(matchTopic(net, 'Trust').people.map(p => p.id).sort()).toEqual(['g', 'x']);
    expect(matchTopic(net, 'experimental').people.some(p => p.id === 'z' || p.id === 'me')).toBe(false);
  });
  it('marks evidence that still awaits review', () => {
    const y = matchTopic(net, 'auctions').people.find(p => p.id === 'y')!;
    expect(y.evidence[0]!.pending).toBe(true);
  });
  it('routes only through stated first contacts, never through an unstated owner link', () => {
    const routes = gatewayRoutes('me', net.edges, () => 1);
    expect(routes.get('x')![0]!.nodes).toEqual(['me', 'g', 'x']);
    expect(routes.get('y')![0]!.nodes).toEqual(['me', 'g', 'x', 'y']);
    expect(routes.has('s')).toBe(false);
  });
  it('exports the brief with source addresses, retrieval dates and an honest no-route note', () => {
    const md = briefMarkdown(net, buildBrief(net, net.edges, 'experimental economics', () => 1), '2026-12-14');
    expect(md).toContain('https://example.org/trust'); expect(md).toContain('retrieved 2026-10-09');
    expect(md).toContain('You → Gina Gate → Xavier Topic'); expect(md).toContain('No recorded route within five links.');
  });
});
