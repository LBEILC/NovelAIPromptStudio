import { randomUUID } from 'node:crypto';

// Card projections reuse immutable nested arrays. Ownership and manual marks are
// freshly queried on each read and must be compared by value.
function sameCard(a, b) {
  if (!a || Object.keys(a).length !== Object.keys(b).length) return false;
  return Object.keys(b).every(
    (key) =>
      Object.hasOwn(a, key) &&
      (a[key] === b[key] ||
        (['work_refs', 'nsfw'].includes(key) && JSON.stringify(a[key]) === JSON.stringify(b[key]))),
  );
}
export function createCardSync() {
  const views = new Map();
  return (view, cards, since, health) => {
    const previous = views.get(view);
    const revision = randomUUID();
    const order = cards.map((card) => card.id);
    const rows = new Map(cards.map((card) => [card.id, card]));
    views.set(view, { revision, rows, order });
    if (!previous || previous.revision !== since) return { kind: 'full', revision, cards, health };
    const changed = cards.filter((card) => !sameCard(previous.rows.get(card.id), card));
    const moved =
      order.length !== previous.order.length || order.some((id, i) => id !== previous.order[i]);
    if (!changed.length && !moved) {
      return { kind: 'delta', revision, cards: [], health };
    }
    return { kind: 'delta', revision, cards: changed, ...(moved ? { order } : {}), health };
  };
}
