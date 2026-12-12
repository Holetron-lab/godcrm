import { describe, expect, it } from 'vitest';
import { calculateOrder, cleanNumber, orderReason } from '../calculation.js';

describe('purchase order calculation parity', () => {
  it.each([
    [{ sellsDays: 10, qty: 5, minOrder: 2, inStock: 1, predict: 0, days: 30 }, 4, 4],
    [{ sellsDays: 10, qty: 1, minOrder: 2, inStock: 0, predict: 0, days: 30 }, 2, 2],
    [{ sellsDays: 10, qty: 1, minOrder: 2, inStock: 3, predict: 0, days: 30 }, 0, 0],
    [{ sellsDays: 20, qty: 0, minOrder: 2, inStock: 1, predict: 12, days: 30 }, 11, 11],
    [{ sellsDays: 20, qty: 0, minOrder: 2, inStock: 0, predict: 1, days: 30 }, 2, 2],
    [{ sellsDays: 20, qty: 0, minOrder: 2, inStock: 20, predict: 12, days: 30 }, 0, 0],
  ])('matches orders.py for %j', (input, rawOrder, order) => {
    expect(calculateOrder(input)).toEqual({ rawOrder, order });
  });

  it.each([
    [2.3, 3],
    [2.29, 2],
    [2.2, 2],
    [0.3, 1],
    [0.29, 0],
    [-0.3, 0],
  ])('rounds %s to %s with the 0.3 threshold', (rawOrder, order) => {
    expect(calculateOrder({ sellsDays: 20, qty: 0, minOrder: 0, inStock: 0, predict: rawOrder, days: 30 }).order).toBe(order);
  });

  it.each([
    [0.125, 0.12], [0.135, 0.14], [2.675, 2.67], [-0.125, -0.12],
    [-0.135, -0.14], [0.115, 0.12], [-2.675, -2.67],
  ])('matches Python round-half-even for %s', (value, expected) => {
    expect(cleanNumber(value)).toBe(expected);
  });

  it('keeps the original Russian explanations', () => {
    const base = { sellsDays: 10, qty: 5, minOrder: 2, inStock: 1, predict: 0, days: 30 };
    expect(orderReason({ ...base, rawOrder: 4, order: 4 })).toBe('По продажам: 5 шт., остаток 1');
    expect(orderReason({ ...base, qty: 1, inStock: 0, rawOrder: 2, order: 2 })).toBe('Минимальный заказ 2: продажи 1 шт., остаток 0');
    expect(orderReason({ ...base, sellsDays: 20, predict: 12, rawOrder: 11, order: 11 })).toBe('По прогнозу: 12 шт./30 дн., расчёт на 30 дн., остаток 1');
    expect(orderReason({ ...base, sellsDays: 20, predict: 1, inStock: 0, rawOrder: 2, order: 2 })).toBe('Минимальный заказ 2: прогноз ниже, остаток 0');
    expect(orderReason({ ...base, inStock: 10, rawOrder: 0, order: 0 })).toBe('Заказ не нужен: остатка достаточно');
    expect(orderReason({ ...base, rawOrder: 0.29, order: 0 })).toBe('Расчёт 0.29 округлён до 0');
  });
});
