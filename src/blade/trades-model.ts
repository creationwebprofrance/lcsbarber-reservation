// Métiers déclarés par chaque prestataire (pur, testable sans Supabase).
// Le serveur (blade_set_my_trades) refait les mêmes contrôles.
export const TRADES = { barber: 'Barber', coiffure: 'Coiffeur·se', locks: 'Lockticien·ne' } as const;
export type Trade = keyof typeof TRADES;
export const TRADE_KEYS = Object.keys(TRADES) as Trade[];

/** Onglets de la recherche client → métier filtré (null = tous). */
export const SEARCH_TRADE_TABS = ['Tous', 'Barbers', 'Coiffeuses', 'Lockticien(ne)s'] as const;
export type SearchTradeTab = typeof SEARCH_TRADE_TABS[number];
const TAB_TRADE: Record<SearchTradeTab, Trade | null> = { Tous: null, Barbers: 'barber', Coiffeuses: 'coiffure', 'Lockticien(ne)s': 'locks' };
export const tradeOfTab = (tab: string): Trade | null => TAB_TRADE[tab as SearchTradeTab] ?? null;

/** Métiers valides, dédoublonnés et triés dans l'ordre de TRADE_KEYS. */
export function cleanTrades(values: unknown): Trade[] {
  if (!Array.isArray(values)) return [];
  return TRADE_KEYS.filter(k => values.includes(k));
}

/** Un pro sans métier déclaré n'apparaît que sous « Tous ». */
export const matchesTrade = (trades: unknown, wanted: Trade | null) => wanted === null || cleanTrades(trades).includes(wanted);

export const NO_TRADE_RESULT: Record<Trade, string> = {
  barber: 'Aucun barber pour l’instant dans ce secteur',
  coiffure: 'Aucune coiffeuse ni aucun coiffeur pour l’instant dans ce secteur',
  locks: 'Aucun·e lockticien·ne pour l’instant dans ce secteur',
};

/** Métier dont la vidéo illustre la confirmation : le premier déclaré, barber par défaut. */
export const heroTradeOf = (trades: unknown): Trade => cleanTrades(trades)[0] ?? 'barber';
