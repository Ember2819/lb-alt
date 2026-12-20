import { AppError, backend, number, string, table, userId } from "pierkit/server";
const api = backend({
  messages: table({ name: string().max(64), body: string().max(500), author: userId() }),
});
export default api.app({
  name: "Guestbook",
  queries: {
    messages: api.query(
      { cursor: string().optional(), limit: number().int().min(1).max(100).default(20) },
      async ({ db }, page) => {
        const { items, ...rest } = await db.messages
          .withIndex("by_creation")
          .order("desc")
          .paginate(page);
        return {
          ...rest,
          items: items.map(({ id, body, name, createdAt }) => ({ id, body, name, createdAt })),
        };
      },
    ),
  },
  mutations: {
    sign: api.mutation(
      { name: string().max(64), body: string().max(500) },
      ({ db, auth }, { name, body }) => {
        if (!name.trim() || !body.trim()) throw new AppError("Add your name and a message.");
        return db.messages.insert({
          name: name.trim(),
          body: body.trim(),
          author: auth.requireIdentity().userId,
        });
      },
    ),
  },
});
