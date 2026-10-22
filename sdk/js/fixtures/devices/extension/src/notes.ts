export async function saveNote(text: string): Promise<void> {
  await chrome.storage.local.set({ [Date.now()]: text });
}
