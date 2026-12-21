// Text rates in micro-USD per thousand tokens. For GPT-6 reserve at the
// higher cache-write rate on all input, even when no cache write occurs.
export const current = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'];
export const rates: Record<string, [number, number]> = {
  'gpt-5.6-luna': [200, 1200],
  'gpt-6-luna': [125, 500],
  'gpt-6.1-terra': [1250, 5000],
  'gpt-6.2-sol': [2500, 10000],
  'gpt-6.2-astra': [10000, 40000],
  'gpt-6.3-astra': [10000, 40000],
  'gpt-4.1-mini': [400, 1600],
  'gpt-4.1': [2000, 8000],
  'gpt-5.4-nano': [200, 1250],
  'gpt-5.4-mini': [750, 4500],
  'gpt-5.4': [2500, 15000],
  'gpt-5.5': [5000, 30000],
};

// Keep discovery separate from the paid allowlist. Include previously unknown IDs.
export function catalogue(data: { id: string }[]) {
  return data
    .map(({ id }) => ({ id, priced: Object.hasOwn(rates, id), defaultComparison: current.includes(id) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
