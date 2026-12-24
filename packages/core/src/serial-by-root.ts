import { canonicalPath } from "./fs-util.js";

/** Runs the changes of one project one after another, whatever spelling of its root each caller has. */
export class SerialByRoot {
  readonly #tails = new Map<string, Promise<unknown>>();

  /** Run `work` after the earlier work of `root`, also when that failed. */
  async run<T>(root: string, work: () => Promise<T>): Promise<T> {
    const key = await canonicalPath(root);
    const run = (this.#tails.get(key) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => {});
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return run;
  }
}
