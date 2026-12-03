// Helpers of the UI's tests.

/** Lets every pending promise chain and every queued timer callback, a fake `hashchange` among them, run. */
export const settle = () => new Promise((resolve) => setTimeout(resolve));
