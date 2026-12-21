import { describe, it, expect } from 'vitest';
import { add, subtract, multiply, divide, isPositive } from './math';

describe('math.add', () => {
  it('adds two positive numbers', () => {
    expect(add(2, 3)).toBe(5);
  });

  it('adds two negative numbers', () => {
    expect(add(-2, -3)).toBe(-5);
  });

  it('adds zero', () => {
    expect(add(5, 0)).toBe(5);
    expect(add(0, 5)).toBe(5);
  });

  it('adds floating point numbers', () => {
    expect(add(0.1, 0.2)).toBeCloseTo(0.3);
  });
});

describe('math.subtract', () => {
  it('subtracts two numbers', () => {
    expect(subtract(5, 3)).toBe(2);
  });

  it('subtracts to negative', () => {
    expect(subtract(3, 5)).toBe(-2);
  });
});

describe('math.multiply', () => {
  it('multiplies two numbers', () => {
    expect(multiply(4, 3)).toBe(12);
  });

  it('multiplies by zero', () => {
    expect(multiply(5, 0)).toBe(0);
  });

  it('multiplies by one', () => {
    expect(multiply(7, 1)).toBe(7);
  });
});

describe('math.divide', () => {
  it('divides two numbers', () => {
    expect(divide(10, 2)).toBe(5);
  });

  it('throws on division by zero', () => {
    expect(() => divide(5, 0)).toThrow('Division by zero');
  });
});

describe('math.isPositive', () => {
  it('returns true for positive numbers', () => {
    expect(isPositive(1)).toBe(true);
    expect(isPositive(0.001)).toBe(true);
  });

  it('returns false for zero and negatives', () => {
    expect(isPositive(0)).toBe(false);
    expect(isPositive(-1)).toBe(false);
  });
});
