import { AppError, backend, choice, id, string, table, userId } from "pierkit/server";

const stage = choice("Open", "In progress", "Done");
const api = backend({
  requests: table({
    subject: string().min(1).max(120),
    stage: stage.default("Open"),
    author: userId(),
    authorLabel: string(),
  }).index("by_stage", ["stage", "createdAt"]),
});

export default api.app({
  name: "Team inbox",
  auth: { requireSignIn: true },
  queries: {
    latest: api.query(
      {},
      async ({ db }) => db.requests.withIndex("by_creation").order("desc").take(100),
      { tool: "List the 100 newest team requests, with current status." },
    ),
  },
  mutations: {
    submit: api.mutation(
      { subject: string().min(1).max(120) },
      async ({ auth, db }, { subject }) => {
        const me = auth.requireSignedIn();
        if (!subject.trim()) throw new AppError("Enter a request.");
        return db.requests.insert({ subject: subject.trim(), author: me.userId, authorLabel: me.email });
      },
      {
        tool: "Add a request to the shared team inbox. The subject is visible to everyone with access.",
      },
    ),
    move: api.mutation({ id: id("requests"), stage }, ({ db }, { id, stage }) =>
      db.requests.update(id, { stage }),
    ),
    remove: api.mutation({ id: id("requests") }, async ({ auth, db }, { id }) => {
      const row = await db.requests.get(id);
      if (!row || row.author !== auth.requireSignedIn().userId)
        throw new AppError("Only the author can delete a request.", 403);
      return db.requests.delete(id);
    }),
  },
});
