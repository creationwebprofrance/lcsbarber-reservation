type Price = { price: number; price_label?: string | null };

export const fmtPrice = (n: number) => `${Number(n).toLocaleString('fr-FR')} €`;
export const priceText = (service: Price) => service.price_label || fmtPrice(service.price);
export const rangePrices = (services: Price[]) => services
  .filter(s => !s.price_label || Number(s.price) !== 0)
  .map(s => Number(s.price)).filter(Number.isFinite);

export function parsePrice(text: string): { price: number; price_label: string | null } | null {
  const clean = text.replace(/\s+/gu, ' ').replace(/\p{Cc}/gu, '').trim().replace(/ +/g, ' ');
  if (!clean || Array.from(clean).length > 60) return null;
  const numbers = [...clean.matchAll(/\d{1,3}(?: \d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g)];
  if (!numbers.length) return { price: 0, price_label: clean };

  const currency = /^ ?(?:€|euros?\b|eur\b)/i;
  const after = (m: RegExpMatchArray) => clean.slice(m.index! + m[0].length);
  const range = numbers.find(m => /^ ?(?:à|[-–—]|et) ?\d/i.test(after(m).replace(currency, '')));
  const amount = range ?? numbers.find(m => currency.test(after(m))) ?? numbers[0];
  const price = Number(amount[0].replace(/ /g, '').replace(',', '.'));
  const prefix = clean.slice(0, amount.index);
  if (price > 10000 || /^[-−–—] ?$/.test(prefix)) return null;
  const simple = !prefix && !after(amount).replace(currency, '');
  return { price, price_label: simple ? null : clean };
}
