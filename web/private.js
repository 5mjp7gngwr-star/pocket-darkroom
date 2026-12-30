// Is this a Private tab? Safari does not say, but there, and only there, it
// refuses its file storage with this message. Every other failure counts as
// "cannot tell", and nothing is claimed.
export async function privateTab() {
  for (let i = 0; i < 2; i++) {
    try { await navigator.storage.getDirectory(); return false; } catch (e) {
      if (!String(e?.message).includes('unknown transient reason')) return false;
    }
  }
  return true;
}
