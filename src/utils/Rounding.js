export const exactRound = (input, digit) => {
  if (!Number.isFinite(input) || !Number.isSafeInteger(digit)) return NaN;

  if (digit >= 0 && digit <= 15) {
    const scale = 10 ** digit;
    const x = input * scale;
    const n = Math.round(x);
    // Fall back to decimal shifting if rounding error could cross a half-integer.
    const margin = 2 * Number.EPSILON * Math.abs(x);
    if (Math.abs(x - n) + margin < 0.5) return n / scale || 0;
  }

  const scaled = shiftDecimal(input, digit);
  return Number.isFinite(scaled)
    ? shiftDecimal(Math.round(scaled), -digit)
    : input;
};

function shiftDecimal(value, places) {
  const [mantissa, exponent = 0] = String(value).split("e");
  return Number(`${mantissa}e${Number(exponent) + places}`);
}

export const compareFloat = (a, b, digit = 10) => {
  const left = exactRound(a, digit);
  const right = exactRound(b, digit);
  if (Number.isNaN(left) || Number.isNaN(right)) return NaN;
  return left < right ? -1 : left > right ? 1 : 0;
};
