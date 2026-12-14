import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import type { OrcidCandidate } from '@/lib/schema';

const input = z.object({
  consent: z.boolean(),
  people: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().min(2).max(160), catalogId: z.string().regex(/^openalex:A\d+$/).optional() })).min(1).max(10),
});
export type OrcidLookup = { id: string; linked: { orcid: string; url: string } | null; candidates: OrcidCandidate[]; total: number; error: string | null };

/** Signed-in, consented, bounded identity lookup. It only reports what the registries say; the browser decides nothing from names. */
export const findOrcid = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => input.parse(data))
  .handler(async ({ data }) => {
    if (!data.consent) return { ok: false as const, error: 'Turn on “Allow identity lookups” before looking up ORCID records.' };
    const { orcidFromCatalog, searchOrcid } = await import('@/lib/orcid.server');
    const results: OrcidLookup[] = [];
    for (const p of data.people) {
      try {
        const linked = p.catalogId ? await orcidFromCatalog(p.catalogId) : null;
        const found = linked ? { candidates: [], total: 0 } : await searchOrcid(p.name);
        results.push({ id: p.id, linked, candidates: found.candidates, total: found.total, error: null });
      } catch (error) {
        console.error('ORCID lookup failed', error);
        results.push({ id: p.id, linked: null, candidates: [], total: 0, error: 'The lookup service did not answer. Try again later.' });
      }
    }
    return { ok: true as const, results };
  });
