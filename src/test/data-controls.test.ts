import { beforeEach, describe, expect, it } from 'vitest';
import { evidenceCsv, exportBundle, networksFromBundle } from '@/lib/data-export';
import { parseCsv } from '@/lib/ingest';
import { allArtifacts, deleteArtifact, loadActiveArtifact, readIndex, saveArtifact, setSharedView, wipeBrowserData } from '@/lib/workspace';
import type { Artifact } from '@/lib/schema';

const person = (id: string, label: string) => ({ id, label, kind: 'person' as const, blurb: '', tags: [], evidence_packet: { urls: [], notes: '' } });
const net = (id: string): Artifact => ({ format: 'network-artifact', version: 1, meta: { id, title: `Net ${id}`, ego: 'me', created_at: '2026-10-09', updated_at: '2026-10-09', origin: 'created' },
  nodes: [person('me', 'Me'), person('a', 'Ada, Countess')],
  edges: [{ source: 'me', target: 'a', strength: 6, evidence: { claim: 'Co-authored “Notes”.', basis: 'coauthorship', urls: ['https://example.org/notes', 'https://example.org/second'], confidence: 'medium', review_status: 'reviewed', review_method: 'owner', reviewed_at: '2026-10-10', ego_gateway: true,
    provenance: [{ url: 'https://example.org/notes', retrieved_at: '2026-10-09', source_tool: 'OpenAlex', title: 'Notes', excerpt: 'Notes — authors: Me, Ada', artifact: 'f.json' }] } }] });

describe('Export and deletion', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setSharedView(null); });
  it('exports every network unchanged, provenance included, and reads the file back', () => {
    saveArtifact(net('one')); saveArtifact(net('two'));
    const bundle = exportBundle(allArtifacts(), '2026-12-14');
    expect(bundle.networks.map(n => n.meta.id).sort()).toEqual(['one', 'seed', 'two']);
    expect(bundle.networks.find(n => n.meta.id === 'two')).toEqual(net('two'));
    expect(networksFromBundle(JSON.parse(JSON.stringify(bundle)))).toEqual(bundle.networks);
    expect(networksFromBundle(net('one'))).toBeNull();
  });
  it('writes one evidence row per source with its address, date, tool, quote and review decision', () => {
    const [header, first, second, ...rest] = parseCsv(evidenceCsv(net('one')));
    expect(rest).toHaveLength(0);
    const row = Object.fromEntries(header!.map((h, i) => [h, first![i]]));
    expect(row).toMatchObject({ from: 'Me', to: 'Ada, Countess', basis: 'coauthorship', review_status: 'reviewed', review_method: 'owner', reviewed_at: '2026-10-10', source_url: 'https://example.org/notes', retrieved_at: '2026-10-09', source_tool: 'OpenAlex', excerpt: 'Notes — authors: Me, Ada' });
    expect(second![header!.indexOf('source_url')]).toBe('https://example.org/second');
  });
  it('deletes the network in use and falls back to another, then to the built-in example', () => {
    saveArtifact(net('one')); saveArtifact(net('two'));
    expect(() => deleteArtifact('two')).toThrow();
    deleteArtifact('two', { allowActive: true });
    expect(localStorage.getItem('an:artifact:two')).toBeNull(); expect(readIndex().active).toBe('one');
    deleteArtifact('one', { allowActive: true });
    expect(loadActiveArtifact().meta.id).toBe('seed');
  });
  it('wipes every Synodos key in this browser and nothing else', () => {
    saveArtifact(net('one')); localStorage.setItem('an:privacy:browser', '{}'); localStorage.setItem('an:tour-done', '1'); sessionStorage.setItem('an:pick', 'x'); localStorage.setItem('other-app', 'keep');
    wipeBrowserData();
    expect(Object.keys(localStorage)).toEqual(['other-app']); expect(sessionStorage.length).toBe(0);
    expect(loadActiveArtifact().meta.id).toBe('seed');
  });
});
