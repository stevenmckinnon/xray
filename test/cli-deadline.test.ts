import { describe, expect, it } from 'vitest';
import { stageLimits, within } from '../src/cli/deadline';
import { CliError } from '../src/cli/errors';

describe('stageLimits', () => {
  it('gives the page --timeout to answer, on top of the wait for its client', () => {
    expect(stageLimits(30_000).client).toBe(35_000);
    expect(stageLimits(1000).client).toBe(6000);
  });

  it('gives the sweep two minutes, or --timeout when that is longer', () => {
    expect(stageLimits(1000).sweep).toBe(120_000);
    expect(stageLimits(30_000).sweep).toBe(120_000);
    expect(stageLimits(300_000).sweep).toBe(300_000);
  });
});

describe('within', () => {
  it('passes a result and a failure through', async () => {
    await expect(within(Promise.resolve(3), 1000, 'late')).resolves.toBe(3);
    await expect(within(Promise.reject(new Error('own')), 1000, 'late')).rejects.toThrow('own');
  });

  it('does not give up at once when the limit is longer than a timer can hold', async () => {
    const work = new Promise((done) => setTimeout(() => done(3), 30));
    await expect(within(work, 9_999_999_999, 'late')).resolves.toBe(3);
  });

  it('fails with the message when the work never ends', async () => {
    const run = within(new Promise(() => {}), 10, 'late');
    await expect(run).rejects.toBeInstanceOf(CliError);
    await expect(run).rejects.toThrow('late');
  });
});
