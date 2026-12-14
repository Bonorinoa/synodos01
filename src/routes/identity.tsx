import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { IdentityPage } from "@/components/identity-page";

export const Route = createFileRoute("/identity")({
  head: () => ({ meta: [
    { title: "People & identities — Synodos" },
    { name: "description", content: "Attach ORCID iDs to the people in your Synodos network, review uncertain matches and merge duplicate records, with every merge undoable." },
    { property: "og:title", content: "People & identities — Synodos" },
    { property: "og:description", content: "ORCID iDs, a review queue for uncertain matches and reversible merges for your network." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
    { name: "robots", content: "noindex, nofollow" },
  ] }),
  component: () => <ClientOnly fallback={<div className="people-page"><Link to="/">← Back to map</Link></div>}><IdentityPage /></ClientOnly>,
});
