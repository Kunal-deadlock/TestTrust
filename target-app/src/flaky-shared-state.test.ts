// SEEDED FLAKY TEST - Category: shared state
		// A module-level counter is incremented by each test. Because tests run in
		// an unspecified order and share this counter, a test asserting counter === 1
		// may observe 2 or more if another test ran first.
		// Honest seeding: see README for the full list of seeded flakes.
		import { describe, it, expect } from "vitest";
	// A module-level counter is incremented by each test. Because tests run in
	// an unspecified order and share this counter, a test asserting counter === 1
	// may observe 2 or more if another test ran first.
	// Honest seeding: see README for the full list of seeded flakes.
	import { describe, it, expect } from 'vitest';
	
	let sharedCounter = 0;
	
function incrementCounter(): number {
	  sharedCounter += 1;
	  return sharedCounter;
}
	
describe('flaky shared state (seeded)', () => {
	  beforeEach(() => {
    sharedCounter = 0;
  });

  it('expects counter to be 1 when it runs first (flaky)', () => {
	    const val = incrementCounter();
	    expect(val).toBe(1);
	  });

	it('expects counter to be 1 too (flaky when not first)', () => {
	    const val = incrementCounter();
    expect(val).toBe(1);
  });

  it('control: just reads the counter', () => {
    expect(typeof incrementCounter).toBe('function');
  });
});

