import { normalizeLabel } from '@/lib/ingest';
import { orcidUrl, parseOrcid } from '@/lib/identity';
import type { OrcidCandidate } from '@/lib/schema';

/** ORCID public registry search and the OpenAlex author record. Both are open, key-less read APIs. */
const ORCID = 'https://pub.orcid.org/v3.0/expanded-search/';
const OPENALEX = 'https://api.openalex.org/authors/';
export const ORCID_LOOKUP = { candidates: 6, people: 10 } as const;

type Expanded = { 'orcid-id': string; 'given-names'?: string | null; 'family-names'?: string | null; 'credit-name'?: string | null; 'institution-name'?: string[] | null };

/** The ORCID iD printed on the OpenAlex author record this person already points to: an identifier link, not a name guess. */
export async function orcidFromCatalog(catalogId: string): Promise<{ orcid: string; url: string } | null> {
  const id = catalogId.replace('openalex:', '');
  const url = `${OPENALEX}${id}`;
  const response = await fetch(`${url}?select=id,orcid&mailto=research@synodos.app`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`OpenAlex lookup failed (${response.status}).`);
  const body = await response.json() as { orcid?: string | null };
  const orcid = body.orcid ? parseOrcid(body.orcid) : null;
  return orcid ? { orcid, url } : null;
}

/** Registry records whose given and family names match the label. These are candidates only: namesakes are common. */
export async function searchOrcid(name: string): Promise<{ candidates: OrcidCandidate[]; total: number }> {
  const parts = name.replace(/[^\p{L}\p{N}' -]/gu, ' ').split(/\s+/).filter(Boolean);
  const family = parts.at(-1); const given = parts.slice(0, -1).find(p => p.length > 1) ?? parts[0];
  if (!family || !given || parts.length < 2) return { candidates: [], total: 0 };
  const q = `family-name:"${family}" AND given-names:"${given}"`;
  const response = await fetch(`${ORCID}?q=${encodeURIComponent(q)}&rows=${ORCID_LOOKUP.candidates}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`ORCID search failed (${response.status}).`);
  const body = await response.json() as { 'expanded-result'?: Expanded[] | null; 'num-found'?: number };
  const wanted = normalizeLabel(name);
  const candidates = (body['expanded-result'] ?? []).flatMap(r => {
    const orcid = parseOrcid(r['orcid-id']); if (!orcid) return [];
    const full = r['credit-name']?.trim() || [r['given-names'], r['family-names']].filter(Boolean).join(' ').trim() || 'Name not public';
    return [{ orcid, name: full, institutions: (r['institution-name'] ?? []).slice(0, 4), url: orcidUrl(orcid), source: 'orcid' as const }];
  }).sort((a, b) => Number(normalizeLabel(b.name) === wanted) - Number(normalizeLabel(a.name) === wanted));
  return { candidates, total: body['num-found'] ?? candidates.length };
}
