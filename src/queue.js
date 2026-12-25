/**
 * FIFO job queue that processes jobs strictly one at a time.
 * A failing job is recorded and does not abort the queue.
 */
export function createQueue() {
  const jobs = [];
  const results = [];

  return {
    add(job) {
      jobs.push(job);
    },

    get size() {
      return jobs.length;
    },

    get results() {
      return results;
    },

    /**
     * Process all queued jobs sequentially with the given async handler.
     * Handler returns a value on success or throws on failure.
     */
    async process(handler) {
      while (jobs.length > 0) {
        const job = jobs.shift();
        try {
          const value = await handler(job);
          results.push({ job, status: 'done', value });
        } catch (error) {
          results.push({ job, status: 'failed', error });
        }
      }
      return results;
    },
  };
}