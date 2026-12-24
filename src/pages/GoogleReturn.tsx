import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { clearProIntent } from "@/blade/data";
import { readGoogleReturn, takePending, type GoogleReturn as Result } from "@/blade/google-login";

let once: Promise<{ next: string; message: string | null }> | null = null;

async function finish() {
  let result: Result;
  try {
    result = readGoogleReturn(window.location.hash, takePending(window.location.hash, localStorage), Date.now());
  } catch {
    result = { error: "invalid", next: "/blade" };
  }
  // Le jeton ne reste ni dans l'adresse ni dans l'historique.
  window.history.replaceState(null, "", window.location.pathname);
  if ("error" in result) {
    clearProIntent();
    return { next: result.next, message: result.error === "cancelled" ? "Connexion Google annulée." : "La connexion Google a expiré. Réessaie." };
  }
  const { error } = await supabase.auth.signInWithIdToken({ provider: "google", token: result.token, nonce: result.nonce })
    .catch(() => ({ error: true }));
  if (error) clearProIntent();
  return { next: result.next, message: error ? "La connexion Google n'a pas abouti. Réessaie." : null };
}

/** Retour de Google : ouvre la session puis renvoie à la page demandée. */
export default function GoogleReturn() {
  const [failed, setFailed] = useState<{ next: string; message: string } | null>(null);
  useEffect(() => {
    once ??= finish();
    void once.then(({ next, message }) => message ? setFailed({ next, message }) : window.location.replace(next));
  }, []);
  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background p-4 text-center text-foreground">
      {failed
        ? <><p role="alert">{failed.message}</p><a className="underline" href={failed.next}>Revenir à la connexion</a></>
        : <p role="status">Connexion en cours…</p>}
    </main>
  );
}
