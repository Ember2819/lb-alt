import { backend, json } from "pierkit/server";
const api = backend({});
export default api.app({
  name: "New app",
  queries: { greeting: api.query({}, ({ auth }) => ({ name: auth.email ?? "guest" })) },
  endpoints: { health: api.endpoint({ method: "GET", path: "/api/health" }, () => json({ ok: true })) },
});
