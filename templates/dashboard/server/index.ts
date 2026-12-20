import { AppError, backend, choice, id, string, table, userId } from "pierkit/server";

const stage = choice("Planned", "In progress", "Done");
const api = backend({
  projects: table({
    title: string().min(1).max(100),
    stage: stage.default("Planned"),
    due: string().min(10).max(10),
    createdBy: userId(),
  }).index("by_due", ["due"]),
});

export default api.app({
  name: "Daymark",
  auth: { requireSignIn: true },
  queries: {
    projects: api.query({}, ({ db }) => db.projects.withIndex("by_creation").order("desc").take(200), {
      tool: "List the latest 200 shared team projects with their stage and due date.",
    }),
  },
  mutations: {
    add: api.mutation(
      { title: string().min(1).max(100), due: string().min(10).max(10), stage },
      ({ db, auth }, { title, due, stage }) => {
        const date = new Date(due + "T12:00:00Z");
        if (
          !title.trim() ||
          !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
          !Number.isFinite(date.getTime()) ||
          date.toISOString().slice(0, 10) !== due
        )
          throw new AppError("Enter a title and a valid date.");
        return db.projects.insert({
          title: title.trim(),
          due,
          stage,
          createdBy: auth.requireSignedIn().userId,
        });
      },
      { tool: "Create a shared project. Set due to YYYY-MM-DD." },
    ),
    move: api.mutation(
      { id: id("projects"), stage },
      ({ db }, { id, stage }) => db.projects.update(id, { stage }),
      { tool: "Move a shared project to another stage." },
    ),
    remove: api.mutation({ id: id("projects") }, async ({ db, auth }, { id }) => {
      const project = await db.projects.get(id);
      if (project?.createdBy !== auth.requireSignedIn().userId)
        throw new AppError("Only the creator can delete a project.", 403);
      return db.projects.delete(id);
    }),
  },
});
