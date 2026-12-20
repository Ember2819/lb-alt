import { AppError, backend, boolean, id, string, table, userId } from "pierkit/server";

const api = backend({
  tasks: table({
    title: string().min(1).max(140),
    done: boolean().default(false),
    owner: userId(),
  }).index("by_owner", ["owner", "createdAt"]),
});
export default api.app({
  name: "My list",
  queries: {
    tasks: api.query(
      {},
      ({ db, auth }) =>
        db.tasks
          .withIndex("by_owner", (q) => q.eq("owner", auth.requireIdentity().userId))
          .order("desc")
          .take(200),
      { tool: "List my 200 newest tasks." },
    ),
  },
  mutations: {
    add: api.mutation(
      { title: string().min(1).max(140) },
      ({ db, auth }, { title }) => {
        if (!title.trim()) throw new AppError("Enter a task.");
        return db.tasks.insert({ title: title.trim(), owner: auth.requireIdentity().userId });
      },
      { tool: "Add a new task to my personal list." },
    ),
    toggle: api.mutation({ id: id("tasks") }, async ({ db, auth }, { id }) => {
      const row = await db.tasks.get(id);
      if (!row || row.owner !== auth.requireIdentity().userId)
        throw new AppError("Task unavailable.", 404);
      return db.tasks.update(id, { done: !row.done });
    }),
    remove: api.mutation({ id: id("tasks") }, async ({ db, auth }, { id }) => {
      const row = await db.tasks.get(id);
      if (!row || row.owner !== auth.requireIdentity().userId)
        throw new AppError("Task unavailable.", 404);
      return db.tasks.delete(id);
    }),
  },
});
