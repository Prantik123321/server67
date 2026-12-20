const parts = [
  { name: "server/", text: "Express API for Vercel (Root Directory = server). 47 endpoints, Supabase Auth + PostgreSQL, Cloudinary media, MongoDB audit log." },
  { name: "client/", text: "Electron desktop app (Windows portable EXE, built by GitHub Actions). Vanilla JS, hardened renderer." },
  { name: "docs/", text: "API reference, database schema, deployment, testing and security guides." },
];

export default function HomePage() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 px-6 py-12 text-slate-100">
      <section className="w-full max-w-2xl rounded-3xl border border-slate-800 bg-slate-900 p-10 shadow-2xl">
        <p className="m-0 text-sm uppercase tracking-[0.08em] text-slate-400">Repository preview</p>
        <h1 className="mt-4 bg-gradient-to-r from-violet-400 to-cyan-300 bg-clip-text text-5xl font-semibold text-transparent">
          NodeShare
        </h1>
        <p className="mt-4 text-slate-300">
          NodeShare is a desktop messenger made of two independent applications. This page is only the hosting
          sandbox&apos;s preview scaffold; the real applications live in the folders below.
        </p>
        <ul className="mt-6 space-y-3 p-0">
          {parts.map((p) => (
            <li key={p.name} className="list-none rounded-xl bg-slate-800/60 p-4">
              <code className="text-cyan-300">{p.name}</code>
              <p className="mt-1 text-sm text-slate-300">{p.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-slate-400">See README.md and PROJECT_PROGRESS.md for status and deployment steps.</p>
      </section>
    </main>
  );
}
