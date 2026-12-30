// Ends Original's worker so that its memory really comes back.
//
// A worker ended in the middle of Python can keep its memory (seen in Chrome:
// about 500 MB each time), and while Python runs it cannot receive messages.
// So the page holds a one-byte file in memory that Python looks for between
// steps. Deleting it stops the work; the worker is ended once it is idle.
export function leash(worker) {
  const alive = URL.createObjectURL(new Blob(['1']));
  return {
    alive,
    async end(longest = 30000) {
      URL.revokeObjectURL(alive);
      await new Promise((ok) => {
        worker.addEventListener('message', ({ data }) => { if (data.type === 'idle') ok(); });
        worker.addEventListener('error', ok);
        worker.postMessage({ type: 'quit' });
        setTimeout(ok, longest);
      });
      worker.terminate();
    },
  };
}
