class MutationQueue {
  constructor() {
    this.tail = Promise.resolve();
  }

  run(operation) {
    const result = this.tail.catch(() => {}).then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
}

module.exports = MutationQueue;
