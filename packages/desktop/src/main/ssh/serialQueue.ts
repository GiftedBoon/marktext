/** Runs tasks one at a time in call order; a failed task does not block later ones. */
export class SerialQueue {
  private _tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this._tail.then(task)
    this._tail = result.catch(() => undefined)
    return result
  }
}
