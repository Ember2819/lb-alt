import { createClient, signIn, signOut, useAuth } from "pierkit/client";
import type app from "../server/index";
const client = createClient<typeof app>();
export function App() {
  const me = useAuth();
  const hello = client.useQuery("greeting");
  return (
    <main class="max-w-xl mx-auto py-24 px-6">
      {hello && <h1 class="text-3xl font-semibold mb-4">Hello, {hello.name}</h1>}
      <button class="underline cursor-pointer" onClick={me.isGuest ? signIn : signOut}>
        {me.isGuest ? "Sign in" : "Sign out"}
      </button>
    </main>
  );
}
