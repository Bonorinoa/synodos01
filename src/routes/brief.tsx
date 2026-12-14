import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { BriefPage } from "@/components/brief-page";

export const Route = createFileRoute("/brief")({
  validateSearch: (search: Record<string, unknown>): { topic?: string } => {
    const topic = search["topic"];
    return typeof topic === "string" && topic.trim() ? { topic: topic.slice(0, 120) } : {};
  },
  head: () => ({ meta: [
    { title: "Collaborator brief — Synodos" },
    { name: "description", content: "Name a topic and see who in your Synodos network has recorded work on it, with the source behind each mention and the recorded links between you." },
    { property: "og:title", content: "Collaborator brief — Synodos" },
    { property: "og:description", content: "Sourced collaborator suggestions from your own network, with the recorded routes that connect you." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
    { name: "robots", content: "noindex, nofollow" },
  ] }),
  component: () => <ClientOnly fallback={<div className="people-page"><Link to="/">← Back to map</Link></div>}><BriefPage /></ClientOnly>,
});
