// Lecture des prix d'abonnement en cours (RPC publique blade_plan_prices), avec la grille de secours en attendant.
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { DEFAULT_PLAN_PRICES, normalizePlanPrices, type PlanPrices } from './plan-prices-model';

export * from './plan-prices-model';

/** Prix courants, relus au chargement. Affiche la grille de secours en attendant. */
export function usePlanPrices(refresh = 0, enabled = true): PlanPrices {
  const [prices, setPrices] = useState<PlanPrices>(DEFAULT_PLAN_PRICES);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void Promise.resolve(supabase.rpc('blade_plan_prices' as never))
      .then(({ data, error }) => { if (alive && !error && data) setPrices(normalizePlanPrices(data)); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [refresh, enabled]);
  return prices;
}
