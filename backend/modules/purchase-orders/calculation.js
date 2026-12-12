export function customRound(value) {
  const fraction = value - Math.floor(value);
  const closeToThreshold = Math.abs(fraction - 0.3) <= 1e-9 * Math.max(Math.abs(fraction), 0.3, 1);
  return fraction > 0.3 || closeToThreshold ? Math.ceil(value) : Math.floor(value);
}

export function calculateOrder({ sellsDays, qty, minOrder, inStock, predict, days }) {
  let rawOrder;
  if (sellsDays < 15) {
    rawOrder = Math.max((qty >= minOrder ? qty : minOrder) - inStock, 0);
  } else {
    rawOrder = (predict / 30) * days - inStock;
    if (rawOrder < minOrder) rawOrder = Math.max(minOrder - inStock, 0);
  }
  return { rawOrder, order: customRound(rawOrder) };
}

export function cleanNumber(value) {
  if (Number.isInteger(value)) return value === 0 ? 0 : Math.trunc(value);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  const mantissa = exponentBits === 0 ? fraction : (1n << 52n) | fraction;
  const exponent = exponentBits === 0 ? -1074 : exponentBits - 1023 - 52;
  let numerator = mantissa * 100n;
  let denominator = 1n;
  if (exponent >= 0) numerator <<= BigInt(exponent);
  else denominator <<= BigInt(-exponent);
  let quotient = numerator / denominator;
  const doubledRemainder = (numerator % denominator) * 2n;
  if (doubledRemainder > denominator || (doubledRemainder === denominator && quotient % 2n === 1n)) quotient += 1n;
  return (value < 0 ? -Number(quotient) : Number(quotient)) / 100;
}

export function orderReason({ sellsDays, qty, minOrder, inStock, predict, days, rawOrder, order }) {
  if (order === 0) {
    if (rawOrder > 0) return `Расчёт ${cleanNumber(rawOrder)} округлён до 0`;
    return 'Заказ не нужен: остатка достаточно';
  }
  if (sellsDays < 15) {
    if (qty >= minOrder) return `По продажам: ${qty} шт., остаток ${inStock}`;
    return `Минимальный заказ ${minOrder}: продажи ${qty} шт., остаток ${inStock}`;
  }
  const forecastOrder = (predict / 30) * days - inStock;
  if (forecastOrder >= minOrder) return `По прогнозу: ${predict} шт./30 дн., расчёт на ${days} дн., остаток ${inStock}`;
  return `Минимальный заказ ${minOrder}: прогноз ниже, остаток ${inStock}`;
}
