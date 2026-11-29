/** Runs steps one at a time in call order; a step that fails rejects only its own promise. */
export function serialQueue(): <T>(step: () => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (step) => {
    const result = tail.then(step);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
